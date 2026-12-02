import type { EditCategory } from "./ai-feedback";
import type { WritingFeedbackInput } from "./production-feedback";

// До показа разбора добираем однозначные ошибки, которые модель часто пропускает.
// Правило срабатывает только на точной форме. Чужой текст сюда не подмешивается.

export type SurfaceSpan = {
  original: string;
  corrected: string;
  occurrence: number;
  category: EditCategory;
  criterion: "language";
  explanation: string;
};

const say = (input: WritingFeedbackInput, ru: string, en: string) => input.lang === "en" ? en : ru;

const SPELLING: Record<string, string> = {
  persone: "person", becouse: "because", becase: "because", wich: "which", recieve: "receive",
  seperate: "separate", definately: "definitely", occassion: "occasion", accomodation: "accommodation",
  enviroment: "environment", tommorow: "tomorrow", tommorrow: "tomorrow", writting: "writing",
  realy: "really", freind: "friend", peaple: "people", beautifull: "beautiful", restaraunt: "restaurant",
  resturant: "restaurant", intresting: "interesting", diferent: "different", beatiful: "beautiful",
  grammer: "grammar", langauge: "language",
};

type Hit = { start: number; end: number; original: string; corrected: string; category: EditCategory; explanation: string };

function overlaps(hits: Hit[], start: number, end: number) {
  return hits.some((hit) => hit.start < end && start < hit.end);
}

function push(hits: Hit[], start: number, original: string, corrected: string, category: EditCategory, explanation: string) {
  const end = start + original.length;
  if (!original || original === corrected || overlaps(hits, start, end)) return;
  hits.push({ start, end, original, corrected, category, explanation });
}

function scan(text: string, hits: Hit[], pattern: RegExp, build: (match: RegExpExecArray) => { corrected: string; category: EditCategory; explanation: string } | null) {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const expression = new RegExp(pattern.source, flags);
  let match: RegExpExecArray | null;
  while ((match = expression.exec(text))) {
    const built = build(match);
    if (built) push(hits, match.index, match[0], built.corrected, built.category, built.explanation);
    if (expression.lastIndex === match.index) expression.lastIndex++;
  }
}

function occurrenceAt(text: string, start: number, original: string) {
  const needle = original.toLowerCase();
  const haystack = text.toLowerCase();
  let count = 0;
  let at = 0;
  while (at <= start) {
    const found = haystack.indexOf(needle, at);
    if (found < 0 || found > start) break;
    count++;
    if (found === start) return count;
    at = found + Math.max(needle.length, 1);
  }
  return count || 1;
}

