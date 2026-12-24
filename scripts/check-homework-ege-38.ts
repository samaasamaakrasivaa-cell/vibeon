import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import {
  dataIntegrity, adjacentRepeats, exceedsSourceLimit, readyForWriting, proposedWriting, ege38AssessmentMethod, ege38Comments, ege38Communication, ege38Language, ege38ManualComments, ege38Organization, ege38Result, ege38Rows, ege38Volume, type Ege38Condition,
} from "../src/lib/ege-writing-38";
import {
  verifyGap, acceptedEge38Language, ege38AssessmentMessages, insufficientEge38, parseEge38Assessment, surveyContrasts,
} from "../src/lib/homework-ege-assessment";
import { suggestWritingEdits } from "../src/lib/homework-writing-ai";
import { changeWritingHomework, currentWritingPublication, loadWritingHomework, startHomeworkEge38, writingView } from "../src/lib/homework-writing-server";
import { readWritingWork, writingLiveKey, type WritingFeedback } from "../src/lib/homework-writing";

const condition = {
  variant: "38.1", text: "38.1 You are doing a project on how to improve Planet Z libraries. You found data from a survey conducted among Planet Z students. Comment on the survey data.\n"
    + "The survey question: What should libraries prioritise? Choose one option.\n"
    + "Use the following plan:\n– make an opening statement on the subject of the project;\n– select and report two or three facts;\n"
    + "– make comparisons and give comments;\n– outline a possible problem and suggest a solution;\n– conclude with your opinion and reasons.",
  data: "Opening hours — 42%\nStudy spaces — 28%\nFiction collection — 15%\nMusic collection — 9%\nGames — 6%",
} satisfies Ege38Condition;
const answer = ("However the synthetic library is useful. I has facts on the enviroment. "
  + "The survey has different responses and this paragraph explains them with a simple illustration. ").repeat(7).trim();
const feedback: WritingFeedback = { correct: false, fields: { text: { text: answer, spans: [
  { start: 0, end: 11, kind: "punctuation", note: "PRIVATE_TEACHER_CANARY", replacement: "However, the" },
] } } };

function acceptedCategoryFixture(typoText: string) {
  return acceptedEge38Language(typoText, typoText.length, {
    correct: false, fields: { text: { text: typoText, spans: [
      { start: 0, end: 8, kind: "typo", countsAsError: false, replacement: "students" },
      { start: 9, end: 21, kind: "collocation", replacement: "take a photo" },
    ] } },
  });
}

function rubricDraft(source: string) {
  const aspect = { status: "full", source, note: "Synthetic evidence." };
  return {
    aspects: { opening: { ...aspect, population: "full" }, facts: aspect, comparison: { ...aspect, accuracy: "full", explanation: "full" }, problem: aspect, conclusion: aspect },
    dataUse: { facts: [1, 2, 3], comparisons: [4, 5] },
    style: [], structure: { intro: true, conclusion: true, plan: true, paragraphs: true },
    organization: [], additionalErrors: [], ranges: { grammar: "adequate", vocabulary: "adequate" },
    overview: { summary: "Synthetic overall comment.", priority: "Synthetic next step.", learner: "Your facts are clear. Explain the difference." },
  };
}

