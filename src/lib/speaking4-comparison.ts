import { z } from "zod";

// Both vision routes use this instruction. The external service receives only
// the approved worksheet images. Context added by the browser stays local.
export const comparisonRules = [
  "Generalisation: first read the END of both 'mention the advantages' and 'mention the disadvantages' bullets. Extract their common object, including its audience. This takes priority over topic, location and equipment.",
  "Fill comparison in English. subject = shared object of the two bullets. axis = ONE dimension answering how the activity is organised or experienced. first and second = parallel noun phrases on that dimension in photo order. statement = a complete neutral sentence comparing those categories, starting The main difference is that ... .",
  "Check both categories answer the same question. Do not mix independent (autonomy) with group-based (participation). A group can work independently. For autonomy use self-directed vs teacher-guided only if guidance is supported by the scene. For participation use individual vs group-based, or collaborative when they cooperate.",
  "Example for two ways of exploring the natural world: if a teacher is instructing the group, the axis can be degree of learner autonomy. If no guidance is visible, consider individual vs group exploration. Do not default to outdoor astronomy vs indoor biology or a list of instruments.",
  "For films, a shared public screening and private home entertainment can be contrasted.",
  "Use the actual task, never copy an example as a default. Do not equate group work with teacher guidance without evidence.",
  "Avoid a list of people, equipment or locations. If the plan asks about settings, compare the nature of these settings. Otherwise do not substitute outdoors vs indoors for the underlying contrast.",
  "Keep comparison neutral. In options suggest 2 or 3 DISTINCT supported axes, best first. Include the main comparison first. For each, pros and cons are possible consequences of this axis, one short phrase per photo in photo order. Use concise English. If only one contrast is supported give one. Never invent a second. If insufficient, leave options empty.",
  'Each item in options has shape {"axis":"","first":"","second":"","statement":"","pros":["",""],"cons":["",""]}. Keep each option under 65 words and the entire response under 300 words.',
].join(" ");

export const comparisonInstruction =
  "Observation: fill photos with visible facts only. Keep the two scenes separate. " + comparisonRules;

export const comparisonSchema = z.object({
  subject: z.string().trim().max(500).optional().catch(undefined),
  statement: z.string().trim().max(1200).optional().catch(undefined),
  axis: z.string().trim().max(180),
  first: z.string().trim().max(400),
  second: z.string().trim().max(400),
}).nullish().catch(undefined);

export const guideSchema = z.object({
  subject: z.string().trim().max(500),
  axis: z.string().trim().max(180),
  categories: z.string().trim().max(820),
  statement: z.string().trim().max(1200),
}).strict();
export type ComparisonGuide = z.infer<typeof guideSchema>;

export function evaluationPlan(plan: string) {
  return plan.split(/\n/u).map(s => s.trim()).filter(Boolean).slice(1, 3);
}

// The common noun phrase is often only in bullet 2 ("each of these ways" in 3).
export function suggestionSubject(plan: string) {
  const bullets = evaluationPlan(plan);
  // Old OCR can leave the actual object inside parentheses, after a colon
  // or behind a second determiner. Prefer the explicit noun phrase.
  const explicit = bullets.map(line => line.replace(/\s+/gu, " ").match(
    /\b((?:ways?|methods?|types?|forms?|kinds?|modes?|styles?) of [^();:!?]+?)(?:[.;:!?)]|\s*\(|$)/iu,
  )?.[1]?.trim()).filter((value): value is string => !!value);
  return explicit[0] ?? comparisonSubject(plan);
}

export function comparisonSubject(plan: string) {
  const subjects = evaluationPlan(plan).map(line => line.replace(/\s+/gu, " ").replace(/\s*\([^)]*\)\s*[.;]?$/u, "")
    .replace(/^.*?\b(?:advantages?|disadvantages?|benefits?|drawbacks?|pros?|cons?|pluses|minuses)\s+(?:of|to|for)\s+/iu, "")
    .replace(/^(?:(?:each|both)(?: of)? |the |these |those |two |different |above[- ]mentioned )+/iu, "")
    .replace(/[\s.;:!?]+$/u, "").trim());
  return subjects.find(s => /^(?:ways?|methods?|types?|forms?|kinds?|modes?|styles?) of .+/iu.test(s))
    ?? subjects.find(s => s.length > 10 && !/\b(?:advantages?|disadvantages?|drawbacks?|benefits?)\b/iu.test(s) && !/^(?:ways?|methods?|options?|activities|types?)\b/iu.test(s)) ?? "";
}

