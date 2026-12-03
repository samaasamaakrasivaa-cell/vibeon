const terms = new Map([
  ["презент симпл", "Present Simple"],
  ["презент перфект", "Present Perfect"],
  ["презент континьюэс", "Present Continuous"],
  ["паст симпл", "Past Simple"],
  ["паст перфект", "Past Perfect"],
  ["паст континьюэс", "Past Continuous"],
  ["фьючер симпл", "Future Simple"],
  ["фрейзал вербс", "phrasal verbs"],
  ["фразал вербс", "phrasal verbs"],
  ["глагол би", "глагол be"],
  ["ду и даз", "do и does"],
  ["ду и дас", "do и does"],
]);

const aliases = Array.from(terms.keys(), (alias) => alias.replaceAll("е", "[её]").replaceAll(" ", "\\s+"));
const termPattern = new RegExp(
  `(?<![\\p{L}\\p{M}\\p{N}_-])(?:${aliases.join("|")})(?![\\p{L}\\p{M}\\p{N}_-])`, "giu",
);

export function countKnownTeacherTerms(text: string) {
  return Array.from(text.matchAll(termPattern)).length;
}

function capitalize(text: string) {
  return text.replace(/^(\s*[«"„“(]*)([а-яё]+)(?![\p{L}\p{N}])/u, (_, prefix, word: string) =>
    prefix + word[0].toUpperCase() + word.slice(1));
}

/** Format only the new recording. A missing fragment separates runs of recognized text. */
export function formatTeacherDictation(parts: readonly (string | null)[]) {
  const format = (text: string) => {
    const corrected = capitalize(text.replace(termPattern, (match) =>
      terms.get(match.toLowerCase().replaceAll("ё", "е").replace(/\s+/gu, " ")) ?? match));
    return corrected.replace(/([\p{L}\p{N}][»”"')\]]*)$/u, "$1.");
  };
  const formatted: string[] = [];
  let run: string[] = [];
  for (const part of parts) {
    if (part) run.push(part);
    else if (run.length) {
      formatted.push(format(run.join(" ")));
      run = [];
    }
  }
  if (run.length) formatted.push(format(run.join(" ")));
  return formatted.join("\n");
}

/** Append at most a prefix of complete words, preserving any manually edited text. */
export function appendDictation(original: string, transcript: string, limit: number) {
  const separator = original && !/\s$/u.test(original) ? " " : "";
  const available = Math.max(0, limit - original.length - separator.length);
  if (transcript.length <= available) return { text: original + separator + transcript, truncated: false };
  let end = 0;
  // Grouped digits are one value even when SpeechKit uses spaces as thousands separators.
  const chunks = /\S*?\p{N}{1,3}(?:[ \u00a0\u202f]\p{N}{3})+(?!\p{N})\S*|\S+/gu;
  for (const word of transcript.matchAll(chunks)) {
    const next = word.index + word[0].length;
    if (next > available) break;
    end = next;
  }
  return { text: end ? original + separator + transcript.slice(0, end) : original, truncated: true };
}
