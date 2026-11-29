import "server-only";
import { PL_LEVELS, acceptedFixCorrections, type CoreItem, type ListenItem, type PState, type ReadItem, type SpeakItem, type WriteItem } from "./engine";
import { chosenOption } from "./manual-credit";
import { fixFragment, fixWords, parseFixAnswer } from "./fix-answer";

function fixGiven(question: string, value: string | number) {
  const answer = parseFixAnswer(value);
  if (!answer) return String(value);
  const words = fixWords(question);
  const fragment = answer.legacy
    ? words[answer.span[0]]?.replace(/[.,!?;:]+$/, "") ?? ""
    : fixFragment(words, answer.span);
  return `${fragment} → ${answer.text}`;
}

// Данные для разбора: задания из снимка, ответ ученика, правильный ответ, объяснение.
// Скрипты аудирования ученику не отдаются — только учителю (или после «глазика», отдельным запросом).

export type TimelineStage = "warm" | "search" | "detail" | "base" | "upper" | "extra" | "saved";
type TimelineStop = { level: string; r: [number, number]; stage: TimelineStage; rechecks: number; series?: number };

function reviewTimeline(st: PState, vocabulary: boolean): TimelineStop[] {
  const seriesById = new Map((st.ld ?? []).flatMap(({ ids }, index) => ids.map((id) => [id, index] as const)));
  const out: TimelineStop[] = [];
  for (const { id, ph } of st.core) {
    const item = st.items[id];
    const answer = st.answers[id];
    if (!answer || item?.skill !== (vocabulary ? "vocabulary" : "grammar")) continue;
    let stage: TimelineStage = "saved";
    if (ph === "w" || ph === "vw") stage = "warm";
    if (ph === "q" || ph === "l") stage = "search";
    if (ph === "t" || ph === "c" || ph === "d" || ph === "r" || ph === "vm") stage = "detail";
    if (ph === "g" || ph === "vd" || (ph === "c" && st.diag !== undefined && item.level !== PL_LEVELS[st.diag])) stage = "base";
    if (ph === "s" || ph === "vu") stage = "upper";
    if (ph === "z" || ph === "vz") stage = "extra";
    const series = ph === "q" ? seriesById.get(id) : undefined;
    const repeat = Number(ph === "c" || ph === "r");
    const last = out.at(-1);
    if (last?.level === item.level && last.stage === stage && last.series === series) {
      last.r[0] += Number(answer.ok === true);
      last.r[1]++;
      last.rechecks += repeat;
    } else {
      out.push({ level: item.level, stage, r: [Number(answer.ok === true), 1], rechecks: repeat, series });
    }
  }
  return out;
}

