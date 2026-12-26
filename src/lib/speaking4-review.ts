import { regulation, normalize } from "./ege-error-regulation";
import { languageReview, languageChoices, type LanguageReview } from "./ege-language-groups";
import { z } from "zod";
import { speechSurfaceOnly } from "./ai/speech-review";
import type { WritingField } from "./homework-writing";
import { oralReviewed, penaltyCap, scoringInput, scoreSpeaking4 } from "./speaking4-score";

const depth = z.enum(["basic", "developed"]);
const rubricMode = z.literal("vibeon").optional();
const mode = z.enum(["typed", "audio"]);
const points = z.number().int().min(0);
const score = points.max(3);
const manual = z.object({ k1: points.max(4), k2: score, k3: score }).strict();
const comment = z.string().trim().max(6000);
const prose = z.object({
  comments: z.tuple([comment, comment, comment]),
  summary: comment,
  recommendations: comment,
  feedback: comment,
  script: comment,
});
export const speaking4DraftSchema = prose
  .extend({
    input: scoringInput,
    readings: z.array(z.object({
      index: z.number().int().min(0).max(3),
      proposed: z.enum(["+","±","−"]), other: z.enum(["+","±","−"]),
      original: z.string().max(6000), alternative: z.string().max(6000),
    })).max(4).optional(),
    checkedReadings: z.boolean().optional(),
    rubricMode,
    depth: depth.optional(),
    teacherDepth: depth.optional(),
    manual: manual.optional(),
    choices: languageChoices.optional(),
    soundChoices: languageChoices.optional(),
    soundNote: z.string().trim().max(300).optional(),
    evidence: z.array(z.string().max(400)).max(30).optional(),
  })
  .strict();
export type Speaking4Draft = z.infer<typeof speaking4DraftSchema>;
export const speaking4Mark = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  kind: z.enum([
    "grammar",
    "vocabulary",
    "collocation",
    "pronunciation",
    "transcription",
    "word_order",
    "phrasing",
    "typo",
    "spelling",
    "punctuation",
    "register",
    "cohesion",
    "comment",
    "style",
    "task",
  ]),
  note: z.string().max(1600),
  replacement: z.string().max(1000),
  countsAsError: z.boolean(),
  suggestion: z.string().max(1000).optional(),
});
export type Speaking4Mark = z.infer<typeof speaking4Mark>;
export const speaking4Report = prose.extend({
  rubricMode,
  mode,
  text: z.string().max(20000),
  marks: z.array(speaking4Mark.omit({suggestion:true})).max(400),
  k1: points.max(4),
  k2: score,
  k3: score.nullable(),
  range: z.tuple([points.max(10), points.max(10)]),
  formal: comment,
  estimated: z.literal(true).optional(),
});
export type Speaking4Report = z.infer<typeof speaking4Report>;
// Former drafts have aggregate counters only. Reconstruct the positions from
// the approved revision; never infer which particular mistakes were gross.
export function legacyPositions(text: string, marks: Speaking4Mark[]) {
  const lg = marks.filter(m => m.countsAsError && m.kind !== "pronunciation");
  if (!lg.length || lg.some(m => m.start >= m.end || m.end > text.length)) return;
  return languageReview(lg.map(m => ({
    kind: m.kind === "grammar" || m.kind === "word_order" ? "grammar" : "vocabulary",
    start: m.start, quote: text.slice(m.start, m.end), correction: m.replacement,
  })), undefined, true);
}

// Sound can only be judged after listening. Never combine different words
// just because both received the same generic pronunciation label.
export function soundPositions(text: string, marks: Speaking4Mark[]): LanguageReview | undefined {
  const heard = marks.filter(m => m.countsAsError && m.kind === "pronunciation" && m.start < m.end && m.end <= text.length);
  if (!heard.length) return;
  const first = new Map<string,number>();
  const entries = heard.map(m => ({
    kind: "pronunciation" as const, start:m.start, quote:text.slice(m.start,m.end), correction:m.replacement || undefined,
    rule:m.note, basis:"Сверьте звучание, ударение и значение в контексте. Подтвердите тяжесть после прослушивания.", severity:"?" as const,
  }));
  const suggested = entries.map(({quote,correction,rule,start},i) => {
    const key = JSON.stringify([normalize(quote),normalize(correction),normalize(rule)]);
    const root = first.get(key);
    const repeat = root != null && entries[root].start !== start && rule.trim() && correction;
    if (root == null) first.set(key,i);
    return {group:repeat ? root : i, gross:false, severity:"?" as const};
  });
  return {version:regulation, sound:true, entries, suggested};
}

