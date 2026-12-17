import "server-only";
import { languageReview, groupCounts, ruleHints, type LanguageReview } from "./ege-language-groups";
import { z } from "zod";
import { AiError, llmFor, scrub } from "./ai/gateway";
import { modelsFor } from "./ai/models";
import { prompt } from "./ai/prompts";
import { provider } from "./ai/providers";
import type { Speaking4Condition } from "./ege-speaking-4";
import { speaking4DraftSchema, type Speaking4Mark } from "./speaking4-review";

type Input = {
  teacherId: string;
  names: string[];
  mode: "audio" | "typed";
  condition: Speaking4Condition;
  text: string;
  marks: Speaking4Mark[];
};
const brief = z.string().trim().min(1).max(1200);
const fact = z.object({ refs: z.array(z.string().max(20)).max(4), reason: brief });
const assessment = z.object({
  mark: z.enum(["+", "±", "−", "-", "unknown", "+/-"]),
  example: z.string().max(400).optional(),
});
const evaluation = assessment.extend({ sides: z.tuple([fact, fact]) });
const response = z.object({
  rules: z.unknown().optional(),
  phrases: z.number().int().min(0).max(500),
  volume: brief,
  aspects: z.tuple([
    assessment.merge(fact).extend({ observation: brief, coaching: brief }),
    evaluation,
    evaluation,
    assessment.merge(fact),
  ]),
  organization: fact.extend({ opening: z.boolean(), closing: z.boolean(), logicErrors: z.number().int().nonnegative() }),
  language: fact.extend({
    gross: z.array(z.number().int().positive()).max(400),
    qualityCap: z.number().int().min(0).max(3),
  }),
  summary: brief,
  script: z.string().trim().min(1).max(6000),
  recommendations: brief,
  feedback: brief,
});