type Scene = { who: string; action: string; place: string; details: string };
export function approach(photo: Scene) {
  const action = [photo.who, photo.action, photo.details].join(" ");
  const uncertain = /\b(?:no|not|never|without|possibly|perhaps|unclear)\b|n['’]t\b/iu.test(action);
  if (!uncertain && /\b(?:teacher|tutor|instructor|guide|mentor)\b/iu.test(action) &&
      /\b(?:explaining|instructing|guiding|teaching|demonstrating|guided by|under the guidance)\b/iu.test(action)) return "teacher-guided";
  if (!uncertain && /\b(?:together|collaborating|teamwork|jointly|sharing|cooperating|in groups)\b/iu.test(action)) return "collaborative";
  if (/(?:^|\s)(?:студенты|группа|несколько|ученики|школьники|люди)(?:\s|$)/iu.test(photo.who) || /\b(?:students|pupils|people|children|group|several|two|adults|classmates|friends|boys|girls|teenagers|researchers|class|pair)\b/iu.test(photo.who)) return "group-based";
  if ((/(?:^|\s)(?:человек|юноша|девушка|студент|школьник|мужчина|женщина)(?:\s|$)/iu.test(photo.who) ||
    /\b(?:alone|single|one|individual|person|adult|man|woman|boy|girl|student|child|teenager|researcher)\b/iu.test(photo.who))
    && !/\b(?:and|teacher|with (?:another|his|her|their))\b/iu.test(photo.who)) return "independent";
}

// An example for the teacher, never a rubric key. Old worksheets may have
// only observations or a flattened "axis — first vs second" string.
export function mixedDimensions(left: string, right: string) {
  const autonomy = /\b(?:independent(?:ly)?|self[- ]directed|autonomous|teacher[- ](?:guided|led))\b/iu;
  const participation = /\b(?:group(?:s|-based)?|collaborat\w*|jointly|together|individual(?:ly)?|alone|teamwork)\b/iu;
  const crossed = (a: string, b: string) => autonomy.test(a) && !participation.test(a) && participation.test(b) && !autonomy.test(b);
  return crossed(left, right) || crossed(right, left);
}

function parallel(subject: string, axis: string, first: string, second: string, statement = ""): ComparisonGuide {
  const categories = first + " vs " + second;
  const sentence = "The main difference is that the first photo illustrates " + first +
    ", whereas the second illustrates " + second + ".";
  const parts = statement.split(/\b(?:whereas|while|but|as opposed to|compared (?:to|with))\b/iu);
  const mixed = parts.length === 2 && mixedDimensions(parts[0], parts[1]);
  return { subject, axis, categories, statement: /[.!?]$/u.test(statement) && !onlySetting(statement) && !mixed ? statement : sentence };
}

export function comparisonGuide(plan: string, photos: Scene[], previous = "", c?: z.infer<typeof comparisonSchema>, teacherIdea = false): ComparisonGuide {
  const subject = (comparisonSubject(plan) || c?.subject || "").slice(0, 500);
  const object = subject.match(/^(?:ways?|methods?|forms?|types?) of (.+)$/iu)?.[1];
  const empty = { subject, axis: "", categories: "", statement: "" };
  if (photos.length !== 2 || !photos.every(p => p.who.trim() && p.action.trim())) return empty;
  const methods = photos.map(approach);
  const settingTask = locationIsSubject(subject);
  const legacy = previous.match(/^(?:(.{1,180}) — )?(.{1,400}?)\s+vs\.?\s+(.{1,400})$/iu);
  const pair = c ?? (legacy ? { axis: legacy[1] ?? "", first: legacy[2], second: legacy[3], statement: "" } : undefined);
  const unsupported = (part: string, i: number) =>
    (/\b(?:teacher[- ](?:guided|led)|guided by (?:a |the )?teacher)\b/iu.test(part) && methods[i] !== "teacher-guided") ||
    (/\bcollaborat\w*\b/iu.test(part) && methods[i] === "group-based");
  if (pair && pair.axis && suggestedComparison({ comparison: pair }, subject) &&
      (teacherIdea || (!unsupported(pair.first, 0) && !unsupported(pair.second, 1))) &&
      !(!settingTask && /\b(?:telescopes?|astronomy|microscopes?|biology)\b/iu.test(pair.first + " " + pair.second))) {
    const sentence = pair.statement ?? "";
    const ungrounded = /\b(?:teacher|instructor|teacher-guided)\b/iu.test(sentence) && !methods.includes("teacher-guided");
    return parallel(subject, pair.axis, pair.first, pair.second, ungrounded && !teacherIdea ? "" : sentence);
  }
  if (/\b(?:films?|movies?)\b/iu.test(subject)) {
    const films = photos.map(p => {
      const scene = Object.values(p).join(" ");
      if (/\bhome\b/iu.test(scene)) return "private home viewing";
      if (/\b(?:cinema|movie theat(?:er|re))\b/iu.test(scene)) return "a shared public screening";
    });
    if (films[0] && films[1] && films[0] !== films[1])
      return parallel(subject, "the social setting of the viewing experience", films[0], films[1]);
  }
  if (object && !settingTask && object.length <= 340 && /^\w+ing\b/iu.test(object) &&
      methods.every(Boolean) && methods.filter(m => m === "independent").length === 1) {
    const guided = methods.includes("teacher-guided");
    const categories = methods.map(m => {
      const label = guided ? (m === "independent" ? "a self-directed" : "a teacher-guided")
        : m === "independent" ? "an individual" : m === "collaborative" ? "a collaborative" : "a group-based";
      return label + " way of " + object;
    });
    return parallel(subject, guided ? "degree of learner autonomy" : "individual or group participation", categories[0], categories[1]);
  }
  return empty;
}

// A legacy vision model may still return only a description of the scenes.
// Keep the observation fields, but don't elevate such a sentence into a key.
export function suggestedComparison(result: { comparison?: z.infer<typeof comparisonSchema>; differences?: string }, plan = "") {
  const c = result.comparison;
  if (c) {
    if (!c.axis || !c.first || !c.second || c.first.toLowerCase() === c.second.toLowerCase()) return "";
    if (mixedDimensions(c.first, c.second)) return "";
    if (!locationIsSubject(plan) && (onlySetting(c.first + " " + c.second) || /^(?:the )?(?:place|setting|location|equipment|indoors? (?:vs\.?|and) outdoors?)$/iu.test(c.axis))) return "";
    return c.axis + " — " + c.first + " vs " + c.second;
  }
  const old = result.differences?.trim() ?? "";
  return /\b(?:photo(?:graph)?s?|pictures?|indoors?|outdoors?|inside|outside)\b/iu.test(old) ? "" : old;
}

// Guard a demonstrable regression in advice, never infer an aspect mark by
// keyword. For a task about locations the same contrast may be the point.
export function locationIsSubject(plan: string) {
  return /\b(?:where|places?|locations?|settings?|outdoors?|indoors?|venues?)\b/iu.test(plan);
}

export function onlySetting(text: string) {
  return /\b(?:indoors?|inside)\b/iu.test(text) && /\b(?:outdoors?|outside)\b/iu.test(text) &&
    !/\b(?:independent\w*|individual\w*|alone|together|team\w*|collaborat\w*|collective\w*|group\w*|private\w*|public\w*|shared|distant|microscopic|guided|on (?:their|his|her|your) own)\b/iu.test(text);
}

export function comparisonAdvice(plan: string, passages: { text: string }[]) {
  if (locationIsSubject(plan)) return;
  const individual = /\b(?:independent\w*|individual\w*|alone|on (?:their|his|her|your) own)\b/iu;
  const shared = /\b(?:collaborat\w*|collective\w*|together|in (?:a |small )?groups?|teamwork)\b/iu;
  // A preference elsewhere in the answer is not evidence of a contrast.
  const contrast = passages.some(({ text }) => {
    const sentence = text.replace(/\s+/gu, " ");
    if (/\b(?:never|neither|not|cannot|no one)\b|n['’]t\b/iu.test(sentence)) return false;
    const halves = sentence.split(/\b(?:whereas|while|but|as opposed to|compared (?:to|with)|versus|vs)\b/iu);
    return halves.length === 2 && ((individual.test(halves[0]) && shared.test(halves[1])) ||
      (shared.test(halves[0]) && individual.test(halves[1])));
  });
  if (contrast) {
    return "Различай степень самостоятельности и формат участия. Для доводов про свой темп и обмен идеями сравни индивидуальную работу с работой в группе. Место можно уточнить в описании фото.";
  }
}
