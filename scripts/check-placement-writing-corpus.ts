import assert from "node:assert/strict";
import { answerPassages } from "../src/lib/placement/ai-feedback";
import { formatProductionFeedback, parseProductionDraft, type WritingFeedbackInput } from "../src/lib/placement/production-feedback";
import { RUB_V2 } from "../src/lib/placement/rubric";

// Выборка нарочно шире одного письма: короткая записка, письмо другу, слабый и сильный C1,
// щедрые баллы модели, пропущенный пример и правка, которая не находится в тексте.

const PARK = "To begin with, I'd like to assume that now our local park looks quite terrible and messy. We can all see trash all over our space, local businesses are not interested in our park. That's the reason I'd like to propose some changes. At first, we have to find a solution how to make our place look decent by collecting trash. We can pay government organisations for helping us with it, or ask some volunteer organisations to support our campaign. That amount of trash we have in our public space make it look awful and dirty. Secondly, we can also support local businesses and encourage them to open new stores with snacks by lowering taxes and providing all needed help. This way we can raise our budget and make our place look more lively and attractive. By the way, we should also think about public safety as people may feel uncomfortable walking without any CCTV cameras watching at possible threats to their own safety. However, putting such a complex system in our park might seem a little unaffordable, but I admit that it's a significant part of our improvement campaign.";

const STRONG = "The riverside path is poorly lit and the benches are broken. I would ask the council to repair the benches and add lighting along the main path. This matters because families currently avoid the path after dusk. These changes would give families a safe place to spend time and older residents somewhere quiet to sit. In conclusion, I recommend these changes because they would help both families and older residents.";

function paper(level: string, task: string, points: string[], answer: string): WritingFeedbackInput {
  return {
    kind: "writing", lang: "ru", level, below: "", task, points, answers: [answer],
    criteria: RUB_V2.writing.map(({ id, name_ru, en }) => ({ id, name: name_ru, en, level, below: "" })),
  };
}

function source(answer: string, quote: string) {
  const hit = answerPassages([answer]).flat().find((passage) => passage.text.includes(quote));
  if (!hit) throw new Error(`Цитата не попала в фрагмент: ${quote}`);
  return hit.id;
}

function row(answer: string, status: "full" | "partial" | "missing", reason: string, quote?: string) {
  return { status, reason, ...(quote ? { source: source(answer, quote), quote } : {}) };
}

function opening(answer: string) {
  const passage = answerPassages([answer]).flat()[0];
  return { source: passage.id, quote: passage.text.split(/\s+/).slice(0, 8).join(" ") };
}

function model(input: WritingFeedbackInput, answer: string, spec: {
  marks: Record<string, number>;
  coverage: { status: "full" | "partial" | "missing"; reason: string; quote?: string }[];
  edits?: unknown[];
  recommendations?: Record<string, { problem: string; action: string; example: string }[]>;
  summary?: string;
}) {
  const start = opening(answer);
  const criteria = Object.fromEntries(input.criteria.map(({ id }) => [id, {
    mark: spec.marks[id] ?? 5,
    teacher: "Служебная пометка для преподавателя.",
    student: "Общий вывод модели без примера.",
    strengths: [{ source: start.source, quote: start.quote, comment: "В тексте есть понятное начало." }],
    growth: [],
    recommendations: spec.recommendations?.[id] ?? [],
  }]));
  return parseProductionDraft({
    coverage: spec.coverage.map((item) => row(answer, item.status, item.reason, item.quote)),
    criteria, edits: spec.edits ?? [],
    studentSummary: spec.summary ?? "Модель считает ответ достаточным.",
  }, input);
}

function check(name: string, run: () => void) {
  run();
  console.log(`ok ${name}`);
}

function scoreOf(input: WritingFeedbackInput, answer: string, spec: Parameters<typeof model>[2]) {
  return formatProductionFeedback(input, model(input, answer, spec)).score;
}

