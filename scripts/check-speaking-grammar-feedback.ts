import assert from "node:assert/strict";
import { checkWith, cleanFinal, compareEdits, type CheckInput, type Edit, type Llm } from "../src/lib/ai/check-core";
import { analyzeSpeakingFeedback } from "../src/lib/ai/speaking-analysis";
import { readableSpeechText } from "../src/lib/ai/speech-review";

async function main() {
  const text = "We was early. Anna chose an unnoticeable coat. A small drink was next. The kit includes come on tools.";
  const input: CheckInput = {
    task_type: "speech_transcript", level: "B1", exam: "none", task_prompt: "Tell a story.", student_text: text,
    lesson_focus: "", teacher_notes: "", exam_criteria: "",
  };
  assert.notEqual(readableSpeechText("she lives in the US it aids learning", "She lives in the us. It aids learning."),
    "She lives in the us. It aids learning.");
  assert.notEqual(readableSpeechText("we met May", "We met may."), "We met may.");
  assert.notEqual(readableSpeechText("i work at Apple", "I work at apple."), "I work at apple.");
  assert.notEqual(readableSpeechText("we all met Hope", "We all met hope."), "We all met hope.");
  let grammarCalls = 0;
  const grammarModel: Llm = async (model, messages, options) => {
    grammarCalls++;
    assert.match(messages[0].content, /return only grammatical errors/iu);
    assert.match(messages[0].content, /clash with nearby words or the surrounding topic/u);
    assert.match(messages[0].content, /unexpected facts, opinions, and valid expressions do not by themselves/u);
    assert.equal(options?.dataLogging, false);
    return { model, tokensIn: 100, tokensOut: 100, text: JSON.stringify({
      edits: [
        { original: "We was", corrected: "We were", category: "grammar", explanation: "Use were with we." },
        { original: "chose", corrected: "picked", category: "vocabulary", explanation: "Synonym." },
        { original: "unnoticeable", corrected: "unnoticable", category: "grammar", explanation: "Spelling." },
        { original: "includes come on tools", corrected: "includes some tools", category: "grammar", explanation: "Verb complement." },
      ],
      uncertain: [
        { original: "small drink", corrected: "small ring", explanation: "Check the audio." },
        { original: "come on tools", corrected: "common tools", explanation: "The split wording is unlikely in a list of tools. Listen to confirm." },
      ],
      summary: { comment_to_student: "Not requested", main_issues: ["Not requested"] },
      scores: { overall: "7" },
    }) };
  };
  const result = (await checkWith(grammarModel, "synthetic", input, {
    check: "Generic prompt", review: "Generic review", speechGrammarOnly: true, readableSpeech: text,
  })).result;
  assert.equal(grammarCalls, 1);
  assert.equal(result.speech?.mode, "grammar");
  assert.deepEqual(result.edits.map(({ original }) => original), ["We was"]);
  assert.deepEqual(result.speech.uncertain.map(({ original }) => original), ["small drink", "come on tools"]);
  assert.equal(result.summary.comment_to_student, "");
  assert.equal(result.scores, null);
  assert.ok(result.corrected_text.includes("small drink"));
  const originalCheck = structuredClone(result);
  const untrustedEdit = { original: "chose", start: text.indexOf("chose"), end: text.indexOf("chose") + 5, corrected: "picked", category: "vocabulary" };
  const saved = cleanFinal({ ...result, edits: [...result.edits, untrustedEdit],
    summary: { comment_to_student: "Teacher note", task_achievement: "Hidden", estimated_level: "B1" }, scores: { overall: "7" } }, text, result.speech);
  assert.deepEqual(saved?.edits.map(({ original }) => original), ["We was"]);
  assert.equal(saved?.summary.comment_to_student, "Teacher note");
  assert.equal(saved?.summary.estimated_level, "");
  assert.equal(saved?.summary.task_achievement, "");
  assert.equal(saved?.scores, null);
  const grey = { start: text.indexOf("small drink"), end: text.indexOf("small drink") + 11, corrected: "small ring", category: "grammar" };
  assert.deepEqual(cleanFinal({ ...result, edits: [...result.edits, grey] }, text, result.speech)?.edits.map(({ original }) => original), ["We was"]);
  const manual = (original: string, category: Edit["category"], corrected: string) => {
    const start = text.indexOf(original);
    return { start, end: start + original.length, original, category, corrected, explanation: "MANUAL_NOTE_CANARY", by: "teacher" };
  };
  const sourceEdit = manual("A small", "transcription", "A thin");
  const pronunciation = manual("coat", "pronunciation", "");
  const teacherGrammar = manual("chose an", "word_order", "chose an");
  const vocabulary = manual("unnoticeable", "vocabulary", "almost invisible");
  const forged = { ...manual("next", "pronunciation", ""), original: "never" };
  const forgedByAi = { ...manual("next", "pronunciation", ""), by: "ai" };
  const reviewed = cleanFinal({ ...result, edits: [...result.edits, sourceEdit, pronunciation, teacherGrammar, vocabulary, forged, forgedByAi] }, text, result.speech)!;
  assert.deepEqual(reviewed.edits.map(({ category }) => category),
    ["grammar", "word_order", "vocabulary", "pronunciation", "transcription"]);
  assert.equal(reviewed.corrected_text, "We were early. Anna chose an almost invisible coat. A small drink was next. The kit includes come on tools.");
  assert.deepEqual(reviewed.speech, result.speech);
  assert.deepEqual(cleanFinal(reviewed, text, result.speech), reviewed);
  assert.equal(compareEdits(result, reviewed).added, 1);
  let summaryCalls = 0;
  result.edits[0].explanation = "TEACHER_NOTES_CANARY";
  const summaryModel: Llm = async (model, messages, options) => {
    summaryCalls++;
    const data = JSON.parse(messages[1].content);
    assert.deepEqual(Object.keys(data), ["transcript", "grammar_quotes"]);
    assert.deepEqual(data.grammar_quotes, ["We was"]);
    assert.match(data.transcript, /\[имя\]/u);
    assert.match(data.transcript, /\[unclear\]/u);
    assert.doesNotMatch(messages[1].content, /Anna|small drink|come on tools|common tools|A small|A thin|TEACHER_NOTES_CANARY|MANUAL_NOTE_CANARY/u);
    assert.equal(options?.dataLogging, false);
    assert.equal(options?.maxTokens, 700);
    return { model, tokensIn: 100, tokensOut: 100, text: JSON.stringify({
      comment_to_student: "The story was clear. Check agreement. Third sentence.",
      strengths: ["Clear sequence."], main_issues: ["Subject–verb agreement."], next_steps: ["Record two past-tense sentences."],
    }) };
  };
  const summary = await analyzeSpeakingFeedback(summaryModel, "synthetic", text, reviewed, ["Anna"], "en");
  assert.equal(summaryCalls, 1);
  assert.equal(summary.comment_to_student, "The story was clear. Check agreement.");
  assert.deepEqual(summary.main_issues, ["We was → We were"]);
  const misleading: Llm = async (model) => ({ model, tokensIn: 100, tokensOut: 100, text: JSON.stringify({
    comment_to_student: "You spoke at a fast pace. You are C2.", strengths: ["Excellent fluency."],
    main_issues: ["You misused the past perfect."], next_steps: ["Improve your accent."],
  }) });
  const safe = await analyzeSpeakingFeedback(misleading, "synthetic", text, result, ["Anna"], "en");
  assert.equal(safe.comment_to_student, "");
  assert.deepEqual(safe.main_issues, ["We was → We were"]);
  assert.deepEqual(safe.strengths, []);
  assert.deepEqual(safe.next_steps, []);
  assert.deepEqual(result.summary, originalCheck.summary);

  console.log("Speaking homework: grammar-only notes, optional bounded analysis, PII and uncertain audio excluded, teacher feedback cleaned.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