// languageReview preserves the order of the two approved lists. Text and
// category can change during masking or classification and are not identifiers.
export function publishedSpeakingMarks(text: string, marks: Speaking4Mark[], draft: Pick<Speaking4Draft,"choices"|"soundChoices">) {
  let languageIndex = 0, soundIndex = 0;
  return marks.filter(mark => {
    if (!mark.countsAsError) return true;
    const sound = mark.kind === "pronunciation";
    if (sound && (mark.start >= mark.end || mark.end > text.length)) return true;
    const decision = sound ? draft.soundChoices?.[soundIndex++] : draft.choices?.[languageIndex++];
    return decision?.group !== -1 || (decision.excluded !== "asr" && decision.excluded !== "repair");
  });
}

export function soundConflict(review: LanguageReview | undefined, input: Speaking4Draft["input"]) {
  if (!input.audioReviewed || !review) return false;
  const { phonetics, phoneticsCap } = input.language;
  const n = review.entries.length;
  return phonetics ? phonetics.total < n : phoneticsCap != null && phoneticsCap > penaltyCap({total:n,gross:0});
}

export type Speaking4ReviewState = {
  assessmentVersion?: "v1.3";
  readOnly?: boolean;
  soundReview?: LanguageReview;
  legacy?: LanguageReview;
  review?: LanguageReview;
  source: string;
  version: string;
  approved?: string;
  published?: Speaking4Report;
  draft?: Speaking4Draft;
  reviewId?: string;
  marks?: Speaking4Mark[];
  until?: number;
};

const base = z.object({
  taskId: z.string().min(1).max(100),
  slot: z.string().min(1).max(20).optional(),
  batchId: z.string().max(100).optional(),
  version: z.string().min(1).max(100),
  source: z.string().length(64),
});
export const speaking4WritingApproval = z.string().regex(/^[a-f0-9]{64}$/u);
const confirmed = base.extend({ approved: z.union([z.string().uuid(), speaking4WritingApproval]), binding: z.string().uuid() });
export const speaking4Action = z.discriminatedUnion("action", [
  base
    .extend({
      action: z.literal("language"),
      text: z.string().min(1).max(20000),
      reviewId: z.string().max(100).optional(),
      marks: z.array(speaking4Mark).max(400),
      until: z.number().int().positive().max(20000),
    })
    .strict(),
  confirmed.extend({ action: z.literal("analyze") }).strict(),
  confirmed.extend({ action: z.literal("publish"), draft: speaking4DraftSchema }).strict(),
]);
export type Speaking4Action = z.infer<typeof speaking4Action>;

export function manualLanguageLimit({ phoneticsCap, phonetics, lg, qualityCap, wordSalad }: Speaking4Draft["input"]["language"]) {
  return Math.min(wordSalad ? 0 : qualityCap ?? 3, phoneticsCap ?? (phonetics ? penaltyCap(phonetics) : 3), lg ? penaltyCap(lg) : 3);
}

// Training depth is feedback only. The same exam evidence drives both views.
export const trainingNote = "Можно усилить · на балл не влияет. Сравни оба способа по общему признаку из пунктов 2 и 3. Покажи, как с ним связаны доводы.";