function core() {
  assert.equal(ege38Comments.safeParse({ k1: "", k2: "", k3: "", k4: "", k5: "" }).success, false);
  assert.deepEqual(ege38ManualComments.parse({ k1: " Direction. " }), { k1: "Direction.", k2: "", k3: "", k4: "", k5: "" });
  assert.equal(ege38Rows(condition)?.length, 5);
  assert.equal(ege38Rows({ ...condition, data: "Opening hours — 101%\nStudy spaces — 13%" }), null);
  const word = (n: number) => "one ".repeat(n).trim();
  assert.equal(ege38Volume(word(179)).volume, "short");
  assert.equal(ege38Volume(word(180)).volume, "whole");
  assert.equal(ege38Volume(word(275)).evaluatedWords, 275);
  assert.equal(ege38Volume(word(250) + ". Next " + word(25)).evaluatedWords, 250);
  assert.equal(ege38Volume(word(250) + ". next " + word(25)).evaluatedWords, 250);
  assert.equal(ege38Volume("My project\n\n" + word(179)).words, 179);
  assert.equal(ege38Volume(word(249) + " etc. This is a new complete sentence. " + word(26)).evaluatedWords, 250);
  const ambiguous = word(249) + " etc. this is a new complete sentence. " + word(26);
  assert.equal(ege38Volume(ambiguous).evaluatedWords, 250);
  assert.equal(ege38Volume(ambiguous).uncertainBoundary, true);
  assert.equal(insufficientEge38(ambiguous), undefined);
  assert.equal(ege38Volume(word(245) + ". Next one two three Mr. Jones says that this issue takes four words. " + word(30)).evaluatedWords, 245);
  assert.equal(ege38Volume(word(251) + ". Next " + word(24)).evaluatedWords, 251);
  assert.equal(ege38Volume(word(252) + ". Next " + word(23)).evaluatedWords, 252);
  assert.equal(ege38Volume(word(248) + ". Next " + word(27)).evaluatedWords, 248);
  assert.equal(ege38Volume("can't 126 204 25 % English-speaking he / she").words, 5);
  assert.equal(insufficientEge38(word(179))?.total, 0);
  assert.equal(ege38Result({ k1: 0, k2: 3, k3: 3, k4: 3, k5: 2 }).total, 0);
  assert.equal(ege38Result({ k1: 3, k2: 0, k3: 3, k4: 3, k5: 2 }).total, 11);
  // All five content decisions and the independent cap for 0–4 types of style issue.
  const states = ["full", "partial", "missing"] as const;
  for (let pattern = 0; pattern < 3 ** 5; pattern++) {
    const vector = Array.from({ length: 5 }, (_, i) => states[Math.floor(pattern / 3 ** i) % 3]);
    const missing = vector.filter((status) => status === "missing").length;
    const partial = vector.filter((status) => status === "partial").length;
    for (const [style, ceiling] of [3, 3, 2, 2, 1].entries()) {
      assert.equal(ege38Communication(vector, style), Math.max(0, Math.min(ceiling, 3 - missing - Math.floor(partial / 2))));
    }
  }
  assert.equal(ege38Communication(["full", "full", "full", "full", "partial"], 1), 3);
  assert.equal(ege38Communication(["full", "full", "full", "partial", "partial"], 0), 2);
  assert.equal(ege38Communication(["full", "full", "full", "missing", "missing"], 0), 1);
  assert.equal(ege38Organization(1, { intro: false, conclusion: true, plan: true, paragraphs: true }), 1);
  const adequate = { grammar: "adequate", vocabulary: "adequate" } as const;
  assert.equal(ege38Language(3, 5, 1, 1, adequate).k4, 2);
  assert.equal(ege38Language(2, 4, 1, 1, adequate).k3, 1);
  assert.equal(ege38Language(0, 0, 4, 1, adequate).k5, 1);
  assert.equal(ege38Language(0, 0, 4, 1, adequate).ambiguity, undefined);
  assert.match(ege38Language(0, 0, 1, 4, adequate).ambiguity!, /ФИПИ 2027/u);
  assert.equal(ege38Language(0, 0, 5, 0, adequate).k5, 0);
  assert.equal(acceptedEge38Language(answer, 6, feedback).counts.punctuation, 0);
  assert.equal(acceptedEge38Language(answer, answer.length, feedback).counts.punctuation, 1);
  const named = answer + " Test Learner.";
  const input = ege38AssessmentMessages(named, condition, { ...feedback, fields: { text: { ...feedback.fields.text, text: named } } }, ["Test Learner"])!;
  assert.equal(input.accepted.counts.punctuation, 1);
  assert.doesNotMatch(JSON.stringify(input.payload), /PRIVATE_TEACHER_CANARY|Test Learner/u);
  assert.equal(input.payload.answer.replace(/⟦A1S\d+⟧ /gu, ""), named.replace("Test Learner", "[имя]"));
  function reference(request: typeof input, quote: string, requested = 1) {
    let remaining = requested;
    for (const [source, { text }] of request.passages) {
      const count = text.split(quote).length - 1;
      if (remaining <= count) return { source, quote, occurrence: remaining };
      remaining -= count;
    }
    throw new Error("Unanchored synthetic quote");
  }
  const validQuote = "the synthetic library";
  const { source } = reference(input, validQuote);
  const draft = rubricDraft(source);
  const grounded = parseEge38Assessment({ ...draft, comments: {
    k2: "WRONG CRITERION CONTENT", k3: "WRONG COMPARISON", k4: "WRONG PROBLEM SOLUTION",
  } }, input);
  assert.equal(dataIntegrity([47,30,10,7,5].map(percent=>({percent})),condition.text)?.includes("99%"),true);
  assert.equal(dataIntegrity([48,30,10,7,5].map(percent=>({percent})),condition.text),undefined);
  assert.equal(verifyGap("a gap of 22% (30% versus 8%)",[30,8])?.status,"ambiguous");
  assert.equal(verifyGap("a relative increase of 22% (30% versus 8%)",[30,8])?.status,"wrong");
  assert.equal(verifyGap("a relative increase of 275% (30% versus 8%)",[30,8]),undefined);
  assert.equal(exceedsSourceLimit(200,60),false);
  assert.equal(exceedsSourceLimit(200,61),true);
  const artificialSample = "I think think think that " + "word ".repeat(176);
  const repeats = adjacentRepeats(artificialSample).slice(0,2).map(t=>t.index);
  assert.equal(ege38Volume(artificialSample).words,181);
  assert.equal(ege38Volume(artificialSample,repeats).volume,"short");
  const contested = parseEge38Assessment({...draft,aspects:{...draft.aspects,problem:{
    ...draft.aspects.problem,status:"partial",alternative:{status:"full",reason:"The implied actor is clear."}}}},input);
  assert.equal(contested.evidence.aspects[3].status,"full");
  assert.equal(contested.evidence.aspects[3].alternative?.status,"partial");
  assert.equal(readyForWriting(contested.evidence),false);
  assert.equal(readyForWriting(contested.evidence,{...proposedWriting(contested.evidence),checkedReadings:true}),true);
  assert.doesNotMatch(JSON.stringify(contested.comments),/alternative|checkedReadings/u);
  assert.throws(()=>parseEge38Assessment({...draft,organization:[{kind:"logic",source,quote:validQuote,
    conflict:{source,quote:"invented text"},note:"Contradiction."}]},input),{reason:"evidence",criterion:"k2"});
  assert.equal(grounded.total, 14);
  assert.match(grounded.comments.k1, /Аспект 1 · Вступление · \+ раскрыт/u);
  assert.match(grounded.comments.k1, /Аспект 6 · Нейтральный стиль · \+/u);
  assert.match(grounded.comments.k2, /логика, план, абзацы и средства связи/u);
  assert.match(grounded.comments.k3, /словарный запас/u);
  assert.match(grounded.comments.k4, /грамматических конструкций/u);
  assert.match(grounded.overview ?? "", /Synthetic overall comment.[\s\S]*Рекомендация[\s\S]*Synthetic next step/u);
  assert.match(grounded.overview ?? "", /Individual feedback\nYour facts are clear/u);
  assert.doesNotMatch(JSON.stringify(grounded), /WRONG|A1S\d+/u);
  assert.throws(() => parseEge38Assessment(rubricDraft("A9S9"), input), { reason: "evidence", criterion: "k1" });
  const privateSource = reference(input, "[имя]").source;
  assert.throws(() => parseEge38Assessment(rubricDraft(privateSource), input), { reason: "evidence", criterion: "k1" });
  const maskedIntroduction = "After interviewing Test Learner, I started a project on local libraries for teens in Testland. " + answer;
  const maskedInput = ege38AssessmentMessages(maskedIntroduction, condition, { correct: false, fields: {} }, ["Test Learner"])!;
  const introduction = reference(maskedInput, "I started a project").source;
  const maskedReport = parseEge38Assessment(rubricDraft(introduction), maskedInput);
  assert.doesNotMatch(JSON.stringify(maskedReport), /Test Learner|\[имя\]/u);

  const zetland = { ...condition, text: condition.text.replaceAll("Planet Z students", "Zetland schoolchildren") };
  const withoutPlace = "I am working on a project about what schoolchildren value in local libraries. " + answer;
  const noPlaceInput = ege38AssessmentMessages(withoutPlace, zetland, { correct: false, fields: {} }, [])!;
  assert.equal(noPlaceInput.payload.population, "Zetland schoolchildren");
  const noPlace = parseEge38Assessment(rubricDraft("A1S1"), noPlaceInput);
  assert.equal(noPlace.marks.k1, 3); // One incomplete content aspect is allowed.
  assert.match(noPlace.comments.k1, /Вступление · ± раскрыт частично[\s\S]*among schoolchildren in Zetland/u);
  assert.match(noPlace.comments.k1, /Сравнение и комментарий · \+ раскрыт/u); // Compares two rows outside A2.
  const scopeComplete = ege38AssessmentMessages(withoutPlace.replace("schoolchildren value", "Zetland schoolchildren value"), zetland, { correct: false, fields: {} }, [])!;
  assert.match(parseEge38Assessment(rubricDraft("A1S1"), scopeComplete).comments.k1, /Вступление · \+ раскрыт/u);
  const demonym = ege38AssessmentMessages(withoutPlace.replace("schoolchildren value", "Zetlandic schoolchildren value"), zetland, { correct: false, fields: {} }, [])!;
  assert.match(parseEge38Assessment(rubricDraft("A1S1"), demonym).comments.k1, /Вступление · \+ раскрыт/u);
  const noParagraphs = parseEge38Assessment({ ...draft, structure: { ...draft.structure, paragraphs: false } }, input);
  assert.equal(noParagraphs.marks.k2, 0);
  assert.match(noParagraphs.comments.k2, /Деление на абзацы отсутствует/u);
  assert.match(noParagraphs.comments.k2, /Дополнительных замечаний/u);
  assert.throws(() => parseEge38Assessment({ ...draft, ranges: { ...draft.ranges, grammar: "limited" } }, input),
    { reason: "evidence", criterion: "k4" });
  const twoRows = parseEge38Assessment({ ...draft, dataUse: { facts: [1, 2], comparisons: [1, 2] } }, input);
  assert.match(twoRows.comments.k1, /Сравнение и комментарий · ± раскрыт частично[\s\S]*меньше трёх/u);
  assert.match(twoRows.comments.k1, /Сохраните сравнение/u);
  for (const [a, b, gapPP, ratio] of [[48, 7, 41, 6.8571], [7, 5, 2, 1.4], [30, 8, 22, 3.75],
    [25, 25, 0, 1], [2, 1, 1, 2], [5, 0, 5, null]] as const) {
    for (const [x, y] of [[a, b], [b, a]]) {
      assert.deepEqual(surveyContrasts([{ percent: x }, { percent: y }]), [{ rows: x >= y ? [1, 2] : [2, 1], gapPP, ratio }]);
    }
  }
  for (const variant of ["38.1", "38.2"] as const) {
    const task = { variant, text: zetland.text.replace("38.1", variant)
      .replace("how to improve Planet Z libraries", "what schoolchildren like about New Year celebrations")
      .replace("What should libraries prioritise?", "What makes New Year special for you?"),
      data: "Gifts — 48%\nBreak — 30%\nAtmosphere — 10%\nFamily — 7%\nActivities — 5%" };
    const essay = "Zetland schoolchildren chose a break (30%), atmosphere (10%) and activities (5%). "
      + "Gifts led family time by 41 percentage points (48% vs 7%). " + answer;
    const message = ege38AssessmentMessages(essay, task, { correct: false, fields: {} }, [])!;
    assert.equal(message.payload.contrasts.length, 10);
    for (const note of ["Подарки получают реже.", "У школьников мало карманных денег."]) {
      const result = parseEge38Assessment({ ...draft, dataUse: { facts: [2, 3, 5], comparisons: [1, 4] },
        aspects: { ...draft.aspects, comparison: { ...draft.aspects.comparison, source: "A1S2", note } } }, message);
      assert.match(result.comments.k1, /Сравнение и комментарий · \+ раскрыт/u);
      assert.ok(result.comments.k1.includes(note));
    }
  }
  for (const location of ["", " below"]) for (const gap of [" ", "\n"]) {
    const lead = "According to the table" + location + "." + gap + "30% chose a break. ";
    const message = ege38AssessmentMessages(lead + answer, condition, { correct: false, fields: {} }, [])!;
    const report = parseEge38Assessment({ ...draft, organization: location
      ? [{ ...reference(message, "below"), kind: "reference", note: "В работе нет таблицы ниже." },
        { ...reference(message, "below."), kind: "logic", note: "Ошибка на стыке." }]
      : [{ ...reference(message, "table."), kind: "logic", note: "Ошибка на стыке." }] }, message);
    assert.equal(report.marks.k2, location ? 2 : 3);
    assert.doesNotMatch(report.comments.k2, /Ошибка на стыке/u);
    if (location) assert.match(report.comments.k2, /Учтено замечаний по организации · 1\.[\s\S]*В работе нет таблицы ниже/u);
    assert.match(report.comments.k5, /Пунктуационных: 1/u);
  }
  const grammarText = "He work. She play. It rain. They is. " + answer;
  const groupedInput = ege38AssessmentMessages(grammarText, condition, { correct: false, fields: { text: {
    text: grammarText, spans: ["He work", "She play", "It rain", "They is"].map((item, index) => ({
      start: grammarText.indexOf(item), end: grammarText.indexOf(item) + item.length, kind: "grammar" as const,
      replacement: index === 3 ? "They are" : item + "s", note: "Check agreement",
    })) } } }, [])!;
  const groupedReport = parseEge38Assessment(draft, groupedInput);
  assert.equal(groupedReport.marks.k4, 3);
  assert.deepEqual(groupedReport.review?.suggested.map(x => x.group), [0, 0, 0, 3]);
  assert.match(groupedReport.comments.k4, /грамматических ошибок · 2/u);
  const articles = ["in table provided", "in a chart provided", "of respondents", "of participants"];
  const articlesText = articles.join(". ") + ". " + answer;
  const articleInput = ege38AssessmentMessages(articlesText, condition, { correct: false, fields: { text: {
    text: articlesText, spans: articles.map((item, i) => ({ kind: "grammar" as const, note: "Article",
      start: articlesText.indexOf(item), end: articlesText.indexOf(item) + item.length,
      replacement: ["in the table provided", "in the chart provided", "of the respondents", "of the participants"][i],
    })) } } }, [])!;
  const articleReport = parseEge38Assessment({ ...draft, rules: [
    { ids: [1, 2], rule: "G01 · конкретное единственное" },
    { ids: [3, 4], rule: "G02 · конкретное множественное" },
  ] }, articleInput);
  assert.deepEqual(articleReport.review?.suggested.map(x => x.group), [0, 0, 2, 2]);
  assert.match(articleReport.comments.k4, /грамматических ошибок · 2/u);
  const splitFact = "According to the table when asked which option they liked best. 42% of respondents chose longer opening hours.\n" + answer;
  const splitInput = ege38AssessmentMessages(splitFact, condition, { correct: false, fields: {} }, [])!;
  const splitBoundary = reference(splitInput, "they liked best.");
  assert.equal(splitInput.payload.factLeadIn, splitBoundary.source);
  const splitReport = parseEge38Assessment({ ...draft, organization: [
    { ...splitBoundary, kind: "logic", note: "Тот же стык вводной части и числа." },
  ], additionalErrors: [
    { ...splitBoundary, kind: "punctuation", correction: "they liked best,", note: "Факт продолжает вводную часть." },
  ] }, splitInput);
  assert.equal(splitReport.marks.k2, 3);
  assert.match(splitReport.comments.k5, /Пунктуационных: 1[\s\S]*Число продолжает вводную часть/u);
  assert.doesNotMatch(splitReport.comments.k2, /Тот же стык/u);
  const phrase = "According to the table when asked which option they liked best.";
  for (const countsAsError of [false, true]) {
    for (const replacement of [undefined, "According to the table, when asked which option they liked best,"]) {
      const reviewed = ege38AssessmentMessages(splitFact, condition, { correct: false, fields: { text: { text: splitFact, spans: [
        { start: 0, end: phrase.length, kind: "punctuation", note: "Решение преподавателя.", countsAsError, replacement },
      ] } } }, [])!;
      const report = parseEge38Assessment({ ...draft, additionalErrors: [
        { ...splitBoundary, kind: "punctuation", correction: "they liked best,", note: "Тот же знак." },
        { ...splitBoundary, kind: "punctuation", correction: "they liked best", note: "То же место, другая форма исправления." },
      ] }, reviewed);
      assert.match(report.comments.k5, new RegExp(`Пунктуационных: ${Number(countsAsError)}\\.`, "u"));
    }
  }
  const crossBoundary = parseEge38Assessment({ ...draft, organization: [
    { ...splitBoundary, kind: "logic", quote: "they liked best. 42%", note: "Тот же стык рядом с числом." },
  ], additionalErrors: [
    { ...splitBoundary, kind: "punctuation", quote: "they liked best. 42%", correction: "they liked best, 42%", note: "Та же точка на стыке." },
  ] }, splitInput);
  assert.equal(crossBoundary.marks.k2, 3);
  assert.match(crossBoundary.comments.k5, /Пунктуационных: 1/u);
  assert.doesNotMatch(crossBoundary.comments.k5, /Та же точка на стыке/u);
  const following = parseEge38Assessment({ ...draft, organization: [
    { ...reference(splitInput, "42% of respondents"), kind: "logic", note: "Отдельное замечание после стыка." },
  ] }, splitInput);
  assert.equal(following.marks.k2, 2);
  assert.match(following.comments.k2, /Отдельное замечание/u);
  for (const countsAsError of [false, true]) {
    const quote = "best. 42%";
    const start = splitFact.indexOf(quote);
    const reviewed = ege38AssessmentMessages(splitFact, condition, { correct: false, fields: { text: { text: splitFact, spans: [
      { start, end: start + quote.length, kind: "punctuation", replacement: "best; 42%", countsAsError },
    ] } } }, [])!;
    assert.match(parseEge38Assessment(draft, reviewed).comments.k5, new RegExp(`Пунктуационных: ${Number(countsAsError)}\\.`, "u"));
  }
  const additionally = [
    { kind: "punctuation", ...reference(input, "However the"), correction: "However, the", note: "Duplicate with approved." },
    { kind: "punctuation", ...reference(input, "facts on the"), correction: "facts, on the", note: "Synthetic additional." },
  ];
  const supplemented = parseEge38Assessment({ ...draft, additionalErrors: additionally }, input);
  assert.equal(supplemented.marks.k5, 1);
  assert.match(supplemented.comments.k5, /Synthetic additional/u);
  assert.doesNotMatch(supplemented.comments.k5, /Duplicate with approved/u);
  const neutral = { ...feedback, fields: { text: { ...feedback.fields.text, text: named, spans: [
    { ...feedback.fields.text.spans[0], countsAsError: false },
    { ...feedback.fields.text.spans[0], countsAsError: true },
  ] } } };
  const neutralInput = ege38AssessmentMessages(named, condition, neutral, [])!;
  assert.equal(neutralInput.accepted.counts.punctuation, 0);
  assert.equal(neutralInput.payload.excluded.length, 1);
  const neutralReport = parseEge38Assessment({ ...draft, additionalErrors: additionally }, neutralInput);
  assert.equal(neutralReport.marks.k5, 2);
  assert.match(neutralReport.comments.k5, /Synthetic additional/u);
  assert.doesNotMatch(neutralReport.comments.k5, /Duplicate with approved/u);
  const choices = { correct: false, fields: { text: { text: named, spans: [
    { start: 0, end: 11, kind: "cohesion" as const, countsAsError: false, replacement: "In contrast the" },
    { start: 0, end: 11, kind: "register" as const, countsAsError: false, replacement: "In contrast the" },
  ] } } };
  const reviewedPassage = ege38AssessmentMessages(named, condition, choices, [])!;
  const pointer = reference(reviewedPassage, "However the synthetic");
  const organization = { ...pointer, note: "Synthetic cohesion." };
  const style = [{ ...pointer, kind: "informal" }, { ...reference(reviewedPassage, "I has facts"), kind: "conversational" }];
  const exempt = parseEge38Assessment({ ...draft, organization: [organization], style }, reviewedPassage);
  assert.equal(exempt.marks.k1, 3);
  assert.equal(exempt.marks.k2, 3);
  const second = reference(reviewedPassage, "However the synthetic", 2);
  const laterOccurrence = parseEge38Assessment({ ...draft, organization: [{ ...organization, ...second }],
    style: [{ ...style[0], ...second }, style[1]] }, reviewedPassage);
  assert.equal(laterOccurrence.marks.k1, 2);
  assert.equal(laterOccurrence.marks.k2, 2);
  assert.throws(() => parseEge38Assessment({ ...draft, organization: [{ ...organization, source: style[1].source }] }, reviewedPassage),
    { reason: "evidence", criterion: "k2" });
  const boundaryText = "The share was 3.5%, e.g. for pupils in the first group.\nOne group and one group used the library.\n\n" + answer;
  const boundary = ege38AssessmentMessages(boundaryText, condition, { correct: false, fields: {} }, [])!;
  const decimal = reference(boundary, "3.5%, e.g. for pupils");
  const repeated = reference(boundary, "one group", 1);
  const occurrenceText = "One group and one group used one group at the library.\n" + answer;
  const repeatInput = ege38AssessmentMessages(occurrenceText, condition, { correct: false, fields: {} }, [])!;
  const exactRepeat = reference(repeatInput, "one group", 2);
  assert.equal(exactRepeat.occurrence, 2);
  assert.equal(repeated.occurrence, 1);
  assert.match(boundary.payload.answer, /\n\n⟦A1S\d+⟧ /u);
  assert.doesNotThrow(() => parseEge38Assessment({ ...draft,
    organization: [{ ...decimal, kind: "numeric_notation", note: "Synthetic numeric notation." }] }, boundary));
  assert.throws(() => parseEge38Assessment({ ...draft, organization: [{ ...exactRepeat, occurrence: undefined, note: "Ambiguous." }] }, repeatInput),
    { reason: "evidence", criterion: "k2" });
  const independentText = "Why don't you give this a try? " + answer;
  const contractionInput = ege38AssessmentMessages(independentText, condition, { correct: false, fields: {
    text: { text: independentText, spans: [{ start: 4, end: 9, kind: "register", countsAsError: false, replacement: "do not" }] },
  } }, [])!;
  const contractionSource = reference(contractionInput, validQuote).source;
  const independentStyle = parseEge38Assessment({ ...rubricDraft(contractionSource), style: [
    { ...reference(contractionInput, "Why don't you give this a try?"), kind: "rhetorical" },
    { ...reference(contractionInput, "don't"), kind: "contraction" },
    { ...reference(contractionInput, "I has facts"), kind: "informal" },
  ] }, contractionInput);
  assert.equal(independentStyle.marks.k1, 2);
  assert.equal(parseEge38Assessment({ ...draft, organization: [{ ...organization, kind: "logic" }] }, reviewedPassage).marks.k2, 2);
  const typoText = "studnets make a photo.";
  const typoAndCollocation = acceptedCategoryFixture(typoText);
  assert.equal(typoAndCollocation.counts.spelling, 0);
  assert.equal(typoAndCollocation.counts.vocabulary, 1);
  const independent = parseEge38Assessment({ ...draft, additionalErrors: [
    { kind: "grammar", ...reference(input, "the synthetic"), correction: "a synthetic", note: "Independent fixture." },
  ] }, input);
  assert.match(independent.comments.k4, /Independent fixture/u);
  const grammarSource = answer.indexOf("I has");
  const equivalent = ege38AssessmentMessages(answer, condition, { correct: false, fields: { text: { text: answer, spans: [
    { start: grammarSource, end: grammarSource + 5, kind: "grammar", replacement: "I have", note: "Approved." },
  ] } } }, [])!;
  const withoutDuplicate = parseEge38Assessment({ ...draft, additionalErrors: [
    { kind: "grammar", ...reference(equivalent, "has facts"), correction: "have facts", note: "Same correction." },
  ] }, equivalent);
  assert.doesNotMatch(withoutDuplicate.comments.k4, /Same correction/u);
  const duplicateApproved = { correct: false, fields: { text: { text: answer, spans: [
    { start: grammarSource, end: grammarSource + 5, kind: "grammar" as const, replacement: "I have", note: "First." },
    { start: grammarSource + 2, end: grammarSource + 5, kind: "grammar" as const, replacement: "have", note: "Same edited range." },
  ] } } };
  assert.equal(acceptedEge38Language(answer, answer.length, duplicateApproved).counts.grammar, 1);
  const loose = answer + " The aim is to loose weight.";
  const offset = loose.indexOf("loose");
  const looseInput = ege38AssessmentMessages(loose, condition, { correct: false, fields: { text: { text: loose, spans: [
    { start: offset, end: offset + 5, kind: "spelling", replacement: "lose", note: "Spelling in language draft." },
  ] } } }, [])!;
  const reclassified = parseEge38Assessment({ ...draft, additionalErrors: [
    { kind: "vocabulary", ...reference(looseInput, "loose weight"), correction: "lose weight", note: "Changes meaning.", reclassifySpelling: true },
  ] }, looseInput);
  assert.match(reclassified.comments.k3, /Changes meaning/u);
  assert.match(reclassified.comments.k5, /орфографических замечаний: 0/u);
  assert.throws(() => parseEge38Assessment({ ...draft, aspects: [] }, input));
}

