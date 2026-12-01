import type { ResponseEdit } from "./ai-feedback";
import { describe5, RUB_V2 } from "./rubric";

// Говорение читается по расшифровке. Запятые и орфографию ставит система, их не оцениваем.
// Многоточие — пауза в речи: если мысль после неё продолжается, это не ошибка пунктуации.

type SpeakingInput = { lang?: string; level: string; points: string[]; answers: string[] };
type Row = { mark: number; strengths: { source: string; quote: string; comment: string }[] };
type Draft = { coverage: { status: "full" | "partial" | "missing" | "unavailable"; reason: string; quote?: string }[]; criteria: Record<string, Row | undefined> };

const say = (input: SpeakingInput, ru: string, eng: string) => input.lang === "en" ? eng : ru;
const strong = (text: string) => `**${text.replace(/\*/g, "")}**`;
const em = (text: string) => `*${text.replace(/\*/g, "")}*`;
const spoken = (edits: ResponseEdit[]) => edits.filter((edit) =>
  edit.category !== "punctuation" && edit.category !== "spelling" && edit.category !== "transcription" && edit.category !== "pronunciation");

function band(input: SpeakingInput, id: string, mark: number) {
  const rubric = RUB_V2.speaking.find((item) => item.id === id);
  return rubric ? describe5(rubric, input.level, mark) : "";
}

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
  const caveat = say(input,
    "Пунктуация расшифровки не учитывается: запятые и точки поставила система. Многоточие — это пауза в речи.",
    "Transcript punctuation is not assessed: the system added the commas and full stops. An ellipsis is a pause in speech.");
  const counts = { full: 0, partial: 0, missing: 0, unavailable: 0 };
  draft.coverage.forEach((item) => { counts[item.status]++; });
  const thesis = id === "discourse"
    ? say(input, `Для связности проверяется, развёрнут ли ответ и есть ли разные связки. По вопросам: раскрыто ${counts.full}, частично ${counts.partial}, не по теме ${counts.missing}, без расшифровки ${counts.unavailable}.`,
      `Discourse checks whether the answer is developed and uses more than one kind of link. Questions: ${counts.full} covered, ${counts.partial} partly covered, ${counts.missing} off topic, ${counts.unavailable} without a transcript.`)
    : id === "grammar"
      ? say(input, "Для грамматики проверяются формы, которые ученик действительно сказал, а не запятые в расшифровке.",
        "Grammar checks the forms the learner actually said, not the commas in the transcript.")
      : say(input, "Для лексики проверяется, хватает ли разных слов по теме, а не написание расшифровки.",
        "Vocabulary checks whether the words fit the topic, not how the transcript is spelled.");
  const opening = [say(input, `Балл ${row.mark} из 5. ${band(input, id, row.mark)}`, `Mark ${row.mark} out of 5.`), thesis, caveat].filter(Boolean).join(" ");
  const plus: string[] = [];
  for (const item of row.strengths) {
    const number = questionOf(item.source);
    const label = number ? say(input, `Вопрос ${number}. `, `Question ${number}. `) : "";
    if (item.quote && item.comment) plus.push(`${label}${item.comment} ${say(input, "Например:", "For example:")} «${item.quote}».`);
    if (plus.length >= 4) break;
  }
  const joined = answers.filter(Boolean).join(" ");
  const continued = answers.some((answer) => /(?:…|\.{3})\s+\S/.test(answer));
  if (id === "discourse" && continued) plus.push(say(input, "После паузы мысль продолжилась. Многоточие здесь не пунктуационная ошибка.", "The idea continues after the pause. The ellipsis is not a punctuation mistake."));
  const plusBlock = plus.length ? [say(input, "Тебе удалось", "You managed"), ...plus.map((item, index) => `${index + 1}. ${item}`)].join("\n") : "";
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
        `${say(input, "Вопрос", "Question")} ${index + 1}. ${point} — ${status}.`,
        coverage.reason,
        coverage.quote ? `«${coverage.quote}»` : "",
        broken ? say(input, "Ответ обрывается на паузе. Мысль стоит договорить.", "The answer stops on a pause. The idea should be finished.") : "",
        say(input, "Так можно сказать:", "One way to say it:"),
        ...spokenRewrites(point).map((example) => em(example)),
      ].filter(Boolean).join("\n"));
    });
  } else {
    const relevant = spoken(edits).filter((edit) => edit.criterion === id || (id === "grammar" && edit.category === "grammar") || (id === "vocabulary" && edit.category === "vocabulary"));
    if (relevant.length) problems.push([
      say(input, id === "grammar" ? "Грамматическая форма." : "Слово можно выбрать точнее.", id === "grammar" ? "A grammatical form." : "A more precise word is possible."),
      ...relevant.slice(0, 3).map((edit) => {
        const number = edit.part + 1;
        return `${say(input, "Вопрос", "Question")} ${number}. ${strong(edit.original)} → ${strong(edit.corrected)}. ${edit.explanation}`;
      }),
      say(input, "Так можно сказать:", "One way to say it:"),
      em(id === "grammar" ? "It took two hours." : "I would use a more precise word for this topic."),
    ].join("\n"));
  }
  const cutOff = id === "discourse" && answers.some((answer) => /(?:…|\.{3})\s*$/.test(answer.trim()));
  if (cutOff && !problems.some((item) => /пауз|pause/.test(item))) {
    problems.push(say(input, "Ответ обрывается на паузе. После многоточия мысль стоит договорить.", "An answer stops on a pause. The idea should continue after the ellipsis."));
  }
  const however = problems.length ? [say(input, "Однако", "However"), ...problems].join("\n\n") : "";
  const practiceBody = row.mark >= 5
    ? say(input, "Продолжайте удерживать эти приёмы в устной речи.", "Keep using these patterns when you speak.")
    : id === "discourse"
      ? say(input, "Отвечайте на каждый вопрос и после паузы договаривайте мысль. Добавляйте разные связки, не только and.", "Answer each question and finish the idea after a pause. Add different linkers, not only and.")
      : id === "grammar"
        ? say(input, "Повторите форму, которая сорвалась в речи. Запятые в расшифровке учить не нужно.", "Revise the form that slipped while speaking. Do not study the transcript's commas.")
        : say(input, "Возьмите два-три более точных слова по теме вместо одного и того же.", "Learn two or three more precise words for this topic instead of repeating one.");
  return [opening, plusBlock, however, [say(input, "Рекомендации", "Recommendations"), practiceBody].join("\n")].filter(Boolean).join("\n\n");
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
