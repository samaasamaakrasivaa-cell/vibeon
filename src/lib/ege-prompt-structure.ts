const speakingCommands = "explain|describe|mention|say|give|express|compare|state|talk|justify|comment|name|list|tell";
const writingCommands = "make|write|give|state|select|report|present|provide|choose|compare|outline|suggest|describe|conclude|draw|express|explain|introduce";
const printedBullet = "[•●▪·◦‣*–—−-]";
const ocrBullet = "[EeЕеOoОоQq0©®°□]";
const bullet = new RegExp(`^(?:(\\d{1,2})[.)]|(${printedBullet}))\\s*`, "u");
const spaced = (text: string) => text.replace(/\s+/gu, " ").trim();
const linesOf = (text: string) => text.replace(/\r\n?/gu, "\n").replace(/\f/gu, "\n").replace(/\*\*|__|==/gu, "").trim();

type PlanItem = { text: string; number?: number };

function commandStart(commands: string) {
  return new RegExp(`^(?:${commands})\\b`, "iu");
}

function planLines(text: string, commands: string) {
  const command = `(?:${commands})\\b`;
  // Only treat a letter that resembles a bullet as a marker directly before a known command.
  return text.replace(new RegExp(`([;:])\\s+(?=(?:(?:${printedBullet}|\\d{1,2}[.)])\\s*|${ocrBullet}[.)]?\\s*)?${command})`, "giu"), "$1\n")
    .replace(new RegExp(`[\\t ]+([•●▪◦‣])\\s*(?=${command})`, "giu"), "\n$1 ")
    .replace(new RegExp(`(^|\\n)\\s*${ocrBullet}[.)]?\\s*(?=${command})`, "guim"), "$1• ");
}

function listItems(text: string, commands: string, aspectOf: (text: string) => number | undefined): PlanItem[] {
  const startsWithCommand = commandStart(commands);
  const items: PlanItem[] = [];
  for (const raw of planLines(text, commands).split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const marker = bullet.exec(line);
    const phrase = line.slice(marker?.[0].length ?? 0);
    const previous = items.at(-1);
    const currentAspect = aspectOf(phrase);
    const previousAspect = previous && aspectOf(previous.text);
    const nextAspect = currentAspect !== undefined && (previousAspect === undefined || currentAspect > previousAspect);
    if (marker || (startsWithCommand.test(phrase) && nextAspect)) {
      if (phrase) items.push({ text: phrase, number: marker?.[1] ? Number(marker[1]) : undefined });
    } else if (previous) {
      previous.text += " " + phrase;
    }
  }
  return items.map(({ text, number }) => ({ text: spaced(text), number }));
}

function speakingAspect(text: string) {
  if (/^(?:express|give|state|say|tell|explain)\b[^;]{0,160}\b(?:opinion|prefer|would choose|rather)\b/iu.test(text)) return 3;
  if (/^(?:explain|describe|compare)\b[^;]{0,160}\b(?:choice|descriptions?|differences?|photos?|pictures?|illustrations?)\b/iu.test(text)) return 0;
  if (/\b(?:disadvantages?|drawbacks?|negative aspects?|cons)\b/iu.test(text)) return 2;
  if (/\b(?:advantages?|benefits?|positive aspects?|pros)\b/iu.test(text)) return 1;
  if (/^(?:explain|describe|compare)\b/iu.test(text) ||
      /^(?:give|mention|say)\b[^;]{0,100}\b(?:choice|descriptions?|differences?)\b/iu.test(text)) return 0;
  return undefined;
}