const FINISHED = /\b(yesterday|last\s+(?:night|week|weekend|month|year|summer|winter|spring|autumn|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|ago|in\s+(?:january|february|march|april|may|june|july|august|september|october|november|december|\d{4}))\b/i;
const PERFECT_OK = /\b(since|for|already|just|yet|ever|never|recently|so far|lately|today|this\s+(?:week|month|year))\b/i;

export function surfaceLanguageSpans(input: WritingFeedbackInput): SurfaceSpan[] {
  const text = input.answers[0] ?? "";
  if (!text.trim()) return [];
  const hits: Hit[] = [];
  const grammar = (explanation: string) => ({ category: "grammar" as const, explanation });
  const word = (explanation: string) => ({ category: "vocabulary" as const, explanation });
  const collocation = (explanation: string) => ({ category: "collocation" as const, explanation });

  scan(text, hits, /\bnon-hot person(?:e)?\b/gi, () => ({
    corrected: "someone who dislikes the heat",
    ...collocation(say(input, "Сочетания non-hot person нет. Назови, что человеку жарко или он не любит жару. Здесь же опечатка в person.", "There is no collocation non-hot person. Say that the person dislikes the heat. Person is also misspelled here.")),
  }));
  scan(text, hits, /\bon the first line\b/gi, () => ({
    corrected: "on the seafront",
    ...collocation(say(input, "On the first line — калька «первой линии». По-английски место у моря: on the seafront.", "On the first line copies a Russian phrase. By the sea, say on the seafront.")),
  }));
  scan(text, hits, /\bI want to mark\b/g, () => ({
    corrected: "I want to mention",
    ...word(say(input, "Mark здесь — калька «отметить». Для мысли или плюса нужно mention или highlight.", "Mark copies the Russian verb. Use mention or highlight for a point you want to make.")),
  }));
  scan(text, hits, /\b(which|who|that)\s+(located|situated)\s+(on|in|near|at|by)\b/gi, (match) => ({
    corrected: `${match[1]} is ${match[2].toLowerCase()} ${match[3]}`,
    ...grammar(say(input, "После which нужна форма be: which is located.", "After which, use be: which is located.")),
  }));
  scan(text, hits, /\bmeans a (rainy|dry|hot|low|high) season\b/gi, (match) => ({
    corrected: `means the ${match[1].toLowerCase()} season`,
    ...grammar(say(input, "Сезон, о котором уже известно из контекста, берётся с артиклем the.", "Use the when the season is already identified.")),
  }));
  scan(text, hits, /\bbring (her|him|them) to\b/gi, (match) => ({
    corrected: `take ${match[1]} to`,
    ...word(say(input, "Bring — когда несёшь к себе. В место, где тебя нет, человека везут: take.", "Bring is towards the speaker. Use take when you go with someone to a place.")),
  }));
  scan(text, hits, /, usually,/g, () => ({
    corrected: ". Usually",
    category: "punctuation",
    explanation: say(input, "Запятая не соединяет два самостоятельных предложения. Здесь нужна точка.", "A comma cannot join two sentences here. Use a full stop."),
  }));
  scan(text, hits, /\bmore (better|easier|worse|harder)\b/gi, (match) => ({
    corrected: match[1].toLowerCase(),
    ...grammar(say(input, "Сравнительная форма уже есть в better/easier. More перед ней не ставится.", "Better and easier are already comparative. Do not add more.")),
  }));
  scan(text, hits, /\bdiscuss about\b/gi, () => ({
    corrected: "discuss",
    ...word(say(input, "Discuss уже значит «обсуждать о». Предлог about лишний.", "Discuss already means talk about. Drop about.")),
  }));
  scan(text, hits, /\bdepend of\b/gi, () => ({
    corrected: "depend on",
    ...word(say(input, "С depend нужен предлог on, не of.", "Depend takes on, not of.")),
  }));
  scan(text, hits, /\bmarried with\b/gi, () => ({
    corrected: "married to",
    ...word(say(input, "Женат или замужем — married to, не with.", "Use married to, not married with.")),
  }));

  const sentences = [...text.matchAll(/[^.!?]+[.!?]?/g)].map((match) => ({
    start: match.index ?? 0, text: match[0],
  }));
  const finishedBefore = (index: number) => sentences.slice(0, index + 1).some((sentence) => FINISHED.test(sentence.text));
  sentences.forEach((sentence, index) => {
    if (!finishedBefore(index) || PERFECT_OK.test(sentence.text)) return;
    const expression = /\b((?:I|We|They|You|He|She|It)\s+have|has)\s+(stayed|visited|lived|arrived|booked|travelled|traveled)\b/gi;
    let match: RegExpExecArray | null;
    while ((match = expression.exec(sentence.text))) {
      const start = sentence.start + match.index;
      const corrected = match[0].replace(/\s+have\s+/i, " ").replace(/\s+has\s+/i, " ");
      push(hits, start, match[0], corrected, "grammar", say(input,
        "Рядом уже названо законченное время (last month, yesterday, ago). Здесь нужен Past Simple, не Present Perfect.",
        "A finished time (last month, yesterday, ago) is already given. Use the past simple, not the present perfect."));
    }
  });

  for (const [wrong, right] of Object.entries(SPELLING)) {
    scan(text, hits, new RegExp(`\\b${wrong}\\b`, "gi"), (match) => ({
      corrected: match[0][0] === match[0][0].toUpperCase() ? right[0].toUpperCase() + right.slice(1) : right,
      category: "spelling",
      explanation: say(input, `Опечатка: ${match[0]} → ${right}.`, `Spelling: ${match[0]} → ${right}.`),
    }));
  }

  return hits.map((hit) => ({
    original: text.slice(hit.start, hit.end),
    corrected: hit.corrected,
    occurrence: occurrenceAt(text, hit.start, text.slice(hit.start, hit.end)),
    category: hit.category,
    criterion: "language" as const,
    explanation: hit.explanation,
  }));
}

export type LanguageSide = { accuracy: string; range: string; examples: [] };

const VAGUE: Record<string, string> = {
  amazing: "very pleasant", incredible: "excellent", pretty: "quite", great: "very good",
  nice: "pleasant", good: "enjoyable", bad: "poor", beautiful: "attractive",
};

function side(edits: { original: string; corrected: string; explanation: string }[], empty: string) {
  if (!edits.length) return empty;
  return edits.slice(0, 8).map((edit) => `«${edit.original}» → «${edit.corrected}». ${edit.explanation}`).join(" ");
}

/** Заполняет блок лексики и грамматики, даже если модель его не прислала. Только по этому ответу. */
export function languageProfile(input: WritingFeedbackInput, raw: unknown[]): { vocabulary: LanguageSide; grammar: LanguageSide } {
  const text = input.answers[0] ?? "";
  const edits = raw.flatMap((item) => {
    const row = item && typeof item === "object" ? item as { original?: unknown; corrected?: unknown; category?: unknown; explanation?: unknown } : {};
    const original = typeof row.original === "string" ? row.original : "";
    const corrected = typeof row.corrected === "string" ? row.corrected : "";
    const explanation = typeof row.explanation === "string" ? row.explanation : "";
    const category = typeof row.category === "string" ? row.category : "";
    return original && corrected && original !== corrected && text.includes(original)
      ? [{ original, corrected, explanation, category }] : [];
  });
  const grammarEdits = edits.filter((edit) => edit.category === "grammar" || edit.category === "punctuation");
  const wordEdits = edits.filter((edit) => edit.category === "vocabulary" || edit.category === "collocation" || edit.category === "spelling");
  const forms = [
    /\beven though\b|\balthough\b|\bhowever\b/i.test(text) ? (input.lang === "en" ? "concession with even though or however" : "уступка: even though или however") : "",
    /\bwhich\b|\bwho\b|\bthat\b/i.test(text) ? (input.lang === "en" ? "a relative clause" : "придаточное с which, who или that") : "",
    /\bbecause\b|\bso that\b/i.test(text) ? (input.lang === "en" ? "a reason clause" : "причина с because или so that") : "",
    /\b(was|were|stayed|had|decided)\b/i.test(text) ? (input.lang === "en" ? "past simple" : "Past Simple") : "",
  ].filter(Boolean);
  const contentWords = [...new Set((text.match(/\b[a-z]{6,}\b/gi) ?? []).map((word) => word.toLowerCase()))]
    .filter((word) => !edits.some((edit) => edit.original.toLowerCase().includes(word))
      && !/which|there|their|about|would|could|should|because|through|another|during|really|something|usually|however|season/.test(word))
    .slice(0, 6);
  const vague = Object.entries(VAGUE).filter(([word]) => new RegExp(`\\b${word}\\b`, "i").test(text));
  const grammarRange = say(input,
    forms.length ? `В тексте уже есть ${forms.join("; ")}. Диапазон ограничен там, где формы из точности не удерживаются.` : "Сложных форм мало: диапазон пока держится на простых предложениях.",
    forms.length ? `The text already uses ${forms.join("; ")}. Range is limited where the accuracy notes are not controlled.` : "There are few complex forms: the range stays with simple sentences.");
  const vocabularyRange = say(input,
    [
      contentWords.length ? `Уже работают конкретные слова: ${contentWords.join(", ")}.` : "Конкретных слов уровня пока мало.",
      vague.length ? `Общие оценки можно сузить: ${vague.map(([word, next]) => `${word} → ${next}`).join("; ")}.` : "",
    ].filter(Boolean).join(" "),
    [
      contentWords.length ? `Precise words already in the text: ${contentWords.join(", ")}.` : "There are still few precise words.",
      vague.length ? `General judgements can be narrower: ${vague.map(([word, next]) => `${word} → ${next}`).join("; ")}.` : "",
    ].filter(Boolean).join(" "));
  return {
    grammar: {
      accuracy: side(grammarEdits, say(input, "Однозначных грамматических ошибок в этом ответе нет.", "There is no definite grammar error in this response.")),
      range: grammarRange,
      examples: [],
    },
    vocabulary: {
      accuracy: side(wordEdits, say(input, "Однозначных лексических и орфографических ошибок в этом ответе нет.", "There is no definite vocabulary or spelling error in this response.")),
      range: vocabularyRange,
      examples: [],
    },
  };
}