// Keep both halves of a comparison under one reference, including soft line wraps.
// Mask punctuation only for segmentation. Evidence always comes from the scrubbed answer.
function speakingPassages(text: string) {
  const view = text.replace(/(?<=\d)\.(?=\d)|\b(?:e\.g|i\.e|mr|mrs|ms|dr|prof)\./giu,
    (abbr) => abbr.replaceAll(".", "·"));
  const passages = [];
  let start = 0;
  for (const boundary of view.matchAll(/[.!?]+["'”’»)]*(?=\s|$)|\n[ \t]*\n|$/gu)) {
    const end = boundary.index + boundary[0].length;
    const sentence = text.slice(start, end).trim();
    if (sentence) passages.push({ id: "A1S" + (passages.length + 1), text: sentence });
    start = end;
  }
  return passages;
}

function excerpt(text: string) {
  if (text.length <= 400) return text;
  return text.slice(0, 198).trimEnd() + " … " + text.slice(-198).trimStart();
}

export function speaking4Payload({ names, text, marks, condition }: Input) {
  const clean = (s: string) => scrub(s, names).replace(/(?:https?:\/\/|www\.)\S+/giu, "[link]");
  // Apply only explicitly verified recognition corrections, never suggested language edits.
  const source = marks
    .filter((m) => m.kind === "transcription" && m.replacement)
    .sort((a, b) => b.start - a.start)
    .reduce((s, m) => s.slice(0, m.start) + m.replacement + s.slice(m.end), text);
  const passages = speakingPassages(clean(source));
  const lg = marks.filter((m) => m.countsAsError && m.kind !== "pronunciation");
  const assignment = JSON.parse(
    JSON.stringify(condition, (_, v: unknown) => (typeof v === "string" ? clean(v) : v)),
  ) as Speaking4Condition;
  return {
    // Give the task's own object of evaluation priority over a suggested visual difference.
    evaluationPlan: assignment.plan.split(/\n/u).filter((line) => line.trim()).slice(1, 3),
    assignment,
    passages,
    LG: lg.map((m, i) => ({
      id: i + 1,
      kind: m.kind,
      original: clean(text.slice(m.start, m.end)),
      replacement: clean(m.replacement),
    })),
  };
}

export function parseSpeaking4(value: unknown, mode: Input["mode"], payload: ReturnType<typeof speaking4Payload>, record?: (review: LanguageReview) => void) {
  const parsed = response.safeParse(value);
  if (!parsed.success) throw new Error("format");
  const { aspects, organization, language, phrases, summary, recommendations, script, feedback, volume } = parsed.data;
  const passages = new Map(payload.passages.map((p) => [p.id, p.text]));
  const evidence = new Set<string>();
  // Preserve the single stored K1 field and its blank-line boundaries for the editor.
  const line = (text: string) => text.replace(/\s*\n\s*/gu, " ").trim();
  const cite = (fact: { refs: string[]; reason: string }, perClaim = 4) => {
    const quotes = [...new Set(fact.refs)].map((id) => {
      const quote = passages.get(id);
      if (!quote) throw new Error("evidence");
      evidence.add(id);
      return "«" + (quote.length > 1200 ? excerpt(quote) : quote) + "»";
    });
    return [line(fact.reason), ...quotes.slice(0, perClaim)].join("\n");
  };
  if (language.gross.some((n) => n > payload.LG.length)) throw new Error("evidence");
  const hints = ruleHints(parsed.data.rules, payload.LG.length);
  const review = languageReview(payload.LG.map(({ id, kind, original, replacement }) => ({
    kind: kind === "grammar" || kind === "word_order" ? "grammar" : "vocabulary",
    start: id, quote: original, correction: replacement, rule: hints.get(id), gross: language.gross.includes(id),
  })));
  const grouped = groupCounts(review)!;
  const tags = aspects.map((a) => {
    const tag = a.mark === "-" ? "−" : a.mark === "+/-" ? "±" : a.mark;
    const claims = "sides" in a ? a.sides : [a];
    // An unsupported positive conclusion needs review, never a new penalty.
    if (tag === "+" && claims.some((claim) => !claim.refs.length)) return "unknown";
    if (tag === "±" && !claims.some((claim) => claim.refs.length)) return "unknown";
    return tag;
  });
  const titles = ["Выбор фотографий и различия", "Преимущества", "Недостатки", "Мнение и обоснование"];
  function aspectComment(a: typeof aspects[number], i: number, perClaim: number) {
    const parts = [`Аспект ${i + 1}. ${titles[i]} · ${tags[i]}`];
    if (tags[i] === "unknown") parts.push("Недостаточно данных. Сверьте вывод с ответом и условием.");
    if ("observation" in a) {
      parts.push("Наблюдение — " + line(a.observation), "Смысловое различие — " + cite(a, perClaim),
        "Совет без снижения балла — " + line(a.coaching));
    } else if ("sides" in a) {
      const [first, second] = a.sides;
      parts.push("Фото 1 — " + cite(first, perClaim), "Фото 2 — " + cite(second, perClaim));
    } else {
      parts.push(cite(a, perClaim));
    }
    if (a.example && !(i === 0 && tags[i] === "+")) parts.push("Пример улучшения — " + line(a.example));
    return parts.join("\n");
  }
  // Keep the reasoning and exact quotes intact. Extra quotes remain in the evidence drawer.
  const compose = (limit: number) =>
    [...aspects.map((a, i) => aspectComment(a, i, limit)), line(volume)].join("\n\n");
  let k1 = compose(4);
  if (k1.length > 6000) k1 = compose(1);
  if (k1.length > 6000) k1 = compose(0);
  const comments = [
    k1,
    cite(organization),
    cite(language),
  ];
  const result = speaking4DraftSchema.safeParse({
    input: {
      mode,
      aspects: tags,
      phrases,
      organization: { opening: organization.opening, closing: organization.closing, logicErrors: organization.logicErrors },
      language: {
        lg: { total: grouped.total, gross: grouped.gross },
        phonetics: null,
        qualityCap: language.qualityCap,
      },
    },
    comments,
    summary,
    script,
    feedback,
    recommendations,
    evidence: [...evidence].map((id) => excerpt(passages.get(id)!)),
  });
  if (!result.success) throw new Error("format");
  if (review.entries.length) record?.(review);
  return result.data;
}

export async function analyzeSpeaking4(input: Input, record?: (review: LanguageReview) => void) {
  const payload = speaking4Payload(input);
  const content = JSON.stringify(payload);
  if (!payload.passages.length || content.length > 32000) throw new Error("format");
  if (provider() === "mock") {
    const fact = { reason: "Тестовый комментарий для проверки интерфейса.", refs: [payload.passages[0].id] };
    return parseSpeaking4(
      {
        phrases: 12,
        volume: "Проверьте границы фраз.",
        aspects: [
          { ...fact, mark: "+", observation: "Описание двух сцен.", coaching: "Уточните характер различия." },
          { mark: "±", sides: [fact, { reason: "Не названа вторая выгода.", refs: [] }] },
          { mark: "+", sides: [fact, fact] },
          { ...fact, mark: "+" },
        ],
        organization: { ...fact, opening: true, closing: true, logicErrors: 1 },
        language: { ...fact, gross: [], qualityCap: 3 },
        summary: "Демонстрационный разбор.",
        script: "Example script.",
        recommendations: "Потренируйте сравнение.",
        feedback: "Practise comparing the photos.",
      },
      input.mode,
      payload, record,
    );
  }
  const model = modelsFor("check")[0];
  const answer = await llmFor("check", { userId: input.teacherId, teacherId: input.teacherId })(
    model,
    [
      { role: "system", content: prompt("homework-speaking-4") },
      { role: "user", content },
    ],
    {
      json: true,
      jsonMode: /(?:^|\/)deepseek-v4\.1-flash\/latest(?:#|$)/iu.test(model),
      maxTokens: 3000,
      timeoutMs: 35000,
      temperature: 0,
      reasoning: "none",
      dataLogging: false,
    },
  ).catch((e: unknown) => {
    if (e instanceof AiError) throw new Error(e.code);
    throw new Error(e instanceof Error && /Timeout|Abort/u.test(e.name) ? "timeout" : "provider");
  });
  if (answer.incomplete) throw new Error(answer.incomplete === "truncated" ? "truncated" : "provider");
  let value: unknown;
  try {
    value = JSON.parse(answer.text.slice(answer.text.indexOf("{"), answer.text.lastIndexOf("}") + 1));
  } catch {
    throw new Error("format");
  }
  return parseSpeaking4(value, input.mode, payload, record);
}
