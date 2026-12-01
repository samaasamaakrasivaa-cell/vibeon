import type { ResponseEdit } from "./ai-feedback";

// Говорение читается по расшифровке. Запятые и орфографию ставит система, их не оцениваем.
// Многоточие — пауза в речи: если мысль после неё продолжается, это не ошибка пунктуации.

type SpeakingInput = { lang?: string; level: string; points: string[]; answers: string[] };
type Row = { mark: number; strengths: { source: string; quote: string; comment: string }[]; growth?: { source: string; quote: string; comment: string }[] };
type Draft = { coverage: { status: "full" | "partial" | "missing" | "unavailable"; reason: string; quote?: string }[]; criteria: Record<string, Row | undefined> };

const say = (input: SpeakingInput, ru: string, eng: string) => input.lang === "en" ? eng : ru;
const strong = (text: string) => `**${text.replace(/\*/g, "")}**`;
const em = (text: string) => `*${text.replace(/\*/g, "")}*`;
const spoken = (edits: ResponseEdit[]) => edits.filter((edit) =>
  edit.category !== "punctuation" && edit.category !== "spelling" && edit.category !== "transcription" && edit.category !== "pronunciation");

function questionOf(source: string) {
  return Number(source.match(/^A(\d+)S/)?.[1] ?? 0);
}

function spokenRewrites(question: string) {
  const text = question.toLowerCase();
  if (/\bwhy\b|reason/.test(text)) return [
    "I travelled by train because the ticket was cheap, and the journey took two hours.",
    "I chose the train because it was cheaper than the bus.",
  ];
  if (/again|would you/.test(text)) return [
    "Yes, I would go again, because the trip was easy.",
    "I would go back next summer and stay a little longer.",
  ];
  if (/where|what/.test(text)) return [
    "I went to the city last summer and stayed with my family.",
    "I travelled to the coast and spent three days there.",
  ];
  return [
    "I would say what happened, then add one reason.",
    "I can give one concrete detail and explain why it mattered.",
  ];
}

