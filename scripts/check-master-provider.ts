/** Opt-in live smoke test. Never run on platform data or as part of mock CI. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { provider, yandexReady } from "../src/lib/ai/providers";
import { run } from "../src/lib/ai/gateway";
import { describe5, RUB_V2 } from "../src/lib/placement/rubric";
import { rubricSpeakingEvidence } from "../src/lib/placement/speaking-language";
import { formatProductionFeedback } from "../src/lib/placement/production-feedback";
import { ege38Condition } from "../src/lib/ege-writing-38";
import { assessHomeworkEge38, ege38AssessmentMessages } from "../src/lib/homework-ege-assessment";
import { speaking4Condition, speaking4Draft } from "../src/lib/ege-speaking-4";
import { analyzeSpeaking4 } from "../src/lib/speaking4-analysis";

function fixtures() {
  const text = `I am working on a project about improving libraries in Zetland. I have found a table showing the results of a survey among students. They were asked what libraries should prioritise.

According to the table, 28% of respondents chose study spaces. The fiction collection was the first choice of 15% of students. Only 9% selected the music collection as their top priority.

It is worth noting that extending opening hours was more popular than offering games. The figures were 42% and 6% respectively. The difference of 36 percentage points may reflect the fact that many students need a quiet place to work after their classes have finished.

One problem facing students is that they may have to travel home after dark if they stay late at the library. To address this issue, the university could arrange an evening shuttle bus from the library to the student residences. The driver could stop at the main entrance so that nobody would have to wait alone on a deserted street.

In conclusion, I believe that investing in libraries is important for students because it gives everyone access to resources that they might otherwise be unable to afford. This can make it easier for students from different backgrounds to complete their coursework.`;
  const draft=speaking4Draft(["Imagine that you and your friend are doing a project on “Exploring the natural world”.",
      "Leave a voice message to your friend.","• explain your choice of pictures;",
      "• mention advantages of each of the two ways of exploring the natural world;",
      "• mention disadvantages of each of the two ways of exploring the natural world;",
      "• express your opinion on which way you prefer and why.","You have 3 minutes to speak."].join("\n"));
  const condition=speaking4Condition.parse({...draft,photos:[
      {...draft.photos[0],who:"one student",action:"A student is looking through a telescope.",place:"outside"},
      {...draft.photos[1],who:"a group of students",action:"They are examining specimens together.",place:"in a laboratory"}]});
  const assignment=ege38Condition.parse({
  variant: "38.1", text: "38.1 You are doing a project on how to improve Zetland libraries. You found data from a survey conducted among students in Zetland. Comment on the survey data.\n"
    + "The survey question: What should libraries prioritise? Choose one option.\n"
    + "Use the following plan:\n– make an opening statement on the subject of the project;\n– select and report two or three facts;\n"
    + "– make comparisons and give comments;\n– outline a possible problem and suggest a solution;\n– conclude by giving and explaining your opinion on the importance of investing in libraries for students.",
  data: "Opening hours — 42%\nStudy spaces — 28%\nFiction collection — 15%\nMusic collection — 9%\nGames — 6%",
});
  const feedback={correct:true,fields:{text:{text,spans:[]}}};
  const prepared=ege38AssessmentMessages(text,assignment,feedback,[]);
  assert(prepared && prepared.words >= 200 && prepared.words <= 250);
  console.log("Synthetic inputs validated", {words:prepared.words, photos:condition.photos.length});
  return {text,condition,assignment,language:feedback};
}

async function live() {
  const {text,condition,assignment,language}=fixtures();
  if (process.argv.includes("--fixtures-only")) return;
  const local = new URL(process.env.DATABASE_URL ?? "file:///");
  assert(local.hostname === "127.0.0.1" && local.pathname === "/placement_synthetic" && !local.search);
  assert(process.env.MASTER_SYNTHETIC_LIVE === "1" && process.env.BILLING_SCHEDULER === "off");
  if (provider() !== "yandex" || !yandexReady()) {
    console.error("BLOCKED: Yandex AI Studio credentials unavailable. No mock substitution.");
    process.exitCode = 2;
    return;
  }
  assert.equal(await db.user.count(), 0, "Empty isolated test DB required");
  const user = await db.user.create({data:{email: randomUUID()+"@example.test", role:"TEACHER",name:"Synthetic",
    teacherProfile:{create:{trialUntil:new Date(Date.now()+86400000)}}}});
  const ctx = {teacherId:user.id,userId:user.id};
  const models: string[] = [];
  const opts = {singleAttempt:true, onResponse:(name:string)=>models.push(name)};
  try {
    const questions = ["What has the team decided?", "What did you do next?"];
    const answers = ["The team have already agreed on the next step.", "We was early, so we prepared the room."];
    const instructions = "Give short answers about a team meeting.";
    const detected = await run("plspeechlanguage", {questions,answers,instructions,lang:"ru"}, ctx, opts);
    const errors = detected.edits.filter(e=>e.kind==="error");
    const falseFlags = errors.filter(e=>e.part===0);
    const hit = errors.some(e=>e.part===1 && /\bwas\b/i.test(e.original) && /\bwere\b/i.test(e.corrected));
    console.log("Independent detection", {hit, falseFlags:falseFlags.length,unplaced:detected.unplaced});
    // Isolate a single rejected reason. This fixture does not count towards detection accuracy.
    const rejected = {criterion:"grammar",part:0,start:0,end:13,original:"The team have",corrected:"The team has",
      explanation:"Private sentinel",category:"grammar",kind:"error",decision:"dismissed"} as const;
    const evidence = rubricSpeakingEvidence([answers[0]],[rejected]);
    const input = {kind:"speaking" as const, lang:"ru" as const, level:"B2", below:"B1",task:instructions,
      points:[questions[0]],answers:evidence.readable,languageEvidence:evidence.examples,excludedEvidence:evidence.excluded,
      criteria:RUB_V2.speaking.map(c=>({id:c.id,name:c.name_ru,en:c.en,level:c.levels?.B2??"",below:c.levels?.B1??"",
        bands:[5,4,3,2,1,0].map(v=>v+" — "+describe5(c,"B2",v))}))};
    const raw = await run("plspeaking",input,ctx,opts);
    const feedback = formatProductionFeedback(input,raw,{edits:[rejected],unplaced:0});
    const grammar = raw.criteria.grammar;
    assert.equal(feedback.score.scores.grammar,grammar.mark);
    assert.equal(feedback.score.scores.pronunciation,null);
    console.log("Review independently before admission",JSON.stringify({models,raw:grammar,visible:feedback.score.why.grammar,
      requiresTeacher:feedback.score.needsExamples?.includes("grammar")??false}));
    const writing = await assessHomeworkEge38(text,assignment,language,user.id,[]);
    console.log("Writing 38",JSON.stringify({marks:writing.marks,k1:writing.comments.k1}));
    const speaking=await analyzeSpeaking4({teacherId:user.id,names:[],mode:"typed",condition,marks:[],
      text:"Hi! I found two photos for our project about exploring the natural world. In the first picture a student is using a telescope outside. In the second picture several students are examining specimens together in a lab. The first illustrates individual exploration whereas the second represents collaborative research. Working alone lets you set your own pace. In a group you can compare observations and spot mistakes. However, an individual researcher may overlook an error. Group members may find it hard to agree on a method. I prefer working with others because their questions often help me see things differently. What do you think? Talk to you soon!"});
    console.log("Speaking 4",JSON.stringify({aspects:speaking.input.aspects,k1:speaking.comments[0]}));
    const calls=await db.aiCall.findMany({where:{userId:user.id},select:{model:true,ok:true,provider:true,tokensIn:true,tokensOut:true}});
    console.log({calls});
    assert(calls.length>=4 && calls.every(c=>c.ok && c.provider==="yandex" && c.model && c.model!=="mock"));
    assert(hit && !falseFlags.length && !detected.unplaced);
    assert(!/\bhas\b/i.test(JSON.stringify(grammar)) && !feedback.score.needsExamples?.includes("grammar"),
      "Potential dependence on withdrawn evidence. Check original reasoning.");
    assert.equal(writing.marks.k1,3);
    assert.equal(speaking.input.aspects[0],"+");
    assert(!speaking.input.audioReviewed && !speaking.input.language.phonetics);
    console.log("Synthetic smoke checks only. Human review of raw evidence and blind calibration still required.");
  } finally {
    await db.aiCall.deleteMany({where:{userId:user.id}});
    await db.user.delete({where:{id:user.id}});
  }
}
live().catch(error=>{console.error("Live check failed",error instanceof Error ? error.name : "error"); process.exitCode=1;})
  .finally(()=>db.$disconnect());