const proposal = "Your local council has invited residents to suggest ways of improving a public space. Write a proposal describing the space as it is now, explaining what you would change and why, and outlining how the changes would benefit different groups of people. (180–220 words)";
const parkPoints = ["describe the space as it is now", "explain what you would change and why", "show how the changes would benefit different groups of people"];
const parkInput = paper("C1", proposal, parkPoints, PARK);
const parkCoverage = [
  { status: "partial" as const, reason: "Описывает парк, но описание недостаточно детализировано.", quote: "our local park looks quite terrible and messy" },
  { status: "partial" as const, reason: "Предлагает сбор мусора, но не объясняет подробно, почему это нужно.", quote: "find a solution how to make our place look decent" },
  { status: "partial" as const, reason: "Не показывает, как изменения принесут пользу различным группам.", quote: "make our place look more lively and attractive" },
];

check("слабое предложение совету не остаётся на четвёрках", () => {
  const score = scoreOf(parkInput, PARK, {
    marks: { content: 4, achievement: 4, organisation: 4, language: 4 },
    coverage: parkCoverage,
    edits: [{ part: 1, original: "That amount of trash we have in our public space make it look awful and dirty.", corrected: "The amount of trash we have in our public space makes it look awful and dirty.", criterion: "language", explanation: "Исправьте согласование подлежащего и сказуемого." }],
  });
  assert.ok(score.scores.content! <= 2, `content ${score.scores.content}`);
  assert.ok(score.scores.achievement! <= 3, `achievement ${score.scores.achievement}`);
  assert.ok(score.scores.organisation! <= 3, `organisation ${score.scores.organisation}`);
  assert.equal(score.scores.language, 4);
  assert.equal(score.reviewIncomplete, undefined);
  assert.equal(score.needsExamples, undefined);
  for (const id of ["content", "achievement", "organisation", "language"]) {
    assert.match(score.why[id], /В этом (аспекте|блоке) проверя/, id);
    assert.match(score.why[id], /Рекомендации/, id);
    assert.doesNotMatch(score.why[id], /Как приблизиться к 5\/5/, id);
  }
  assert.match(score.why.content, /Однако[\s\S]*show how the changes would benefit different groups[\s\S]*Так можно написать:[\s\S]*families a safe place/);
  assert.match(score.why.organisation, /Так можно закончить:[\s\S]*In conclusion, I recommend these changes/);
  assert.match(score.why.language, /make[\s\S]*makes|Грамматическая ошибка/);
  assert.match(score.why.language, /local|trash/);
  const categories = new Set((score.edits ?? []).map((edit) => edit.category));
  assert.ok(categories.has("grammar") && categories.has("register"));
  assert.equal((score.edits ?? []).some((edit) => edit.original === "make" && edit.category === "grammar"), true);
  assert.equal((score.edits ?? []).some((edit) => /awful and dirty/i.test(edit.original) && edit.category === "register"), true);
  assert.ok((score.edits ?? []).some((edit) => /by the way/i.test(edit.original) && edit.category === "register"));
  assert.match(score.summary, /Уже получается/);
  assert.match(score.summary, /Точки роста/);
});

check("щедрая модель, которая поставила full без групп, всё равно не даёт 4 за содержание", () => {
  const score = scoreOf(parkInput, PARK, {
    marks: { content: 5, achievement: 5, organisation: 5, language: 5 },
    coverage: parkCoverage.map((item) => ({ ...item, status: "full" as const, reason: "Пункт раскрыт полностью." })),
  });
  assert.ok(score.scores.content! <= 3, `content ${score.scores.content}`);
  assert.ok(score.scores.achievement! <= 3);
  assert.ok(score.scores.organisation! <= 3);
  assert.equal(score.needsExamples, undefined);
});

check("сильное предложение совету сохраняет пятёрки и не получает ложный регистр", () => {
  const input = paper("C1", proposal, parkPoints, STRONG);
  const score = scoreOf(input, STRONG, {
    marks: { content: 5, achievement: 5, organisation: 5, language: 5 },
    coverage: [
      { status: "full", reason: "Названо текущее состояние дорожки и скамеек.", quote: "The riverside path is poorly lit and the benches are broken." },
      { status: "full", reason: "Есть причина.", quote: "This matters because families currently avoid the path after dusk." },
      { status: "full", reason: "Названы семьи и пожилые жители.", quote: "These changes would give families a safe place to spend time and older residents somewhere quiet to sit." },
    ],
  });
  assert.deepEqual(score.scores, { content: 5, achievement: 5, organisation: 5, language: 5 });
  assert.equal(score.needsExamples, undefined);
  assert.equal((score.edits ?? []).some((edit) => edit.category === "register"), false);
  assert.doesNotMatch(score.summary, /Балл ограничен/);
  assert.match(score.why.content, /Тебе удалось[\s\S]*В тексте есть понятное начало\.[\s\S]*Например:[\s\S]*«/);
  assert.doesNotMatch(score.summary, /Балл ограничен/);
});