export function speakingCriterionText(input: SpeakingInput, draft: Draft, id: string, edits: ResponseEdit[]) {
  const row = draft.criteria[id];
  if (!row || id === "pronunciation") return "";
  const answers = input.answers;
  const counts = { full: 0, partial: 0, missing: 0, unavailable: 0 };
  draft.coverage.forEach((item) => { counts[item.status]++; });
  const caveat = say(input,
    "Запятые и точки расшифровки не учитываются: их поставила система. Многоточие — пауза в речи.",
    "Transcript punctuation is not assessed: the system added the commas and full stops. An ellipsis is a pause in speech.");
  const checks = id === "discourse"
    ? say(input, `В этом аспекте проверяются развёрнутость ответа и разные связки. По вопросам: раскрыто ${counts.full}, частично ${counts.partial}, не по теме ${counts.missing}, без расшифровки ${counts.unavailable}. ${caveat}`,
      `This aspect checks whether the answer is developed and uses more than one kind of link. Questions: ${counts.full} covered, ${counts.partial} partly covered, ${counts.missing} off topic, ${counts.unavailable} without a transcript. ${caveat}`)
    : id === "grammar"
      ? say(input, `В этом аспекте проверяются грамматические формы, которые ты действительно сказал. ${caveat}`,
        `This aspect checks the grammatical forms you actually said. ${caveat}`)
      : say(input, `В этом аспекте проверяется, хватает ли разных слов по теме. ${caveat}`,
        `This aspect checks whether you have a range of words for the topic. ${caveat}`);
  const spokenEdits = spoken(edits).filter((edit) => edit.criterion === id || (id === "grammar" && edit.category === "grammar") || (id === "vocabulary" && (edit.category === "vocabulary" || edit.category === "register")));
  const effect = row.mark >= 5
    ? say(input, "Для максимального балла этого достаточно.", "That is enough for the top mark.")
    : id === "discourse"
      ? say(input, "В твоих ответах есть часть нужных мыслей, однако для максимального балла не хватило более полного ответа на каждый вопрос.", "Some of the ideas are there, but the top mark also needs a fuller answer to each question.")
      : id === "grammar"
        ? say(input, "Часть форм тебе удалась, однако для максимального балла не хватило устойчивого контроля грамматики в речи.", "Some forms worked, but the top mark also needs steadier grammar while you speak.")
        : say(input, "Часть слов по теме есть, однако для максимального балла не хватило более точной и разнообразной лексики.", "Some topic words are there, but the top mark also needs more precise and varied vocabulary.");
  const plus: { title: string; quotes: string[] }[] = [];
  for (const item of row.strengths) {
    const number = questionOf(item.source);
    const label = number ? say(input, `Вопрос ${number}. `, `Question ${number}. `) : "";
    if (item.quote && item.comment) plus.push({ title: `${label}${item.comment}`, quotes: [item.quote] });
  }
  const continued = answers.some((answer) => /(?:…|\.{3})\s+\S/.test(answer));
  if (id === "discourse" && continued) plus.push({ title: say(input, "После паузы мысль продолжилась. Многоточие здесь не ошибка пунктуации.", "The idea continues after the pause. The ellipsis is not a punctuation mistake."), quotes: [] });
  const plusBlock = plus.length ? [say(input, "Тебе удалось", "You managed"), ...plus.flatMap((item, index) => [
    `${index + 1}. ${item.title}`,
    ...(item.quotes.length ? [say(input, "Например:", "For example:"), ...item.quotes.map((quote) => `«${quote}»`)] : []),
  ])].join("\n") : "";
  const problems: string[] = [];
  if (id === "discourse") {
    input.points.forEach((point, index) => {
      const coverage = draft.coverage[index];
      if (!coverage || coverage.status === "full") return;
      const status = coverage.status === "unavailable"
        ? say(input, "нет расшифровки, по тексту оценить нельзя", "no transcript, so the words cannot be assessed")
        : coverage.status === "missing" ? say(input, "не по теме", "off topic") : say(input, "частично", "partly covered");
      const broken = /(?:…|\.{3})\s*$/.test((answers[index] ?? "").trim());
      problems.push([
        `${index + 1}. ${say(input, "Вопрос", "Question")} ${index + 1}. ${point} — ${status}.`,
        coverage.reason,
        coverage.quote ? `«${coverage.quote}»` : "",
        broken ? say(input, "Ответ обрывается на паузе. Договаривай мысль.", "The answer stops on a pause. Finish the idea.") : "",
        say(input, "Так можно сказать:", "One way to say it:"),
        ...spokenRewrites(point).map((example) => em(example)),
      ].filter(Boolean).join("\n"));
    });
  } else if (spokenEdits.length) {
    problems.push([
      say(input, id === "grammar" ? "Грамматические формы." : "Слово можно выбрать точнее.", id === "grammar" ? "Grammatical forms." : "A more precise word is possible."),
      ...spokenEdits.map((edit) => `${say(input, "Вопрос", "Question")} ${edit.part + 1}. ${strong(edit.original)} → ${strong(edit.corrected)}. ${edit.explanation}`),
      say(input, "Так можно сказать:", "One way to say it:"),
      em(id === "grammar" ? "It took two hours." : "I would use a more precise word for this topic."),
    ].join("\n"));
  }
  for (const item of row.growth ?? []) {
    if (!item.quote || problems.some((problem) => problem.includes(item.quote))) continue;
    problems.push([item.comment, `«${item.quote}»`].filter(Boolean).join("\n"));
  }
  const however = problems.length ? [say(input, "Однако", "However"), ...problems].join("\n") : "";
  const practiceBody = row.mark >= 5
    ? say(input, "Продолжай удерживать эти приёмы в устной речи.", "Keep using these patterns when you speak.")
    : id === "discourse"
      ? say(input, "Отвечай на каждый вопрос и после паузы договаривай мысль. Добавляй разные связки, не только and.", "Answer each question and finish the idea after a pause. Add different linkers, not only and.")
      : id === "grammar"
        ? say(input, "Повтори форму, которая сорвалась в речи. Запятые в расшифровке учить не нужно.", "Revise the form that slipped while you were speaking. Do not study the transcript's commas.")
        : say(input, "Возьми два-три более точных слова по теме вместо одного и того же.", "Learn two or three more precise words for this topic instead of repeating one.");
  const detail = [plusBlock, however].filter(Boolean).join("\n");
  return [checks, effect, say(input, "Подробный разбор", "Detailed review"), detail, [say(input, "Рекомендации", "Recommendations"), practiceBody].join("\n")].filter(Boolean).join("\n\n");
}

export function speakingSummary(input: SpeakingInput, draft: Draft, edits: ResponseEdit[]) {
  const good = (["discourse", "grammar", "vocabulary"] as const).flatMap((id) =>
    (draft.criteria[id]?.strengths ?? []).slice(0, 1).map((item) => item.comment)).filter(Boolean);
  const gaps = (["discourse", "grammar", "vocabulary"] as const).flatMap((id) => {
    const mark = draft.criteria[id]?.mark;
    if (mark === undefined || mark >= 5) return [];
    return [say(input, id === "discourse" ? "развёрнутость ответа" : id === "grammar" ? "грамматические формы в речи" : "точность слов",
      id === "discourse" ? "developing the answer" : id === "grammar" ? "grammar while speaking" : "precise words")];
  });
  const steps = spoken(edits).slice(0, 2).map((edit) => `${strong(edit.original)} → ${strong(edit.corrected)}`);
  return [
    say(input, good.length ? `Уже получается: ${good.join(" ")} Это стоит продолжать.` : "Уже получается: отдельного устойчивого приёма, который поднимает балл, пока нет.",
      good.length ? `Already working: ${good.join(" ")} Keep this.` : "Already working: there is not yet a stable pattern that raises the mark."),
    gaps.length ? say(input, `Точки роста: ${gaps.join(", ")}.`, `Growth: ${gaps.join(", ")}.`) : "",
    steps.length ? say(input, `Что сделать: ${steps.join("; ")}.`, `What to do: ${steps.join("; ")}.`) : "",
    say(input, "Запятые расшифровки в эти шаги не входят.", "Transcript commas are not part of these steps."),
  ].filter(Boolean).join("\n\n");
}