export function previewSpeaking4(
  draft: Speaking4Draft,
): Pick<Speaking4Report, "k1" | "k2" | "k3" | "range" | "formal"> | null {

  const { manual } = draft;
  const input = draft.input;
  const heard = oralReviewed(input);
  const estimate = input.spokenSource === "estimate";
  if (input.response === "none" && input.mode === "audio")
    return { k1: 0, k2: 0, k3: 0, range: [0, 0], formal: "Преподаватель подтвердил отсутствие устного ответа." };
  if (input.response && input.response !== "present") return null;
  if (draft.readings?.length && !draft.checkedReadings) return null;
  let formal = draft.rubricMode ? "Тренировка VibeOn · Speaking №4. " : "ЕГЭ · Speaking №4 · 2027. ";

  let k1: number, k2: number, k3: number | null, max: number, min: number;
  if (input.spokenSource && input.language.phoneticsCap == null && !input.language.phonetics &&
      (manual ? manual.k1 : scoreSpeaking4(input).k1Text) !== 0) return null;
  if (manual) {
    const { opening, closing, logicErrors } = input.organization;
    const blank = input.phrases === null && input.aspects.every(a=>a==="unknown") &&
      opening === null && closing === null && logicErrors === null && !input.language.lg && input.language.qualityCap === null;
    // The standalone manual form intentionally has no machine evidence.
    // Overriding a generated mark must not bypass incomplete source data.
    if (!blank && (input.phrases === null || input.aspects.includes("unknown") ||
        (manual.k1 > 0 && (opening === null || closing === null || logicErrors === null)) ||
        manual.k1 > (scoreSpeaking4(input).range?.k1.max ?? 0))) return null;
    const ceiling = manualLanguageLimit(input.language);
    if (manual.k1 > 0 && manual.k3 > ceiling) return null;
    k1 = manual.k1;
    k2 = k1 ? manual.k2 : 0;
    k3 = !k1 ? 0 : heard ? manual.k3 : null;
    min = k1 + (heard ? k2 + (k3 ?? 0) : 0);
    max = k1 ? k1 + k2 + manual.k3 : 0;
    formal += "Оценка преподавателя.";
  } else {
    const { organization, language, phrases, aspects } = input;
    if (
      typeof phrases !== "number" ||
      aspects.includes("unknown") ||
      (heard && !language.phonetics && language.phoneticsCap == null && scoreSpeaking4(input).k1Text !== 0) ||
      typeof organization.logicErrors !== "number" ||
      organization.opening == null ||
      organization.closing == null ||
      !language.lg ||
      language.qualityCap == null
    )
      return null;
    const result = scoreSpeaking4(input);
    if (!result.range || result.k1Text == null || result.k2Text == null) return null;
    k1 = result.k1Text;
    k2 = k1 ? result.k2Text : 0;
    k3 = k1 ? result.k3 : 0;
    min = result.range.total.min;
    max = result.range.total.max;
    formal += `Фраз — ${phrases} (ориентир 12–15). К1 по аспектам — ${aspects.join(" / ")}. `;
    if (k1) formal +=
      `Ошибок в логике и связках — ${organization.logicErrors}. Лексика и грамматика — ${language.lg.total}, из них грубых — ${language.lg.gross}.`;
  }
  if (!k1) return { k1, k2: 0, k3: 0, range: [0,0], formal: formal.trimEnd() + " При нуле за К1 итог обнуляется." };
  const { language } = input;
  if (input.spokenSource === "live") formal += " Преподаватель слышал этот ответ и проверил устное исполнение в пределах 3 минут.";
  if (heard && language.phoneticsCap != null)
    formal += " По произношению преподаватель подтвердил предел " + language.phoneticsCap + " из 3.";
  if (heard && language.phonetics)
    formal += ` Фонетика — ${language.phonetics.total}, из них грубых — ${language.phonetics.gross}.`;
  if (estimate) {
    formal += ` Ориентир преподавателя по опыту общения, до ${max}/10. Предел по произношению — ${language.phoneticsCap}/3. Устное исполнение этой работы не проверялось. К2 отражает структуру текста.`;
  } else if (!heard) formal +=
      " Условный результат по тексту при произнесении в пределах 3 минут. К2 показывает структуру текста. Паузы и фонетика не проверены.";
  if (!heard && !estimate) formal += " " + pronunciationForecast(max,k1,k2);
  return { k1, k2, k3, range: [min, max], formal };
}

export function recognitionId(reviewId: string | undefined, mark: Speaking4Mark) {
  return JSON.stringify([reviewId, mark.start, mark.end, mark.suggestion ?? mark.replacement]);
}
export function acceptedMarks(marks: Speaking4Mark[], text: string, until: number) {
  const seen = new Set<string>();
  return marks
    .filter(({ end }) => end <= until)
    .map((mark) => {
      const key = JSON.stringify([mark.start, mark.end, mark.kind, mark.replacement, mark.kind === "pronunciation" ? mark.note : undefined]);
      const countsAsError =
        mark.countsAsError &&
        !seen.has(key) &&
        ["grammar", "vocabulary", "collocation", "pronunciation", "word_order", "phrasing"].includes(mark.kind) &&
        (mark.kind === "pronunciation" ||
          !mark.replacement ||
          mark.replacement.trim() !== text.slice(mark.start, mark.end).trim());
      if (countsAsError) seen.add(key);
      return { ...mark, countsAsError };
    });
}

export function writtenLanguageMarks({ text, spans }: WritingField): Speaking4Mark[] {
  const marks = spans.flatMap((span): Speaking4Mark[] => {
    const { start, end, kind } = span;
    if (kind !== "grammar" && kind !== "vocabulary" && kind !== "collocation") return [];
    if (speechSurfaceOnly(text.slice(start, end), span.replacement ?? "")) return [];
    return [{
      start,
      end,
      kind,
      note: span.note ?? "",
      replacement: span.replacement ?? "",
      countsAsError: span.countsAsError !== false,
    }];
  });
  return acceptedMarks(marks, text, text.length);
}

export function audioLanguageMarks(work: import("./ai/check-core").CheckResult): Speaking4Mark[] {
  return [
    ...work.edits.map((e) => ({
      start:e.start,end:e.end,kind:e.category,note:e.explanation,replacement:e.corrected,countsAsError:e.type!=="improvement" && e.category!=="transcription",
    })),
    ...(work.speech?.uncertain ?? []).filter(m=>!work.edits.some(e=>e.category==="transcription" && e.start<=m.start && e.end>=m.end))
      .map(m=>({start:m.start,end:m.end,kind:m.category,note:m.explanation,replacement:m.corrected,countsAsError:false})),
  ];
}

export function pronunciationForecast(max:number, k1:number, k2:number) {
  const limits = ["", "не более 7 ошибок, из них до 3 грубых", "не более 5 ошибок, из них до 2 грубых", "не более 3 ошибок без грубых"];
  const limit = limits[max-k1-k2];
  return "До " + max + " из 10 при сохранении К1 и К2" + (limit ? ", если в произношении будет " + limit : "") + ".";
}