check("готовый английский пример модели не заменяется и не дублируется", () => {
  const answer = "I am sorry, Sam. I have a doctor's appointment, so I cannot come. Could we meet on Friday instead?";
  const input = paper("A2", "Write a short message to a friend. Apologise, give a reason and offer another time.", ["apologise", "give a reason", "offer another time"], answer);
  const kept = "Could we meet on Saturday morning instead?";
  const score = scoreOf(input, answer, {
    marks: { content: 4, achievement: 5, organisation: 5, language: 5 },
    coverage: [
      { status: "full", reason: "Есть извинение.", quote: "I am sorry, Sam." },
      { status: "full", reason: "Есть причина.", quote: "I have a doctor's appointment, so I cannot come." },
      { status: "partial", reason: "Время есть, но день можно назвать точнее.", quote: "Could we meet on Friday instead?" },
    ],
    recommendations: { content: [{ problem: "День уже есть, но можно назвать утро.", action: "Уточните время.", example: kept }] },
  });
  assert.equal(score.scores.content, 4);
  assert.equal(score.why.content.split("Так можно написать:").length - 1 >= 1, true);
  assert.match(score.why.content, /Could we meet on Saturday morning instead\?/);
});

check("письмо другу с terrible и by the way не считается официальным", () => {
  const answer = "The party was terrible. By the way, I left early because the music was too loud.";
  const input = paper("B1", "Write an email to your friend about a terrible party. Informal language is fine.", ["describe the party", "explain why you left"], answer);
  const score = scoreOf(input, answer, {
    marks: { content: 5, achievement: 5, organisation: 5, language: 5 },
    coverage: [
      { status: "full", reason: "Вечеринка описана.", quote: "The party was terrible." },
      { status: "full", reason: "Причина названа.", quote: "I left early because the music was too loud." },
    ],
  });
  assert.equal(score.scores.achievement, 5);
  assert.equal((score.edits ?? []).some((edit) => /by the way|terrible/i.test(edit.original)), false);
});

check("блог для одноклассников не требует заключения и официального тона", () => {
  const answer = "Our school trip was terrible and messy, but we still enjoyed the museum.";
  const input = paper("B2", "Write a blog for your classmates about a school trip.", ["describe the trip"], answer);
  const score = scoreOf(input, answer, {
    marks: { content: 4, achievement: 4, organisation: 5, language: 5 },
    coverage: [{ status: "full", reason: "Поездка описана.", quote: "Our school trip was terrible and messy" }],
  });
  assert.equal(score.scores.achievement, 4);
  assert.equal(score.scores.organisation, 5);
  assert.equal((score.edits ?? []).some((edit) => edit.category === "register"), false);
});

check("B1 с пропущенным пунктом не получает 5 за содержание", () => {
  const answer = "I want to tell you about my weekend. I visited my grandparents and we cooked together.";
  const input = paper("B1", "Write an article about your weekend. Say what you did, explain why you enjoyed it and invite the reader to try it.", ["say what you did", "explain why you enjoyed it", "invite the reader"], answer);
  const score = scoreOf(input, answer, {
    marks: { content: 5, achievement: 4, organisation: 4, language: 4 },
    coverage: [
      { status: "full", reason: "Действие названо.", quote: "I visited my grandparents and we cooked together." },
      { status: "missing", reason: "Нет причины, почему это понравилось." },
      { status: "missing", reason: "Читателя не приглашают." },
    ],
  });
  assert.ok(score.scores.content! <= 3);
  assert.match(score.why.content, /Так можно написать:/);
});