const speakingStart = /\b(?:in\s+\d+(?:[.,]\d+)?\s+minutes?\s+be\s+ready\s+to\s*:|(?:use|follow)\s+the\s+(?:following\s+)?plan\s*:|be\s+ready\s+to\s*:)/iu;
const speakingFooter = /\b(?:you\s+(?:(?:will\s+)?have\s+(?:up\s+to\s+)?\d+(?:[.,]\d+)?\s+(?:minutes?|seconds?)\s+to\s+(?:speak|talk)|(?:will\s+)?(?:have\s+to\s+)?speak\s+for)|remember\s+to\s+speak\s+for|you\s+(?:will\s+)?(?:have\s+to|should|must)\s+(?:talk|speak)\s+continuously)\b/iu;
const preparation = /\byou\s+(?:will\s+)?have\s+(?:up\s+to\s+)?\d+(?:[.,]\d+)?\s+(?:minutes?|seconds?)\s+to\s+prepare\b[^.!?]*(?:[.!?]|$)/giu;
const requirement = /\b(?:in\s+\d+(?:[.,]\d+)?\s+minutes?\s+be\s+ready\s+to\s*:|you\s+(?:(?:will\s+)?have\s+(?:up\s+to\s+)?\d+(?:[.,]\d+)?\s+(?:minutes?|seconds?)|(?:will\s+)?(?:have\s+to\s+)?speak\s+for)\b[^.!?]*(?:[.!?]|$)|(?:remember\s+to\s+speak\s+for|you\s+(?:will\s+)?(?:have\s+to|should|must)\s+(?:talk|speak)\s+continuously)\b[^.!?]*(?:[.!?]|$))/giu;
const photoLabel = /^(?:\s*\[\s*)?\s*(?:photo(?:graph)?|picture|image|фото)\s*(?:no\.?\s*|№\s*)?([12abаб])\s*(?:\]\s*)?(?:[.:)–—-]\s*(.*))?$/imu;
const photoPair = /^[\t ]*\[?[\t ]*(?:photo(?:graph)?|picture|image|фото)\s*[1aа][\t ]*\]?[\t ]+\[?[\t ]*(?:photo(?:graph)?|picture|image|фото)\s*[2bб][\t ]*\]?[\t ]*$/gimu;

function planAt(text: string) {
  const normalized = planLines(text, speakingCommands);
  const command = commandStart(speakingCommands);
  const start = [...normalized.matchAll(/^.+$/gmu)].find(({ 0: raw }) => {
    const line = raw.trim();
    const phrase = line.replace(bullet, "");
    return command.test(phrase) && speakingAspect(phrase) !== undefined;
  });
  if (!start) return { intro: text, plan: "" };
  return { intro: normalized.slice(0, start.index), plan: normalized.slice(start.index) };
}

