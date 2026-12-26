import type { ResponseEdit } from "./ai-feedback";

// Говорение читается по расшифровке. Запятые и орфографию ставит система, их не оцениваем.
// Многоточие — пауза в речи: если мысль после неё продолжается, это не ошибка пунктуации.

type SpeakingInput = { lang?: string; level: string; points: string[]; answers: string[] };
type Row = { needsExample?: boolean; mark: number; strengths: { source: string; quote: string; comment: string }[]; growth?: { source: string; quote: string; comment: string }[] };
type Draft = { coverage: { status: "full" | "partial" | "missing" | "unavailable"; reason: string; quote?: string }[]; criteria: Record<string, Row | undefined> };

const say = (input: SpeakingInput, ru: string, eng: string) => input.lang === "en" ? eng : ru;
const strong = (text: string) => `**${text.replace(/\*/g, "")}**`;
const em = (text: string) => `*${text.replace(/\*/g, "")}*`;
const noGuess = (text: string) => !/\[(?:unclear|email|имя|телефон)\]/iu.test(text);
const spoken = (edits: ResponseEdit[]) => edits.filter((edit) =>
  edit.decision !== "dismissed" && (!edit.kind || edit.kind === "error") &&
  edit.category !== "punctuation" && edit.category !== "spelling" && edit.category !== "transcription" && edit.category !== "pronunciation");

function questionOf(source: string) {
  return Number(source.match(/^A(\d+)S/)?.[1] ?? 0);
}

function spokenRewrites(question: string, quote?: string) {
  const own = quote?.replace(/\s*[.…]+\s*$/, "").trim();
  if (own && /[a-z]{4,}/i.test(own)) return [
    `${own}, and I would add one reason why this matters.`,
    `I can develop this idea: ${own}, for example with one detail from my own experience.`,
  ];
  const topic = question.replace(/\s+/g, " ").trim().slice(0, 80);
  return [
    `I would answer “${topic}” with my view and one reason.`,
    "I can add a concrete example after my opinion.",
  ];
}

function clauses(answers: string[]) {
  return answers.flatMap((answer, index) => answer.split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => noGuess(sentence) && sentence.split(/\s+/).length >= 4)
    .map((sentence) => ({ index, sentence })));
}

const META = /^(vague|unclear|wrong|error|unknown|better|word|phrase|n\/a)$/i;
function usable(edit: ResponseEdit) {
  return /[a-z]{3,}/i.test(edit.corrected) && !META.test(edit.corrected.trim());
}

function sentenceWith(answers: string[], original: string) {
  return clauses(answers).find((item) => item.sentence.includes(original))?.sentence ?? "";
}

