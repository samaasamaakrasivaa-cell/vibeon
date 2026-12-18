import "server-only";
import { comparisonSubject, comparisonAdvice, evaluationPlan, onlySetting } from "./speaking4-comparison";
import { languageReview, groupCounts, severityHints, ruleHints, type LanguageReview } from "./ege-language-groups";
import { z } from "zod";
import { AiError, llmFor, scrub } from "./ai/gateway";
import { modelsFor } from "./ai/models";
import { prompt } from "./ai/prompts";
import { provider } from "./ai/providers";
import { gradingFacts, type Speaking4Condition } from "./ege-speaking-4";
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
// Accept equivalent scalar encodings only. An absent score, invented evidence
// or a missing side of a comparison must never turn into a passing grade.
const whole = (max: number, min = 0) => z.preprocess(
  value => typeof value === "string" && /^\d+$/u.test(value.trim()) ? Number(value) : value,
  z.number().int().min(min).max(max),
);
const refs = z.preprocess(value => typeof value === "string" ? value.split(/[,;\s]+/u).filter(Boolean) : value,
  z.array(z.string().trim().max(20)).max(30).transform(ids => [...new Set(ids)]));
const fact = z.object({ refs, reason: brief });
const flag = z.preprocess(v => v === "true" ? true : v === "false" ? false : v, z.boolean());
const assessment = z.object({
  alternative: fact.extend({ mark: z.enum(["+","±","−"]) }).optional().catch(undefined),
  mark: z.preprocess(value => typeof value === "string" ? value.trim().replace(/^[–—]$/u, "−").replace(/^\+[-−]$/u, "±") : value,
    z.enum(["+", "±", "−", "-", "unknown", "+/-"])),
  example: z.string().max(1200).nullish(),
});
const short = z.string().trim().max(350);
const basis = z.object({
  axis: short, first: short, second: short, explanation: short.min(1),
  alignment: z.enum(["parallel", "clarified", "mixed", "unclear"]),
});
const argument = fact.extend({ link: short.optional().catch(undefined) });
const evaluation = assessment.extend({ sides: z.tuple([argument, argument]) });
const response = z.object({
  severity: z.unknown().optional(),
  rules: z.unknown().optional(),
  phrases: whole(500),
  volume: brief,
  aspects: z.tuple([
    assessment.merge(fact).extend({ observation: brief, coaching: brief,
      basis: basis.optional().catch(undefined),
      depth: z.enum(["basic", "developed"]).optional().catch(undefined),
      stronger: z.string().trim().max(800).optional().catch(undefined) }),
    evaluation,
    evaluation,
    assessment.merge(fact),
  ]),
  organization: fact.extend({ opening: flag, closing: flag, logicErrors: whole(500) }),
  language: fact.extend({
    gross: z.array(z.preprocess(v => typeof v === "string" ? v.replace(/^LG[-_ ]?/iu, "") : v, whole(400, 1))).max(400),
    qualityCap: whole(3),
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
    JSON.stringify(gradingFacts(condition), (_, v: unknown) => (typeof v === "string" ? clean(v) : v)),
  ) as Speaking4Condition;
  return {
    // Give the task's own object of evaluation priority over a suggested visual difference.
    comparisonSubject: comparisonSubject(assignment.plan),
    evaluationPlan: evaluationPlan(assignment.plan),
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

export function parseSpeaking4(value: unknown, mode: Input["mode"], payload: ReturnType<typeof speaking4Payload>, record?: (review: LanguageReview) => void, positions?: Speaking4Mark[]) {
  const parsed = response.safeParse(value);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    throw new Error(field === "aspects" ? "format_aspects" : field === "language" ? "format_language" : "format");
  }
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
    return [line(fact.reason), ...quotes.slice(0, Math.max(0, perClaim))].join("\n");
  };
  if (language.gross.some((n) => n > payload.LG.length)) throw new Error("evidence");
  const hints = ruleHints(parsed.data.rules, payload.LG.length);
  const reasons = severityHints(parsed.data.severity, payload.LG.length);
  const review = languageReview(payload.LG.map(({ id, kind, original, replacement }) => ({
    kind: kind === "grammar" || kind === "word_order" ? "grammar" : "vocabulary",
    start: positions?.[id-1]?.start ?? id, quote: original, correction: replacement, rule: hints.get(id), gross: language.gross.includes(id), ...reasons.get(id),
  })), undefined, true);
  const grouped = groupCounts(review)!;
  const guidance = comparisonAdvice(payload.evaluationPlan.join(" "), payload.passages);
  const comparison = aspects[0];
  // Only an evidenced judgement about the whole answer can affect training.
  // The exam mark and each of the four arguments stay independent.
  if (comparison.basis?.alignment === "mixed") comparison.depth = comparison.refs.length ? "basic" : undefined;
  if (comparison.basis?.alignment === "unclear") comparison.depth = undefined;
  if (guidance) {
    const weakAdvice = (text: string) => onlySetting(text) ||
      /(?:опереться|опирайся|ориентируйся) на (?:видимую )?обстановку|(?:замени|сравни|укажи|уточни|назови)[^.]{0,40}(?:помещени|улиц|место съёмки)/iu.test(text);
    if (comparison.stronger && onlySetting(comparison.stronger)) comparison.stronger = undefined;
    if (weakAdvice(comparison.coaching)) comparison.coaching = guidance;
    if (comparison.mark === "+" && comparison.refs.length && (weakAdvice(comparison.reason) ||
      /(?:не совпадает с видим|не соответствует видим)/iu.test(comparison.reason))) {
      comparison.reason = "При сравнении способов работы важно, как люди выполняют задачу. Обстановку можно описать отдельно.";
    }
    if (comparison.example && onlySetting(comparison.example)) {
      comparison.example = "";
      comparison.coaching = guidance;
    }
  }
  const tags = aspects.map((a) => {
    const tag = a.mark === "-" ? "−" : a.mark === "+/-" ? "±" : a.mark;
    const claims = "sides" in a ? a.sides : [a];
    // An unsupported positive conclusion needs review, never a new penalty.
    if (tag === "+" && claims.some((claim) => !claim.refs.length)) return "unknown";
    if (tag === "±" && !claims.some((claim) => claim.refs.length)) return "unknown";
    return tag;
  });
  const readings = aspects.flatMap((a,index) => {
    const proposed = tags[index];
    const other = a.alternative;
    if (!other || proposed === "unknown" || proposed === other.mark || !other.refs.length) return [];
    const original = ("sides" in a ? a.sides.map(side=>cite(side,1)).join("\n") : cite(a,1));
    const alternative = cite(other,1);
    if ((other.mark === "+" && proposed !== "+") || (other.mark === "±" && proposed === "−")) {
      // Only a supported reading can replace the proposal. A single citation
      // does not establish both sides of an advantage or disadvantage.
      if ("sides" in a || ("observation" in a && !a.refs.length)) return [];
      tags[index] = other.mark;
      a.reason = other.reason;
      a.refs = other.refs;
      a.example = undefined;
      return [{index, proposed:other.mark, other:proposed, original:alternative, alternative:original}];
    }
    return [{index, proposed, other:other.mark, original, alternative}];
  });
  const titles = ["Выбор фотографий и различия", "Преимущества", "Недостатки", "Мнение и обоснование"];
  function aspectComment(a: typeof aspects[number], i: number, perClaim: number) {
    const parts = [`Аспект ${i + 1}. ${titles[i]} · ${tags[i]}`];
    if (tags[i] === "unknown") parts.push("Недостаточно данных. Сверьте вывод с ответом и условием.");
    if ("observation" in a) {
      parts.push("Наблюдение — " + line(a.observation), "Смысловое различие — " + cite(a, perClaim));
      if (a.basis && a.refs.length && perClaim >= 0) {
        const { axis, first, second, explanation } = a.basis;
        if (axis) parts.push("Общее основание — " + line(axis));
        if (first && second) parts.push("Категории — " + line(first) + " / " + line(second));
        parts.push("Сопоставимость — " + line(explanation));
      }
      parts.push("Можно усилить · на балл не влияет");
      parts.push((a.depth === "basic" ? "Как углубить сравнение — " : a.depth === "developed" ? "Почему сравнение удачно — " :
          "Совет без снижения балла — ") + line(a.coaching));
      if (a.depth === "basic") {
        const stronger = a.stronger || a.example;
        if (stronger && !onlySetting(stronger)) parts.push("Пример более глубокого сравнения — " + line(stronger));
        else parts.push("Как доработать — Выбери один признак из своих доводов и сопоставь по нему оба способа. Можно начать так — The two approaches differ in how … . In the first case, …, whereas in the second, … .");
        if (tags[i] === "+") parts.push("Совет без снижения балла — различие зачтено.");
      }
    } else if ("sides" in a) {
      a.sides.forEach((side, index) => {
        parts.push("Фото " + (index + 1) + " — " + cite(side, perClaim));
        if (side.link && side.refs.length && perClaim >= 0) parts.push("Связь с различием — " + line(side.link));
      });
    } else {
      parts.push(cite(a, perClaim));
    }
    if (a.example && !(i === 0 && (tags[i] === "+" || comparison.depth === "basic"))) parts.push((tags[i] === "+" ? "Можно усилить · на балл не влияет — " : "Пример улучшения — ") + line(a.example));
    return parts.join("\n");
  }
  // Keep the reasoning and exact quotes intact. Extra quotes remain in the evidence drawer.
  const compose = (limit: number) =>
    [...aspects.map((a, i) => aspectComment(a, i, limit)), line(volume)].join("\n\n");
  let k1 = compose(4);
  if (k1.length > 6000) k1 = compose(1);
  if (k1.length > 6000) k1 = compose(0);
  if (k1.length > 6000) k1 = compose(-1);
  const comments = [
    k1,
    cite(organization),
    // Keep unverified model severity judgements out of the public comment.
    cite({ ...language, reason: /груб|элементарн|сбо[йя] коммуникац|gross error/iu.test(language.reason)
      ? "Проверьте выбор слов и грамматические конструкции в приведённых фрагментах." : language.reason }),
  ];
  const result = speaking4DraftSchema.safeParse({
    readings: readings.length ? readings : undefined,
    depth: comparison.depth,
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
    // Optional sample answers must not replace a supported axis with location.
    script: guidance && onlySetting(script) ? "" : script,
    feedback,
    recommendations: guidance && onlySetting(recommendations) ? guidance : recommendations,
    evidence: [...evidence].slice(0, 30).map((id) => excerpt(passages.get(id)!)),
  });
  if (!result.success) throw new Error("format");
  if (review.entries.length) record?.(review);
  return result.data;
}

export async function analyzeSpeaking4(input: Input, record?: (review: LanguageReview) => void) {
  const payload = speaking4Payload(input);
  const positions = input.marks.filter(m => m.countsAsError && m.kind !== "pronunciation");

  const content = JSON.stringify(payload);
  if (!payload.passages.length || content.length > 32000) throw new Error("input_size");
  if (provider() === "mock") {
    const fact = { reason: "Тестовый комментарий для проверки интерфейса.", refs: [payload.passages[0].id] };
    return parseSpeaking4(
      {
        phrases: 12,
        volume: "Проверьте границы фраз.",
        aspects: [
          { ...fact, mark: "+", depth: "basic", observation: "Описание двух сцен.", coaching: "Уточните характер различия." },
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
      payload, record, positions,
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
    throw new Error("format_json");
  }
  return parseSpeaking4(value, input.mode, payload, record, positions);
}
