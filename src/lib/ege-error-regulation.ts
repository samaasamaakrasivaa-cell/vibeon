import type { Position } from "./ege-language-groups";

export const regulation = "VibeOn v2";
export const normalize = (s?: string) => s?.trim().toLowerCase().replace(/’/gu, "'").replace(/\s+/gu, " ") ?? "";
export type Severity = "N" | "E" | "C" | "EC" | "?";

// Verify the change as well as the phrase. An approved correction is evidence
// for a construction, never on its own evidence of a communication breakdown.
function construction(p: Position) {
  const a = normalize(p.quote), b = normalize(p.correction);
  if (!a || !b || a === b || p.start < 0) return;
  if (p.kind === "punctuation") {
    const intro = /^(however|in conclusion|moreover|in addition|firstly|secondly|finally)\s/u.exec(a)?.[1];
    if (intro && b === intro + "," + a.slice(intro.length)) return "P01 · Запятая после " + intro;
    return;
  }
  if (p.kind === "spelling") {
    if (/^(?:run|swim|sit|stop|plan|get|put|cut|shop)ing$/u.test(a) && b === a.replace(/(.)ing$/u, "$1$1ing"))
      return "O02 · Удвоение конечного согласного перед -ing";
    return;
  }
  if (p.kind === "grammar") {
    const verb = /^(?:he|she|it|(?:(?:my|his|her) )?(?:brother|friend|sister)) ([a-z]+)\b/u.exec(a)?.[1];
    if (verb && !/^(?:can|may|might|must|will|would|could|should|shall|do|be|have|did|is|was|has)$/u.test(verb)) {
      const form = /[^aeiou]y$/u.test(verb) ? verb.slice(0,-1) + "ies" : verb + (/(?:ch|sh|s|x|z|o)$/u.test(verb) ? "es" : "s");
      if (b === a.replace(" " + verb, " " + form)) return "G05 · Present Simple, окончание третьего лица единственного числа";
    }
    if (/^a [a-z]+$/u.test(a) && b === "an" + a.slice(1)) return "G04 · an перед гласным звуком";
    if (/^they is\b/u.test(a) && b === a.replace(/^they is/u,"they are")) return "G06 · Согласование they с are";
    if (/^they [a-z]+s$/u.test(a) && b === a.slice(0,-1)) return "G07 · Лишнее -s после they";
    if (/^(he|she|it) don't\b/u.test(a) && b === a.replace("don't","doesn't")) return "G08 · Вспомогательный глагол does";
    if (/^(?:two|three|four|five|six|seven|eight|nine|ten) [a-z]+$/u.test(a) && b === a+"s")
      return "G09 · Множественное число после числительного";
    if (/\bdepend(?:s|ed|ing)? of\b/u.test(a) && b === a.replace(" of"," on")) return "G16 · Управление depend on";
    if (/\b(?:can|must|should|could|may|might) to [a-z]+/u.test(a) && b === a.replace(" to "," "))
      return "G23 · После модального глагола инфинитив без to";
  }
  const addedTo = /\ballow(?:s|ed|ing)? (?:[a-z]+ ){1,4}to [a-z]+/u.exec(b);
  if (addedTo && b.replace(addedTo[0],addedTo[0].replace(" to "," ")) === a)
    return "G29 · После allow и дополнения требуется to + глагол";
  const enjoy = /\b(enjoy(?:s|ed|ing)?) (?:to )?([a-z]+)\b/u.exec(a);
  if (enjoy && !enjoy[2].endsWith("ing")) {
    const verb = enjoy[2];
    const stem = verb.endsWith("ie") ? verb.slice(0,-2) + "y" : verb.replace(/([^e])e$/u,"$1");
    const forms = [stem,verb,verb+verb.slice(-1)];
    if (forms.some(form => a.replace(enjoy[0],enjoy[1]+" "+form+"ing") === b))
      return "G18 · После enjoy действие выражается формой на -ing";
  }
  if (/\boccur less [a-z]+/u.test(a)) {
    for (const verb of ["be","seem","appear"]) if (b === a.replace("occur less",verb+" less"))
      return "L06 · Выбор " + (verb === "be" ? "be" : "seem / appear") + " вместо occur перед признаком";
  }
  const collocation = /\b(do|did|does|doing) (?:a |several )?(mistakes?|decisions?)\b/u.exec(a);
  if (collocation) {
    const make = new Map([["do","make"],["did","made"],["does","makes"],["doing","making"]]).get(collocation[1])!;
    if (b === a.replace(collocation[0],make+collocation[0].slice(collocation[1].length)))
      return "L02 · Сочетаемость make + " + collocation[2].replace(/s$/u,"");
  }
}

export function classify(p: Position, speaking: boolean) {
  const found = construction(p);
  const rule = found || p.rule;
  const kind = found?.startsWith("L") ? "vocabulary" : found?.startsWith("G") ? "grammar" : p.kind;
  const entry: Position = { ...p, kind, rule };
  delete entry.gross;
  if (!speaking) {
    delete entry.severity;
    delete entry.basis;
    return entry;
  }
  const verify = (why: string) => ({ ...entry, severity: "?" as const, basis: why });
  if (p.severity === "?" || p.severity === "C" || p.severity === "EC")
    return verify(p.basis || "Сверьте реплику в контексте. Какой смысл потерян или искажён?");
  if (found?.startsWith("G05")) return { ...entry, severity: "E" as const,
    basis: "У26, с. 49 · элементарное согласование. Сверьте форму настоящего времени и слышимость окончания." };
  if (found && /^(?:G29|G18|G16|L06|L02)/u.test(found)) return { ...entry, severity: "N" as const,
    basis: found.startsWith("L06") ? "Уточните, имеется в виду «быть» или «казаться». Если смысл доступен, оснований для грубой нет." :
      "Модель управления или сочетаемость. Сама по себе не доказывает элементарную ошибку или потерю смысла." };
  if ((p.gross && p.severity !== "N") || p.severity === "E" || (found && /^(?:G06|G09|G23)/u.test(found)))
    return verify(p.basis || "Проверьте конкретную обязательную норму или утраченный смысл. Одной категории недостаточно.");
  return { ...entry, severity: "N" as const, basis: p.basis || "Нет подтверждения элементарного нарушения или потери смысла. Сверьте контекст." };
}

// A broad topic, a code for a family of rules or the same edit operation
// cannot establish a repeat. Keep the lexical governor for dependent forms.
export function repeatKey(p: Position, i: number) {
  const a = normalize(p.quote), b = normalize(p.correction), rule = normalize(p.rule);
  const unique = JSON.stringify(["single", i]);
  if (p.start < 0 || !a || /\[(?:name|link|email|phone|redacted)\]/iu.test(a)) return unique;
  const local = construction(p);
  if (local) return JSON.stringify([p.kind, local]);
  if (p.kind === "spelling" && a === b && !/^o03\b/u.test(rule)) return JSON.stringify([p.kind,p.quote,p.correction]);
  const code = rule.match(/^[glop]\d\d\b/u)?.[0];
  const specific = code && rule.length > 9 && !/(?:verb patterns|артикли$|грамматика$|articles$)/u.test(rule);
  const exact = [a, b, rule];
  if (p.kind === "grammar" && specific && /^g(?:0[1-9]|1[0-9]|2[0-9])$/u.test(code)) {
    if (/^g(?:16|18|29)$/u.test(code)) return JSON.stringify([p.kind, rule, a.split(" ")[0]]);
    return JSON.stringify([p.kind, rule]);
  }
  if (p.kind === "spelling" && specific && /^o0[23]$/u.test(code)) return JSON.stringify([p.kind, rule]);
  if (p.kind === "punctuation" && /^p0[24]$/u.test(code ?? "")) return unique;
  if (p.correction == null || (p.kind === "grammar" && !specific)) return unique;
  return JSON.stringify([p.kind, ...exact]);
}