export function speakingCriterionText(input: SpeakingInput, draft: Draft, id: string, edits: ResponseEdit[]) {
  const row = draft.criteria[id];
  if (!row || id === "pronunciation") return "";
  if (row.needsExample && edits.some(e => e.decision === "dismissed") && !row.growth?.length) return "";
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
  const spokenEdits = spoken(edits).filter((edit) => usable(edit) && (edit.criterion === id || (id === "grammar" && edit.category === "grammar") || (id === "vocabulary" && (edit.category === "vocabulary" || edit.category === "register"))));
  const banned = new Set(spokenEdits.map((edit) => edit.original.toLowerCase()));
  const effect = row.mark >= 5
    ? say(input, "Для максимального балла этого достаточно.", "That is enough for the top mark.")
    : id === "discourse"
      ? say(input, counts.full
        ? `У тебя раскрыто ${counts.full} ${counts.full === 1 ? "вопрос" : "вопроса"}, однако для максимального балла не хватило более полного ответа на ${counts.partial + counts.missing || "каждый"} ${counts.partial + counts.missing === 1 ? "вопрос" : "вопроса"}.`
        : "Для максимального балла не хватило полного ответа на вопросы.",
        counts.full
          ? `You covered ${counts.full}, but the top mark also needs a fuller answer to the remaining questions.`
          : "The top mark needs a fuller answer to the questions.")
      : id === "grammar"
        ? say(input, spokenEdits.length
          ? `Часть фраз тебе удалась, однако на снижение балла повлияла форма «${spokenEdits[0].original}»: точнее «${spokenEdits[0].corrected}».`
          : "Часть фраз тебе удалась, однако для максимального балла не хватило более сложных форм, а не только простых.",
          spokenEdits.length
            ? `Some sentences hold, but «${spokenEdits[0].original}» should be «${spokenEdits[0].corrected}».`
            : "Some sentences hold, but the top mark also needs more complex forms, not only simple ones.")
        : say(input, spokenEdits.length
          ? `Часть слов по теме есть, однако на снижение балла повлияло «${spokenEdits[0].original}»: точнее «${spokenEdits[0].corrected}».`
          : "Часть слов по теме есть, однако для максимального балла не хватило более точной лексики.",
          spokenEdits.length
            ? `Some topic words work, but «${spokenEdits[0].original}» is better as «${spokenEdits[0].corrected}».`
            : "Some topic words work, but the top mark needs more precise vocabulary.");
  const plus: { title: string; quotes: string[] }[] = [];
  const seen = new Set<string>();
  const addPlus = (title: string, quotes: string[]) => {
    const clean = quotes.filter((quote) => quote && !seen.has(quote));
    if (!title || !clean.length) return;
    clean.forEach((quote) => seen.add(quote));
    plus.push({ title, quotes: clean });
  };
  if (id === "discourse") {
    input.points.forEach((point, index) => {
      const coverage = draft.coverage[index];
      const answer = (answers[index] ?? "").trim();
      if (!coverage || (coverage.status !== "full" && coverage.status !== "partial") || !answer) return;
      const quote = coverage.quote && answer.includes(coverage.quote) ? coverage.quote : answer.split(/(?<=[.!?])\s+/).find(noGuess);
      addPlus(say(input,
        coverage.status === "full" ? `Вопрос ${index + 1} раскрыт.` : `Вопрос ${index + 1}. Есть начало ответа.`,
        coverage.status === "full" ? `Question ${index + 1} is covered.` : `Question ${index + 1}. The answer has started.`), quote ? [quote] : []);
    });
  } else if (id === "grammar") {
    for (const item of clauses(answers)) {
      if ([...banned].some((word) => item.sentence.toLowerCase().includes(word))) continue;
      addPlus(say(input, `Вопрос ${item.index + 1}. Форма удержана.`, `Question ${item.index + 1}. The form holds.`), [item.sentence]);
      if (plus.length >= 3) break;
    }
  } else {
    const stop = new Set("which there their about would could should these those because while where after before really something someone through another think people other".split(" "));
    for (const item of clauses(answers)) {
      const word = (item.sentence.toLowerCase().match(/[a-z]{5,}/g) ?? []).find((token) => !stop.has(token) && ![...banned].some((bad) => item.sentence.toLowerCase().includes(bad)));
      if (!word) continue;
      addPlus(say(input, `Вопрос ${item.index + 1}. Есть слово по теме: ${word}.`, `Question ${item.index + 1}. A topic word is used: ${word}.`), [item.sentence]);
      if (plus.length >= 3) break;
    }
  }
  for (const item of row.strengths) {
    const number = questionOf(item.source);
    const label = number ? say(input, `Вопрос ${number}. `, `Question ${number}. `) : "";
    if (item.quote && item.comment) addPlus(`${label}${item.comment}`, [item.quote]);
  }
  const continued = answers.some((answer) => /(?:…|\.{3})\s+\S/.test(answer));
  if (id === "discourse" && continued) plus.push({ title: say(input, "После паузы мысль продолжилась. Многоточие здесь не ошибка пунктуации.", "The idea continues after the pause. The ellipsis is not a punctuation mistake."), quotes: [] });
  if (!plus.length) {
    const answer = answers.map((item) => item.trim()).find((item) => item && noGuess(item));
    if (answer) addPlus(say(input, "Есть фраза, от которой можно оттолкнуться.", "There is a phrase to build on."), [answer.split(/\s+/).slice(0, 18).join(" ")]);
  }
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
        `${say(input, "Вопрос", "Question")} ${index + 1}. ${point} — ${status}.`,
        coverage.reason,
        coverage.quote ? `«${coverage.quote}»` : "",
        broken ? say(input, "Ответ обрывается на паузе. Договаривай мысль.", "The answer stops on a pause. Finish the idea.") : "",
        say(input, "Так можно сказать:", "One way to say it:"),
        ...spokenRewrites(point, coverage.quote).map((example) => em(example)),
      ].filter(Boolean).join("\n"));
    });
  } else if (spokenEdits.length) {
    problems.push([
      say(input, id === "grammar" ? "Грамматическая форма не удержана." : "Слово можно выбрать точнее.", id === "grammar" ? "A grammatical form is not controlled." : "A more precise word is possible."),
      ...spokenEdits.map((edit) => {
        const sentence = sentenceWith(answers, edit.original);
        const rewritten = sentence ? sentence.replace(edit.original, edit.corrected) : edit.corrected;
        return [
          `${say(input, "Вопрос", "Question")} ${edit.part + 1}. ${strong(edit.original)} → ${strong(edit.corrected)}. ${edit.explanation}`,
          sentence ? `«${sentence}»` : "",
          say(input, "Так можно сказать:", "One way to say it:"),
          em(rewritten),
        ].filter(Boolean).join("\n");
      }),
    ].join("\n"));
  }
  for (const item of row.growth ?? []) {
    if (!item.quote || problems.some((problem) => problem.includes(item.quote))) continue;
    problems.push([item.comment, `«${item.quote}»`].filter(Boolean).join("\n"));
  }
  if (!problems.length && row.mark < 5) {
    const sample = answers.map((item) => item.trim()).find((item) => item && noGuess(item)) ?? "";
    const quote = sample ? `«${sample.split(/\s+/).slice(0, 16).join(" ")}»` : "";
    problems.push([
      say(input, id === "grammar"
        ? "Для максимального балла рядом с простой фразой нужна более сложная конструкция."
        : id === "vocabulary"
          ? "Для максимального балла к этим словам нужно ещё два-три более точных."
          : "Для максимального балла ответ нужно договорить: мнение, причина и пример.",
      id === "grammar"
        ? "The top mark needs a more complex structure next to the simple phrase."
        : id === "vocabulary"
          ? "The top mark needs two or three more precise words next to these."
          : "The top mark needs the answer finished: a view, a reason and an example."),
      quote,
    ].filter(Boolean).join("\n"));
  }
  const however = problems.length ? [say(input, "Однако", "However"), ...problems].join("\n") : "";
  const practiceBody = row.mark >= 5
    ? say(input, "Продолжай удерживать эти приёмы в устной речи.", "Keep using these patterns when you speak.")
    : id === "discourse"
      ? say(input, "Отвечай на каждый вопрос до конца: мнение, причина и один пример из опыта. После паузы договаривай мысль.", "Finish each answer: your view, a reason and one example. After a pause, complete the idea.")
      : id === "grammar"
        ? say(input, spokenEdits.length
          ? `Повтори форму «${spokenEdits[0].original}» и говори её как «${spokenEdits[0].corrected}» в полной фразе. Запятые расшифровки учить не нужно.`
          : "Добавляй к простым фразам сложные: although, which, if. Запятые расшифровки учить не нужно.",
          spokenEdits.length
            ? `Practise «${spokenEdits[0].original}» as «${spokenEdits[0].corrected}» in a full sentence. Do not study the transcript's commas.`
            : "Add complex forms such as although, which and if to the simple ones. Do not study the transcript's commas.")
        : say(input, spokenEdits.length
          ? `Вместо «${spokenEdits[0].original}» бери «${spokenEdits[0].corrected}» и употреби это слово в полном ответе на вопрос.`
          : "К словам, которые уже получаются, добавь два более точных слова по теме и употреби их в полном ответе.",
          spokenEdits.length
            ? `Use «${spokenEdits[0].corrected}» instead of «${spokenEdits[0].original}» in a full answer.`
            : "Add two more precise topic words to the ones you already use, and put them in a full answer.");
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