check("B2 с одним частичным пунктом получает не выше 4", () => {
  const answer = "The town library is quiet and useful. I would open it on Sundays because students need a place to study. Families would also gain a warm room in winter. In conclusion, the council should keep the library open on Sundays.";
  const input = paper("B2", "Write an article for the local newspaper about the library. Describe it, explain what you would change and why, and say who would benefit.", ["describe the library", "explain what you would change and why", "say who would benefit"], answer);
  const score = scoreOf(input, answer, {
    marks: { content: 5, achievement: 5, organisation: 5, language: 5 },
    coverage: [
      { status: "full", reason: "Библиотека описана.", quote: "The town library is quiet and useful." },
      { status: "full", reason: "Есть причина.", quote: "I would open it on Sundays because students need a place to study." },
      { status: "partial", reason: "Польза названа коротко, но группы есть.", quote: "Families would also gain a warm room in winter." },
    ],
  });
  assert.equal(score.scores.content, 4);
  assert.equal(score.scores.organisation, 5);
  assert.match(score.why.content, /Так можно написать:/);
});

check("B2 без единого полного пункта не остаётся на 4", () => {
  const answer = "The town looks nice. People like it. Shops are good. I think the council can do more for everyone in the future if they want.";
  const input = paper("B2", "Write a proposal for the council. Describe the town, explain a change and why, and name the groups who benefit.", parkPoints, answer);
  const score = scoreOf(input, answer, {
    marks: { content: 4, achievement: 4, organisation: 4, language: 4 },
    coverage: [
      { status: "partial", reason: "Описание слишком общее.", quote: "The town looks nice." },
      { status: "partial", reason: "Нет конкретной причины.", quote: "the council can do more" },
      { status: "partial", reason: "Группы не названы.", quote: "more for everyone" },
    ],
  });
  assert.ok(score.scores.content! <= 3, `content ${score.scores.content}`);
});

check("короткое официальное письмо без in conclusion не наказывается за заключение", () => {
  const answer = "Dear council, the park benches are broken. Please repair them because children use them.";
  const input = paper("B2", "Write a short formal letter to the council about the park.", ["describe the problem", "explain why it matters"], answer);
  const score = scoreOf(input, answer, {
    marks: { content: 5, achievement: 5, organisation: 5, language: 5 },
    coverage: [
      { status: "full", reason: "Проблема названа.", quote: "the park benches are broken." },
      { status: "full", reason: "Есть причина.", quote: "Please repair them because children use them." },
    ],
  });
  assert.equal(score.scores.organisation, 5);
  assert.equal(answer.trim().split(/\s+/).length < 80, true);
});

check("длинный текст без заключения не получает 4 за организацию", () => {
  const sentence = "The council should also look at the path near the river and keep the lights working for people who walk there.";
  const answer = Array.from({ length: 8 }, () => sentence).join(" ");
  const input = paper("C1", "Write a proposal to the council about the riverside path. Describe it, explain a change and why, and name who benefits.", ["describe the path"], answer);
  const score = scoreOf(input, answer, {
    marks: { content: 4, achievement: 5, organisation: 5, language: 5 },
    coverage: [{ status: "partial", reason: "Путь упомянут, но описание повторяется.", quote: "the path near the river" }],
  });
  assert.ok(wordCount(answer) >= 80);
  assert.ok(score.scores.organisation! <= 3);
  assert.match(score.why.organisation, /In conclusion, I recommend these changes/);
});

check("отчёт с gonna получает пометку регистра и потолок за задачу", () => {
  const answer = "This report outlines the library. Attendance is gonna rise if the council opens the rooms earlier because students need them. Families and older residents would benefit from a quiet room. In conclusion, I recommend an earlier opening.";
  const input = paper("C2", "Write a report for the council about the library.", ["describe the situation", "explain why a change is needed", "show which groups benefit"], answer);
  const score = scoreOf(input, answer, {
    marks: { content: 5, achievement: 5, organisation: 5, language: 5 },
    coverage: [
      { status: "full", reason: "Ситуация названа.", quote: "This report outlines the library." },
      { status: "full", reason: "Есть причина.", quote: "because students need them." },
      { status: "full", reason: "Группы названы.", quote: "Families and older residents would benefit from a quiet room." },
    ],
  });
  assert.ok(score.scores.achievement! <= 3);
  assert.ok((score.edits ?? []).some((edit) => edit.original.toLowerCase() === "gonna" && edit.category === "register"));
  assert.equal(score.scores.organisation, 5);
});