export function reviewData(id: string, st: PState, forTeacher: boolean) {
  const core = st.core.map((x) => {
    const it = st.items[x.id] as CoreItem;
    const a = st.answers[x.id];
    const given = a?.v === null || a?.v === undefined ? "" : it.type === "mcq" ? it.options?.[chosenOption(a.v, it.options) ?? -1] ?? String(a.v) : it.type === "fix" ? fixGiven(it.q, a.v) : String(a.v);
    const accepted = it.type === "fix" && parseFixAnswer(a?.v)?.legacy === false ? acceptedFixCorrections(it) : it.accept ?? [];
    return {
      id: it.id, level: it.level, step: x.step, skill: it.skill, topic: it.topic_ru, type: it.type, q: it.q, frame: it.frame ?? null, base: it.base ?? it.key ?? null,
      right: it.type === "mcq" ? it.options?.[it.answer ?? 0] ?? "" : it.type === "fix" ? `${it.wrong ?? ""} → ${accepted.join(" / ")}` : accepted.join(" / "), given, ok: !!a?.ok, explain: it.explain_ru, ms: a?.ms ?? null, dk: !!a?.dk, hinted: !!a?.h, vocab: it.skill === "vocabulary", ph: x.ph ?? null,
      cf: a?.cf ?? null, typo: !!a?.ty, // v6: уверен / не уверен, засчитано с опечаткой
      tried: (a?.tr ?? []).map((k) => (k === -1 ? null : it.type === "mcq" ? it.options?.[Number(k)] ?? "" : it.type === "fix" ? fixGiven(it.q, k) : String(k))), // null — «Не знаю»
    };
  });
  const text = (ids: string[], kind: "reading" | "listening") => ids.map((tid) => {
    const it = st.items[tid] as ReadItem | ListenItem;
    return {
      id: it.id, kind, level: it.level, title: it.title,
      passage: it.type === "reading" ? it.passage : null,
      situation: it.type === "listening" ? (it as ListenItem & { situation_en?: string }).situation_en ?? it.situation_ru ?? "" : null,
      audio: it.type === "listening" ? it.audio ?? null : null,
      plays: it.type === "listening" ? st.plays[it.id] ?? 0 : null,
      script: forTeacher && it.type === "listening" ? it.script.replace(/\[pause [\d.]+s\]\s*/g, "") : null,
      questions: it.questions.map((q) => ({ id: q.id, q: q.q, options: q.options, answer: q.answer, given: chosenOption(st.answers[q.id]?.v, q.options) ?? st.answers[q.id]?.v ?? null, ok: !!st.answers[q.id]?.ok, dk: !!st.answers[q.id]?.dk, explain: q.explain_ru, tried: (st.answers[q.id]?.tr ?? []).map((k) => (k === -1 ? null : q.options[Number(k)] ?? "")) })),
    };
  });
  const w = st.writing ? (st.items[st.writing.id] as WriteItem) : null;
  const sp = st.speaking ? (st.items[st.speaking.id] as SpeakItem) : null;
  return {
    core,
    grammarTimeline: forTeacher ? reviewTimeline(st, false) : [],
    vocabTimeline: forTeacher ? reviewTimeline(st, true) : [],
    reading: text(st.rdone, "reading"),
    listening: text(st.ldone, "listening"),
    writing: w && { prompt_en: w.prompt_en, prompt_ru: w.prompt_ru, level: w.level, min: w.min_words, max: w.max_words, expects: w.expects, points: w.points ?? [], text: st.writing?.text ?? "" },
    speaking: sp && {
      level: sp.level, intro: sp.intro_ru, expects: sp.expects, noMic: !!(st.speaking as { noMic?: boolean }).noMic,
      questions: sp.questions.map((q, i) => ({ q: q.q, url: st.speaking?.rec?.[String(i + 1)] ? `/api/placement/${id}/rec/${i + 1}` : null, rerec: st.rerec?.[String(i + 1)] ?? 0, peek: (st.peek ?? []).includes(String(i + 1)) })),
    },
    // прошлые задания письма и говорения (до дополнительного уровнем выше/ниже)
    prev: (st.wsPrev ?? []).map((x, pi) => {
      const it = st.items[x.id] as WriteItem | SpeakItem | undefined;
      return {
        kind: x.kind, rubric: x.rubric, level: it?.level ?? "", marks: x.marks ?? {},
        prompt: it?.type === "writing" ? it.prompt_en : "", text: x.text ?? "", points: x.points ?? [], pointsList: it?.type === "writing" ? it.points ?? [] : [],
        questions: it?.type === "speaking" ? it.questions.map((q, i) => ({ q: q.q, url: x.rec?.[String(i + 1)] ? `/api/placement/${id}/rec/p${pi}-${i + 1}` : null, rerec: x.rerec?.[String(i + 1)] ?? 0, peek: (x.peek ?? []).includes(String(i + 1)) })) : [],
      };
    }),
    extra: st.wsExtra ?? {},
    xs: st.xs ?? [], // дополнительные задания другого уровня (грамматика, лексика, чтение, аудирование)
    // время по разделам: всего, из него перерывы (паузы дольше 8 минут между действиями) и их число
    times: Object.fromEntries(Object.entries(st.times ?? {}).filter(([k, v]) => !/(At|Last|Idle|Pauses)$/.test(k) && v > 0)) as Record<string, number>,
    idle: Object.fromEntries(Object.entries(st.times ?? {}).filter(([k, v]) => k.endsWith("Idle") && v > 0).map(([k, v]) => [k.slice(0, -4), v])) as Record<string, number>,
    pauses: Object.fromEntries(Object.entries(st.times ?? {}).filter(([k, v]) => k.endsWith("Pauses") && v > 0).map(([k, v]) => [k.slice(0, -6), v])) as Record<string, number>,
  };
}
export type ReviewData = ReturnType<typeof reviewData>;

/** Скрипты записей, которые учитель открыл ученику на разборе. */
export function revealedScripts(st: PState, reveal: string[]) {
  return Object.fromEntries(reveal.map((id) => [id, (st.items[id] as ListenItem | undefined)?.script?.replace(/\[pause [\d.]+s\]\s*/g, "") ?? ""]).filter(([, s]) => s));
}