async function syntheticWritingProvider(teacherId: string) {
  const savedFetch = globalThis.fetch;
  const values = { text: 'FixtureName: I has plans. However the {draft} says "try". I has notes. Mail: sample@example.test.' };
  const grammar = { field: "text", original: "I has", occurrence: 2, category: "grammar", explanation: 'Use "have" {here}.', correction: "I have" };
  const punctuation = { ...grammar, original: "However the", occurrence: 1, category: "punctuation", correction: "However, the" };
  const essayText = "In my opinion the environment matter. I borrowed a book to my friend. The studnets wrote «a usefull plan».";
  let calls = 0;
  const mockResponse = (content: string, finishReason = "stop", fieldNames = ["text"]) => {
    globalThis.fetch = async (target, options) => {
      calls++;
      assert.equal(String(target), "https://llm.api.cloud.yandex.net/v1/chat/completions");
      assert.equal(new Headers(options?.headers).get("x-data-logging-enabled"), "false");
      const { max_tokens, messages } = JSON.parse(String(options?.body));
      assert.equal(max_tokens, 1800);
      assert.equal(messages.length, 2);
      assert.equal(messages[0].role, "system");
      assert.equal(messages[1].role, "user");
      assert.doesNotMatch(messages[0].content, /\bK[1-5]\b|communicative task|survey data|exam score/iu);
      assert.deepEqual(JSON.parse(messages[1].content), fieldNames.map((field) =>
        ({ field, text: '[имя]: I has plans. However the {draft} says "try". I has notes. Mail: [email]' })));
      return Response.json({ choices: [{ finish_reason: finishReason, message: { content } }], usage: { prompt_tokens: 540, completion_tokens: 230 } });
    };
  };
  const review = (essay = true) => suggestWritingEdits(values, teacherId, ["FixtureName"], "ru", essay);
  try {
    process.env.AI_PROVIDER = "yandex";
    mockResponse(`[${JSON.stringify(grammar)},${JSON.stringify(punctuation)},{"field":"text","original":"partial`, "length");
    const partial = await review();
    assert.equal(partial.partial, true);
    assert.equal(calls, 1);
    assert.deepEqual(partial.suggestions.text.map(({ start, kind }) => [start, kind]),
      [[values.text.lastIndexOf("I has"), "grammar"], [values.text.indexOf("However the"), "punctuation"]]);
    mockResponse(JSON.stringify([grammar, grammar, { ...grammar, original: "[имя]" }, { ...grammar, occurrence: 3 }, { ...grammar, category: "invalid" }]));
    const filtered = await review();
    assert.equal(filtered.partial, true);
    assert.equal(filtered.suggestions.text.length, 1);
    assert.equal(calls, 2);
    mockResponse(JSON.stringify([grammar, punctuation]));
    const open = await review(false);
    assert.equal(open.partial, false);
    assert.deepEqual(open.suggestions.text.map(({ kind }) => kind), ["grammar"]);
    mockResponse("[]");
    assert.deepEqual(await review(), { suggestions: {}, partial: false });
    mockResponse("[{", "length");
    await assert.rejects(review(), /response/);
    mockResponse(JSON.stringify([grammar]), "content_filter");
    await assert.rejects(review(), /response/);
    mockResponse("invalid json");
    await assert.rejects(review(), /response/);
    mockResponse('Here are the requested edits.\n\x60\x60\x60json\n' + JSON.stringify({
      edits: [{ ...punctuation, field: undefined, occurrence: undefined }, { ...grammar, occurrence: undefined }],
    }) + '\n\x60\x60\x60\nEnd of review.');
    const wrapped = await review();
    assert.equal(wrapped.partial, true);
    assert.deepEqual(wrapped.suggestions.text.map(({ kind }) => kind), ["punctuation"]);
    mockResponse(JSON.stringify({ edits: [{ ...punctuation, field: "essay", occurrence: undefined }] }));
    assert.equal((await review()).partial, false);
    mockResponse(JSON.stringify({ edits: [{ ...punctuation, field: "other", occurrence: undefined }] }));
    await assert.rejects(review(), { detail: "anchor" });
    mockResponse(JSON.stringify({ edits: [{ ...punctuation, field: undefined, occurrence: undefined }] }), "stop", ["text", "second"]);
    await assert.rejects(suggestWritingEdits({ ...values, second: values.text }, teacherId, ["FixtureName"], "ru", true), /response/);
    const masked = '[имя]: I has plans. However the {draft} says "try". I has notes. Mail: [email]';
    mockResponse(JSON.stringify({ edits: [{ ...grammar, occurrence: "2", start: String(masked.lastIndexOf("I has")) }] }));
    assert.equal((await review()).suggestions.text[0].start, values.text.lastIndexOf("I has"));
    mockResponse(JSON.stringify({ edits: [{ ...grammar, occurrence: "2", start: masked.indexOf("I has") }] }));
    await assert.rejects(review(), { detail: "anchor" });
    mockResponse(`{"edits":[${JSON.stringify(punctuation)},{"original":`, "length");
    const truncated = await review();
    assert.equal(truncated.partial, true);
    assert.equal(truncated.suggestions.text.length, 1);
    mockResponse('{"edits":[]}');
    assert.deepEqual(await review(), { suggestions: {}, partial: false });
    mockResponse("I could not complete the review. []");
    await assert.rejects(review(), /response/);
    globalThis.fetch = async (_target, options) => {
      calls++;
      const { messages } = JSON.parse(String(options?.body));
      assert.deepEqual(JSON.parse(messages[1].content), [{ field: "text", text: essayText }]);
      const edits = [
        ["In my opinion the", "In my opinion, the", "punctuation"],
        ['"a usefull plan"', "«a useful plan»", "orthography"],
        ["matter", "matters", "word order"],
        ["borrowed a book to", "lent a book to", "lexis"],
        ["studnets", "students", "typo"],
      ].map(([quote, corrected, category]) => ({ quote, corrected, category, explanation: "Language issue." }));
      return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ edits }) } }] });
    };
    const essayReview = await suggestWritingEdits({ text: essayText }, teacherId, [], "en", true);
    assert.equal(essayReview.partial, false);
    assert.deepEqual(essayReview.suggestions.text.map(({ kind }) => kind), ["punctuation", "spelling", "grammar", "vocabulary", "typo"]);
    const typographic = essayReview.suggestions.text.find(({ kind }) => kind === "spelling")!;
    assert.equal(essayText.slice(typographic.start, typographic.end), "«a usefull plan»");
    const repeated = "The bus can't leave. The train can’t leave.";
    const secondQuote = repeated.indexOf("can’t");
    for (const location of [{ occurrence: 2, start: secondQuote }, {}]) {
      globalThis.fetch = async () => {
        calls++;
        const content = JSON.stringify({ edits: [{ original: "can't", corrected: "cannot",
          category: "grammar", explanation: "Synthetic evidence.", ...location }] });
        return Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });
      };
      const repeatedReview = suggestWritingEdits({ text: repeated }, teacherId, [], "en", true);
      if ("start" in location) {
        const span = (await repeatedReview).suggestions.text[0];
        assert.equal(span.start, secondQuote);
        assert.equal(repeated.slice(span.start, span.end), "can’t");
      } else {
        await assert.rejects(repeatedReview, { detail: "anchor" });
      }
    }
    globalThis.fetch = async () => {
      calls++;
      return Response.json({ choices: [{ finish_reason: "length", message: { content: "" } }] });
    };
    const textWithTypos = "FixtureName is helping teh studnets and thier new friend.";
    await assert.rejects(suggestWritingEdits({ text: textWithTypos }, teacherId, ["FixtureName"], "ru", true), { detail: "empty" });
    await assert.rejects(suggestWritingEdits({ text: textWithTypos }, teacherId, ["FixtureName"], "ru", false), { detail: "empty" });
    globalThis.fetch = async () => { calls++; throw new DOMException("Synthetic timeout", "TimeoutError"); };
    await assert.rejects(review(), { name: "TimeoutError" });
    assert.equal(calls, 22);
  } finally {
    globalThis.fetch = savedFetch;
    process.env.AI_PROVIDER = "mock";
    await db.aiCall.deleteMany({ where: { teacherId } });
  }
}