check("пропущенное согласование amount/make ставится, даже если модель его не прислала", () => {
  const answer = "The amount of noise make it hard to study in the library.";
  const input = paper("B1", "Write a message to a friend about the library.", ["describe the problem"], answer);
  const score = scoreOf(input, answer, {
    marks: { content: 4, achievement: 4, organisation: 4, language: 4 },
    coverage: [{ status: "full", reason: "Проблема названа.", quote: "The amount of noise make it hard" }],
    edits: [],
  });
  assert.ok((score.edits ?? []).some((edit) => edit.original === "make" && edit.corrected === "makes" && edit.category === "grammar"));
});

check("He have исправляется и не помечается как регистр", () => {
  const answer = "He have a new job at the hospital and he likes it.";
  const input = paper("A2", "Write a message to a friend about a person you know.", ["describe the person"], answer);
  const score = scoreOf(input, answer, {
    marks: { content: 4, achievement: 4, organisation: 4, language: 3 },
    coverage: [{ status: "full", reason: "Человек описан.", quote: "He have a new job at the hospital" }],
  });
  const edit = (score.edits ?? []).find((item) => item.original === "He have");
  assert.equal(edit?.corrected, "He has");
  assert.equal(edit?.category, "grammar");
});

const REVIEW = "Last month, my mom and I were on Koh Samui Island. Koh Samui is a small island in the south of Thailand, usually, the high season there lasts from May to October. However, even though we were there at the beginning of the low season, which means a rainy season, the weather was amazing and very suitable for non-hot persone like me. We have stayed at a hotel which located on the first line near the sea. The hotel had 10 private houses with 3 common swimming pools, one of them had a sea view and was pretty popular among guests. My mom was so excited and inspired during our vacation that I decided to bring her to Koh Samui again. Also, I want to mark such an incredible level of hospitality and quality of food.";
const reviewPoints = ["describe the place", "say what was good and not so good", "say who you would recommend it to"];

check("отзыв об острове не склеивается с прошлым текстом про парк", () => {
  const input = paper("B2", "A travel website is asking readers to review a place they have recently visited, such as a café, a hotel, a market or a museum. Write a review.", reviewPoints, REVIEW);
  const score = scoreOf(input, REVIEW, {
    marks: { content: 2, achievement: 4, organisation: 4, language: 4 },
    coverage: [
      { status: "partial", reason: "Место названо, но мало деталей об отеле.", quote: "We have stayed at a hotel which located on the first line near the sea." },
      { status: "partial", reason: "Есть плюсы, нет того, что было не так.", quote: "Also, I want to mark such an incredible level of hospitality and quality of food." },
      { status: "missing", reason: "Нет рекомендации, кому ехать." },
    ],
    recommendations: {
      content: [
        { problem: "нет минуса", action: "добавь минус", example: "However, the service could be faster and the rooms need better cleaning." },
        { problem: "нет кому", action: "назови кому", example: "I would recommend this hotel to families and couples looking for a relaxing vacation." },
        { problem: "чужой парк", action: "не переносить", example: "At the moment the place is littered and the benches are broken." },
        { problem: "чужой совет", action: "не переносить", example: "I would be grateful if the council considered this proposal." },
      ],
    },
    edits: [{ part: 1, original: "which located", corrected: "which is located", occurrence: 1, criterion: "language", category: "grammar", explanation: "Нужна форма is." }],
  });
  const blob = `${score.why.content}\n${score.why.organisation}\n${score.why.achievement}\n${score.why.language}`;
  assert.doesNotMatch(blob, /litter|council|benches|older residents|a more precise word/i);
  assert.equal(score.why.content.split("the rooms need better cleaning").length - 1, 1);
  assert.equal(score.why.content.split("I would recommend this hotel").length - 1, 1);
  assert.match(score.why.content, /describe the place[\s\S]*Koh Samui/);
  assert.match(score.why.organisation, /I would recommend/);
  assert.doesNotMatch(score.why.achievement, /официальный тон/);
  const originals = (score.edits ?? []).map((edit) => edit.original.toLowerCase());
  for (const bit of ["non-hot persone", "which located", "we have stayed", "on the first line", "i want to mark", "bring her to", ", usually,", "means a rainy season"]) {
    assert.ok(originals.some((original) => original.includes(bit)), bit);
  }
  assert.match(score.why.language, /Грамматика[\s\S]*Точность[\s\S]*We have stayed[\s\S]*Диапазон/);
  assert.match(score.why.language, /Лексика[\s\S]*Точность[\s\S]*non-hot persone[\s\S]*Диапазон[\s\S]*amazing → very pleasant/);
  assert.doesNotMatch(score.why.language, /Однозначных грамматических ошибок в этом ответе нет/);
});