export function parseSpeaking4Prompt(source: string) {
  const raw = linesOf(source);
  const heading = /(?:^|\n)\s*(?:#{1,6}\s*)?(?:task|задание)\s*(?:no\.?\s*|№\s*)?4\b[:.)]?/iu.exec(raw);
  const text = heading ? raw.slice(heading.index + heading[0].length).trimStart() : raw;
  const captions: [string, string] = ["", ""];
  const body = text.replace(photoPair, "").replace(new RegExp(photoLabel.source, "gimu"), (_, marker: string, caption: string | undefined) => {
    const index = /^[1aа]$/iu.test(marker) ? 0 : 1;
    if (caption?.trim()) captions[index] = caption.trim();
    return "";
  }).trim();
  const requirements = [...new Set([...body.matchAll(requirement)].map(([line]) => spaced(line)))];
  const footer = body.search(speakingFooter);
  const instructions = footer < 0 ? body : body.slice(0, footer);
  const start = speakingStart.exec(instructions);
  const { intro, plan: rawPlan } = start ? {
    intro: instructions.slice(0, start.index), plan: instructions.slice(start.index + start[0].length),
  } : planAt(instructions);
  const finalQuestion = /(?:^|\n|(?<=[.;])\s+)\s*(?:final\s+)?question\s*:\s*([^?]{1,600}\?)/iu.exec(rawPlan);
  const listed = listItems(finalQuestion ? rawPlan.slice(0, finalQuestion.index) : rawPlan, speakingCommands, speakingAspect);
  const plan: [string, string, string, string] = ["", "", "", ""];
  const conflicts = new Set<number>();
  for (const item of listed) {
    const aspect = speakingAspect(item.text);
    if (aspect === undefined || conflicts.has(aspect) || (item.number !== undefined && item.number !== aspect + 1)) continue;
    if (plan[aspect] && plan[aspect] !== item.text) {
      conflicts.add(aspect);
      plan[aspect] = "";
    } else plan[aspect] = item.text;
  }
  const quoted = /\bproject\s*(?:on\s+|about\s+|entitled\s+|called\s+|named\s+|[:–—]\s*)?["“«]([^"”»]{1,400})["”»]/iu.exec(intro);
  const plain = /\bproject\s+(?:on|about|entitled|called|named)\s+([^.!?;]{1,400})/iu.exec(intro);
  return {
    topic: spaced(quoted?.[1] ?? plain?.[1] ?? ""),
    situation: intro.replace(preparation, "").trim(),
    plan,
    question: finalQuestion ? spaced(finalQuestion[1]) : plan[3],
    requirements,
    captions,
  };
}

function writingAspect(text: string) {
  if (/\b(?:opening\s+statement|introduc\w*)\b/iu.test(text)) return 0;
  if (/^(?:conclud\w*|draw\s+a\s+conclusion|express\s+your\s+opinion)\b/iu.test(text)) return 4;
  if (/^(?:select|report|present|give|provide|choose)\b[^;]*\bfacts?\b/iu.test(text)) return 1;
  if (/\bcompar\w*/iu.test(text)) return 2;
  if (/\bproblem\w*/iu.test(text)) return 3;
  if (/\b(?:conclud\w*|opinion)\b/iu.test(text)) return 4;
  return undefined;
}

export const writingPlanStart = /\b(?:use\s+the\s+following\s+plan|follow\s+the\s+(?:following\s+)?plan)[\t ]*:?/iu;
const writingFooter = /(?:^|\n)\s*(?:(?:write\s+\d+\s*(?:[-–—]\s*\d+\s*)?words?|remember\s+to\s+(?:write|use|check))\b|©|Проверьте,\s+чтобы\s+каждый\s+ответ)/iu;
const chooseOneOption = /\bchoose\s+one\s+option\b/iu;

export function parseWriting38Prompt(source: string) {
  const text = linesOf(source);
  const heading = writingPlanStart.exec(text);
  const introduction = heading ? text.slice(0, heading.index).trimEnd() : text;
  const rawPlan = heading ? text.slice(heading.index + heading[0].length) : "";
  const footer = rawPlan.search(writingFooter);
  const tail = footer < 0 ? "" : rawPlan.slice(footer).trim();
  const items = listItems(footer < 0 ? rawPlan : rawPlan.slice(0, footer), writingCommands, writingAspect);
  const plan = items.map(({ text }) => text);
  const validPlan = plan.length === 5 && items.every(({ text, number }, index) =>
    writingAspect(text) === index && (number === undefined || number === index + 1));
  const choice = chooseOneOption.exec(introduction);
  const questionText = choice ? introduction.slice(0, choice.index) : introduction;
  const labelled = /\bsurvey\s+question[\t ]*(?:[:–—-]|\n)\s*["“«]?\s*([^?]{7,499}\?)\s*["”»]?\s*$/iu.exec(questionText);
  const nearest = choice && /(?:^|[.!?:]\s+|\n\s*\n)\s*["“«]?([\p{L}][^.!?]{6,499}\?)\s*["”»]?\s*$/iu.exec(questionText);
  const question = spaced(labelled?.[1] ?? nearest?.[1] ?? "");
  const validQuestion = !!(question && choice && questionText.trimEnd().match(/\?\s*["”»]?$/u));
  return { introduction, question, validQuestion, plan, validPlan, heading: heading ? spaced(heading[0]) : "", tail };
}

export function normalizeWriting38Prompt(text: string) {
  const parsed = parseWriting38Prompt(text);
  if (!parsed.validPlan) return text;
  return [parsed.introduction, parsed.heading, ...parsed.plan.map((item) => `– ${item}`), parsed.tail].filter(Boolean).join("\n");
}