async function database() {
  const local = new URL(process.env.DATABASE_URL ?? "");
  assert.ok(["localhost", "127.0.0.1"].includes(local.hostname), "Isolated fixture database required");
  assert.equal(process.env.AI_PROVIDER, "mock");
  const tag = randomUUID();
  const teacher = await db.user.create({ data: { name: "Synthetic teacher", email: `${tag}-t@example.test`, role: "TEACHER", teacherProfile: { create: {} } } });
  const actorIds = [teacher.id];
  try {
    const course = await db.course.create({ data: { teacherId: teacher.id, title: "Synthetic EGE writing" } });
    const unit = await db.unit.create({ data: { courseId: course.id, title: "Synthetic EGE writing" } });
    const template = await db.lessonTemplate.create({ data: { unitId: unit.id, title: "Synthetic EGE writing" } });
    const task = await db.task.create({ data: { templateId: template.id, type: "essay", title: "EGE 38.1", order: 0, section: "homework", content: condition.text } });
    const ids = await Promise.all([0, 1].map(async (n) => {
      const pupil = await db.user.create({ data: { name: `Synthetic pupil ${n}`, email: `${tag}-${n}@example.test`, role: "STUDENT" } });
      actorIds.push(pupil.id);
      const student = await db.student.create({ data: { userId: pupil.id, teacherId: teacher.id, name: pupil.name, status: "ACTIVE" } });
      const lesson = await db.lessonInstance.create({ data: { teacherId: teacher.id, studentId: student.id, templateId: template.id,
        startsAt: new Date(), status: "DONE", finishedAt: new Date(), homework: { create: { taskIds: [task.id], manual: true } } } });
      await db.answer.create({ data: { lessonInstanceId: lesson.id, studentId: student.id, taskId: task.id, payload: { text: answer }, status: "NEEDS_REVIEW" } });
      return { pupil, student, lesson };
    }));
    const [a, b] = ids;
    const taskId = task.id;
    const view = async (item = a, staff = false) => writingView((await loadWritingHomework(db, item.lesson.id, staff ? teacher : item.pupil))!, staff);
    const publication = async (item = a) => {
      const { work, answerById } = (await loadWritingHomework(db, item.lesson.id, teacher))!;
      return currentWritingPublication(work, task, answerById.get(taskId));
    };
    const credentials = async () => {
      const { version, answerKey, batchId } = await view(a, true);
      return { version, answerKey, batchId };
    };
    const languageCredentials = async () => {
      const { version, answerKey, batchId, tasks } = await view(a, true);
      const attemptKey = tasks[0].ege38?.attemptKey;
      assert.ok(attemptKey);
      return { version, answerKey, batchId, attemptKey };
    };
    const { suggestions: generated } = await suggestWritingEdits({ text: answer }, teacher.id, [], "ru", true);
    assert.ok(generated.text.some(({ kind }) => kind === "punctuation"));
    assert.ok(generated.text.some(({ kind }) => kind === "spelling"));
    assert.ok(generated.text.some(({ kind }) => kind === "grammar"));
    const { suggestions: extras } = await suggestWritingEdits({ text: "The studnets make a photo." }, teacher.id, [], "ru", true);
    assert.deepEqual(extras.text.map(({ kind }) => kind), ["typo", "collocation"]);
    await syntheticWritingProvider(teacher.id);
    assert.equal(await loadWritingHomework(db, b.lesson.id, a.pupil), null);
    const language = { type: "publishLanguage" as const, taskId, feedback, ...await languageCredentials() };
    assert.equal((await changeWritingHomework(a.lesson.id, a.pupil, language)).status, 403);
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, language)).status, 200);
    assert.equal((await view()).tasks[0].published?.fields.text.spans[0].kind, "punctuation");
    assert.equal((await view()).tasks[0].state, undefined);
    const languagePublication = await publication();
    assert.ok(languagePublication);
    assert.deepEqual(languagePublication.values, { text: answer });
    assert.deepEqual(languagePublication.feedback, feedback);
    assert.equal(languagePublication.report, undefined);
    assert.equal(await publication(b), undefined);
    const emptyComments = { k1: "", k2: "", k3: "", k4: "", k5: "" };
    const attemptKey = (await view(a, true)).tasks[0].ege38?.attemptKey;
    assert.ok(attemptKey);
    const manual = { type: "publishManualEge38" as const, taskId, attemptKey, marks: { k1: 2, k2: 2, k3: 2, k4: 2, k5: 2 },
      comments: emptyComments, ...await credentials() };
    const callsBeforeManual = await db.aiCall.count({ where: { teacherId: teacher.id } });
    assert.equal((await changeWritingHomework(a.lesson.id, a.pupil, manual)).status, 403);
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, manual)).status, 200);
    assert.equal(await db.aiCall.count({ where: { teacherId: teacher.id } }), callsBeforeManual);
    const manuallyPublished = (await view()).tasks[0].ege38?.published;
    assert.equal(manuallyPublished?.manual, true);
    assert.equal((await view()).tasks[0].ege38?.attemptKey, undefined);
    assert.equal(manuallyPublished?.total, 10);
    assert.deepEqual(manuallyPublished?.comments, emptyComments);
    assert.equal((await view(a, true)).tasks[0].ege38?.draft, undefined);
    assert.equal((await view(b)).tasks[0].ege38, undefined);
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, manual)).status, 409);
    const assessment = { type: "assessEge38" as const, taskId, condition, ...await credentials() };
    assert.equal((await startHomeworkEge38(a.lesson.id, teacher, { ...assessment, condition: { ...condition, data: "" } })).status, 422);
    const race = await Promise.all([startHomeworkEge38(a.lesson.id, teacher, assessment), startHomeworkEge38(a.lesson.id, teacher, assessment)]);
    assert.deepEqual(race.map(({ status }) => status).sort(), [200, 409]);
    const draft = (await view(a, true)).tasks[0].ege38?.draft;
    assert.ok(draft);
    assert.equal(draft.method, ege38AssessmentMethod);
    assert.equal((await view()).tasks[0].ege38?.draft, undefined);
    assert.equal((await view()).tasks[0].ege38?.published?.total, 10);
    assert.equal((await publication())?.report?.total, 10);
    assert.equal((await view(b)).tasks[0].ege38, undefined);
    const approval = { type: "publishEge38" as const, taskId, assessmentId: draft.id, marks: { ...draft.marks, k3: 2 },
      comments: draft.comments, overview: "Edited by the teacher.", ...await credentials() };
    assert.ok(draft.review?.entries.length);
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, { ...approval, choices: [{ group: 80, gross: false }] })).status, 422);
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, { ...approval, choices: draft.review!.suggested })).status, 200);
    assert.deepEqual((await view(a, true)).tasks[0].ege38?.draft?.review?.confirmed, draft.review!.suggested);
    assert.ok(!JSON.stringify((await view()).tasks[0].ege38).includes("suggested"));
    assert.equal((await view()).tasks[0].ege38?.published?.total, 13);
    assert.equal((await view()).tasks[0].ege38?.published?.overview, "Edited by the teacher.");
    assert.equal((await publication())?.report?.overview, "Edited by the teacher.");
    const oldState = (await loadWritingHomework(db, a.lesson.id, teacher))!;
    const oldDraft = oldState.work.ege38ByTask?.[taskId]?.draft;
    assert.ok(oldDraft);
    delete oldDraft.method;
    await db.lessonInstance.update({ where: { id: a.lesson.id }, data: {
      live: JSON.parse(JSON.stringify({ ...(oldState.lesson.live as object), [writingLiveKey]: oldState.work })),
    } });
    assert.equal((await startHomeworkEge38(a.lesson.id, teacher, { ...assessment, ...await credentials() })).status, 200);
    const newDraft = (await view(a, true)).tasks[0].ege38?.draft;
    assert.equal(newDraft?.method, ege38AssessmentMethod);
    assert.notEqual(newDraft?.id, draft.id);
    assert.equal((await view()).tasks[0].ege38?.published?.overview, "Edited by the teacher.");
    assert.equal((await view()).tasks[0].ege38?.draft, undefined);
    const legacy = { lessonInstanceId_taskId_studentId: { lessonInstanceId: a.lesson.id, taskId, studentId: a.student.id } };
    await db.answer.update({ where: legacy, data: { payload: { text: answer, rounds: [{ at: "2030-01-01T10:00:00Z", by: "student", p: { text: answer } }] } } });
    assert.equal((await view()).tasks[0].ege38, undefined);
    assert.equal(await publication(), undefined);
    await db.answer.update({ where: legacy, data: { payload: { text: answer } } });
    const review = { type: "return" as const, feedback: { [taskId]: feedback }, allowMissing: true, ...await credentials() };
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, review)).status, 200);
    assert.equal((await view()).tasks[0].ege38?.published?.total, 13);
    const revise = { type: "revision" as const, taskId, submit: true, values: { text: answer }, ...await credentials() };
    assert.equal((await changeWritingHomework(a.lesson.id, a.pupil, revise)).status, 200);
    const after = (await view()).tasks[0];
    assert.equal(after.ege38, undefined);
    assert.equal(await publication(), undefined);
    assert.equal(after.attempts[0].ege38?.total, 13);
    const persisted = await db.lessonInstance.findUniqueOrThrow({ where: { id: a.lesson.id }, select: { live: true } });
    const approvals = Object.values(readWritingWork(persisted.live).ege38Approvals ?? {});
    const audit = approvals.find((entry) => entry.draft);
    assert.ok(audit);
    assert.ok(approvals.some(({ final }) => final.manual && final.total === 10));
    assert.equal(audit.draft?.total, 14);
    assert.equal(audit.final.total, 13);
    assert.equal(audit.author, teacher.id);
    assert.doesNotMatch(JSON.stringify(await view()), /Opening hours|ege38Approvals/u);
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, { ...approval, ...await credentials() })).status, 409);
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, { ...language, ...await credentials() })).status, 409);
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, { ...language, ...await languageCredentials() })).status, 200);
    assert.notEqual((await view(a, true)).tasks[0].ege38?.attemptKey, attemptKey);
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, { ...manual, ...await credentials() })).status, 409);
    const savedFetch = globalThis.fetch;
    try {
      process.env.AI_PROVIDER = "yandex";
      let received = 0;
      const failures = [
        { status: 504, reason: "timeout" }, { status: 503, reason: "provider" },
        { status: 503, reason: "truncated" }, { status: 503, reason: "format" },
        { status: 503, reason: "evidence", criterion: "k4" },
      ];
      globalThis.fetch = async (target, options) => {
        received++;
        assert.equal(String(target), "https://llm.api.cloud.yandex.net/v1/chat/completions");
        assert.equal(new Headers(options?.headers).get("x-data-logging-enabled"), "false");
        const requested = JSON.parse(String(options?.body));
        assert.equal(requested.max_tokens, 3000);
        assert.deepEqual(requested.response_format, { type: "json_object" });
        const payload = JSON.parse(requested.messages[1].content);
        assert.equal(payload.approved[0].quote, "However the");
        assert.equal(payload.data.length, 5);
        assert.equal(payload.answer.replace(/⟦A1S\d+⟧ /gu, ""), answer);
        assert.doesNotMatch(requested.messages[1].content, /PRIVATE_TEACHER_CANARY|@example\.test/u);
        const reason = failures[received - 1]?.reason;
        if (reason === "timeout") throw new DOMException("Synthetic timeout", "TimeoutError");
        if (reason === "provider") return Response.json({ details: "SYNTHETIC_PROVIDER_CANARY" }, { status: 429 });
        const draft = rubricDraft("A1S1");
        const response = reason === "evidence" ? { ...draft, additionalErrors: [
          { kind: "grammar", source: "A9S9", quote: "I has facts", occurrence: 1, correction: "I have facts", note: "Synthetic." },
        ] } : draft;
        const content = reason === "format" ? "[unreadable]" : "Here is the report.\n\x60\x60\x60json\n" +
          JSON.stringify(response) + "\n\x60\x60\x60";
        return Response.json({ choices: [{ finish_reason: reason === "truncated" ? "length" : "stop", message: { content } }],
          usage: { prompt_tokens: 1200, completion_tokens: 250 } });
      };
      for (const [index, failure] of failures.entries()) {
        assert.deepEqual(await startHomeworkEge38(a.lesson.id, teacher, { ...assessment, ...await credentials() }), failure);
        assert.equal(received, index + 1);
        assert.equal((await view(a, true)).tasks[0].ege38?.draft, undefined);
        assert.equal((await view()).tasks[0].attempts[0].ege38?.total, 13);
      }
      process.env.AI_MONTHLY_LIMIT_PER_TEACHER = "1";
      try {
        assert.deepEqual(await startHomeworkEge38(a.lesson.id, teacher, { ...assessment, ...await credentials() }), { status: 429, reason: "limit" });
        assert.equal(received, failures.length);
      } finally { delete process.env.AI_MONTHLY_LIMIT_PER_TEACHER; }
      await db.teacherProfile.update({ where: { userId: teacher.id }, data: { tariff: "START" } });
      try {
        assert.deepEqual(await startHomeworkEge38(a.lesson.id, teacher, { ...assessment, ...await credentials() }), { status: 403, reason: "tariff" });
        assert.equal(received, failures.length);
      } finally { await db.teacherProfile.update({ where: { userId: teacher.id }, data: { tariff: "PRO" } }); }
      assert.equal((await startHomeworkEge38(a.lesson.id, teacher, { ...assessment, ...await credentials() })).status, 200);
      assert.equal(received, failures.length + 1);
      const localDraft = (await view(a, true)).tasks[0].ege38?.draft;
      assert.ok(localDraft);
      assert.equal((await changeWritingHomework(a.lesson.id, teacher, { ...approval, ...await credentials(),
        assessmentId: localDraft.id, marks: { ...localDraft.marks, k1: 0 } })).status, 200);
      const zero = (await view()).tasks[0].ege38?.published;
      assert.equal(zero?.total, 0);
      assert.match(zero?.comments.k2 ?? "", /не оценивалась/u);
    } finally {
      globalThis.fetch = savedFetch;
      process.env.AI_PROVIDER = "mock";
      await db.aiCall.deleteMany({ where: { teacherId: teacher.id } });
    }

    const image = await db.task.create({ data: { templateId: template.id, type: "image", title: "Picture writing", order: 1, section: "homework", content: "Describe the picture.",
      options: { answer: true, images: [{ src: "/api/files/one.png", caption: "First picture" }, { src: "/api/files/two.png", caption: "Second picture" }] } } });
    await db.homework.update({ where: { lessonInstanceId: a.lesson.id }, data: { taskIds: [task.id, image.id] } });
    const first = answer;
    const second = answer.replace("library", "museum");
    await db.answer.create({ data: { lessonInstanceId: a.lesson.id, studentId: a.student.id, taskId: image.id, payload: { val: { "0": first, "1": second } }, status: "NEEDS_REVIEW" } });
    const imageView = async (staff = false) => writingView((await loadWritingHomework(db, a.lesson.id, staff ? teacher : a.pupil))!, staff).tasks.find((item) => item.id === image.id)!;
    const imageCredentials = async () => {
      const { version, answerKey, batchId } = writingView((await loadWritingHomework(db, a.lesson.id, teacher))!, true);
      return { version, answerKey, batchId };
    };
    const firstKey = (await imageView(true)).ege38Slots?.["0"]?.attemptKey;
    const secondKey = (await imageView(true)).ege38Slots?.["1"]?.attemptKey;
    assert.ok(firstKey && secondKey && firstKey !== secondKey);
    const firstFeedback = { correct: false, fields: { "0": { text: first, spans: [] }, "1": { text: second, spans: [] } } };
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, { type: "publishLanguage", taskId: image.id, slot: "0", attemptKey: firstKey, feedback: firstFeedback, ...await imageCredentials() })).status, 200);
    assert.equal((await imageView()).published?.fields["0"]?.text, first);
    assert.equal((await imageView()).published?.fields["1"], undefined);
    assert.equal((await imageView(true)).ege38Slots?.["0"]?.languageReady, true);
    assert.equal((await imageView(true)).ege38Slots?.["1"]?.languageReady, false);
    const firstManual = { type: "publishManualEge38" as const, taskId: image.id, slot: "0", attemptKey: firstKey, marks: { k1: 2, k2: 2, k3: 2, k4: 2, k5: 2 }, comments: emptyComments, ...await imageCredentials() };
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, firstManual)).status, 200);
    assert.equal((await imageView()).ege38Slots?.["0"]?.published?.total, 10);
    assert.equal((await imageView()).ege38Slots?.["1"]?.published, undefined);
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, { type: "publishLanguage", taskId: image.id, slot: "1", attemptKey: secondKey, feedback: firstFeedback, ...await imageCredentials() })).status, 200);
    const secondManual = { ...firstManual, slot: "1", attemptKey: secondKey, marks: { k1: 1, k2: 1, k3: 1, k4: 1, k5: 1 }, ...await imageCredentials() };
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, secondManual)).status, 200);
    assert.equal((await imageView()).ege38Slots?.["1"]?.published?.total, 5);
    assert.equal((await publication())?.report?.total, 0);
    const imagePublication = currentWritingPublication((await loadWritingHomework(db, a.lesson.id, teacher))!.work, image, (await loadWritingHomework(db, a.lesson.id, teacher))!.answerById.get(image.id) as never);
    assert.equal(imagePublication?.reports?.["0"]?.total, 10);
    assert.equal(imagePublication?.reports?.["1"]?.total, 5);
    await db.answer.update({ where: { lessonInstanceId_taskId_studentId: { lessonInstanceId: a.lesson.id, taskId: image.id, studentId: a.student.id } },
      data: { payload: { val: { "0": first + " Extra.", "1": second } } } });
    assert.equal((await imageView()).ege38Slots?.["0"]?.published, undefined);
    assert.equal((await imageView()).ege38Slots?.["1"]?.published?.total, 5);

  } finally { await db.user.deleteMany({ where: { id: { in: actorIds } } }); }
}

core();
database().then(() => console.log("EGE Writing 38: rule bounds, evidence, approved language, group isolation, publication and identical resubmission passed."))
  .catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => db.$disconnect());