check("письмо другу не получает litter, даже если модель прислала чужой пример", () => {
  const answer = "The party was terrible. By the way, I left early because the music was too loud. I would tell you more about it next time.";
  const input = paper("B1", "Write an email to your friend about a party.", ["describe the party", "explain why you left"], answer);
  const score = scoreOf(input, answer, {
    marks: { content: 4, achievement: 4, organisation: 4, language: 4 },
    coverage: [
      { status: "partial", reason: "Вечеринка названа слишком обще.", quote: "The party was terrible." },
      { status: "full", reason: "Причина есть.", quote: "I left early because the music was too loud." },
    ],
    recommendations: {
      content: [{ problem: "чужой парк", action: "не надо", example: "At the moment the park is littered and the benches are broken." }],
    },
  });
  assert.doesNotMatch(`${score.why.content}\n${score.why.language}`, /litter|council|benches/i);
  assert.equal((score.edits ?? []).some((edit) => /by the way|terrible/i.test(edit.original)), false);
});

check("правка не из текста не отменяет весь разбор", () => {
  const answer = "Sorry, Sam. I has a doctor's appointment.";
  const input = paper("A1", "Write a message to Sam. Apologise and give a reason.", ["apologise", "give a reason"], answer);
  const score = scoreOf(input, answer, {
    marks: { content: 4, achievement: 4, organisation: 4, language: 3 },
    coverage: [
      { status: "full", reason: "Есть извинение.", quote: "Sorry, Sam." },
      { status: "missing", reason: "Причина не названа." },
    ],
    edits: [
      { part: 1, original: "this fragment is not in the answer", corrected: "nothing", criterion: "language", explanation: "Чужая цитата." },
      { part: 1, original: "I has", corrected: "I have", criterion: "language", explanation: "После I нужна форма have." },
    ],
  });
  assert.equal(score.reviewIncomplete, undefined);
  assert.ok((score.unplaced ?? 0) >= 1);
  assert.ok((score.edits ?? []).some((edit) => edit.original === "I has" && edit.corrected === "I have"));
  assert.match(score.why.content, /В этом аспекте проверяется/);
  assert.match(score.why.content, /Рекомендации|Так можно написать/);
});

check("все пункты C1 пропущены — содержание не выше 2", () => {
  const answer = "Hello. I like parks and I want them to be better for me.";
  const input = paper("C1", proposal, parkPoints, answer);
  const score = scoreOf(input, answer, {
    marks: { content: 4, achievement: 3, organisation: 3, language: 3 },
    coverage: parkPoints.map(() => ({ status: "missing" as const, reason: "В ответе этого нет." })),
  });
  assert.ok(score.scores.content! <= 2);
  assert.match(score.why.content, /Так можно написать/);
});

check("пояснение стоит перед цитатой и в сильной работе", () => {
  const answer = "I am sorry, Sam. I have a doctor's appointment.";
  const input = paper("A2", "Write a message to a friend. Apologise and give a reason.", ["apologise", "give a reason"], answer);
  const score = scoreOf(input, answer, {
    marks: { content: 5, achievement: 5, organisation: 5, language: 5 },
    coverage: [
      { status: "full", reason: "Есть извинение.", quote: "I am sorry, Sam." },
      { status: "full", reason: "Есть причина через because нет, но факт назван.", quote: "I have a doctor's appointment." },
    ],
  });
  const why = score.why.content;
  assert.ok(why.indexOf("Тебе удалось") < why.indexOf("«"));
  assert.match(why, /Пункт «apologise» раскрыт\.[\s\S]*«I am sorry, Sam\.»/);
});

function wordCount(text: string) {
  return text.trim().split(/\s+/).length;
}

console.log("Placement writing corpus passed.");
