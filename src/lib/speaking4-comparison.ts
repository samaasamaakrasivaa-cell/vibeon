import { z } from "zod";

// Both vision routes use this instruction. The external service receives only
// the approved worksheet images. Context added by the browser stays local.
export const comparisonInstruction = [
  "Observation: fill photos with visible facts only. Keep the two scenes separate.",
  "Generalisation: first read the END of both 'mention the advantages' and 'mention the disadvantages' bullets. Extract their common object, including its audience. This takes priority over topic, location and equipment.",
  "Complete the same phrase twice: two ways of X -> a ___ way of X and a ___ way of X. Use conceptual terms, short and neutral. Test that each could explain different benefits and drawbacks.",
  "For ways of exploring the natural world, prefer independent exploration vs collaborative exploration if one person works alone and others together. Only use teacher-guided if someone visibly instructs the learners. Astronomy vs biology and telescope vs microscope are observations, not how exploration is organised.",
  "Identify one shared dimension of the two ways of doing that activity. In comparison give a short axis and two parallel neutral noun phrases.",
  "For example, for exploring nature alone vs in a group, compare independent investigation with collaborative investigation, if supported.",
  "For films, a shared public screening and private home entertainment can be contrasted.",
  "Use the actual task, never copy an example as a default. Do not equate group work with teacher guidance without evidence.",
  "Avoid a list of people, equipment or locations. If the plan asks about settings, compare the nature of these settings. Otherwise do not substitute outdoors vs indoors for the underlying contrast.",
  "Evaluation comes later. Do not judge either way or include pros and cons. If context is insufficient leave comparison empty.",
].join(" ");

export const comparisonSchema = z.object({
  axis: z.string().trim().max(180),
  first: z.string().trim().max(400),
  second: z.string().trim().max(400),
}).nullish().catch(undefined);

export function evaluationPlan(plan: string) {
  return plan.split(/\n/u).map(s => s.trim()).filter(Boolean).slice(1, 3);
}

// The common noun phrase is often only in bullet 2 ("each of these ways" in 3).
export function comparisonSubject(plan: string) {
  const subjects = evaluationPlan(plan).map(line => line.replace(/\s+/gu, " ").replace(/\s*\([^)]*\)\s*[.;]?$/u, "")
    .replace(/^.*?\b(?:advantages?|disadvantages?|benefits?|drawbacks?|pros?|cons?|pluses|minuses)\s+(?:of|to|for)\s+/iu, "")
    .replace(/^(?:(?:each|both)(?: of)? |the |these |those |two |different |above[- ]mentioned )+/iu, "")
    .replace(/[\s.;:!?]+$/u, "").trim());
  return subjects.find(s => /^(?:ways?|methods?|types?|forms?|kinds?|modes?|styles?) of .+/iu.test(s))
    ?? subjects.find(s => s.length > 10 && !/^(?:ways?|methods?|options?|activities|types?)\b/iu.test(s)) ?? "";
}

type Scene = { who: string; action: string; place: string; details: string };
function approach(photo: Scene) {
  const action = [photo.who, photo.action, photo.details].join(" ");
  if (/\b(?:teacher|tutor|instructor|guide|mentor)\b/iu.test(action) &&
      /\b(?:explaining|instructing|guiding|teaching|demonstrating|guided by|under the guidance)\b/iu.test(action)) return "teacher-guided";
  if (/\b(?:together|collaborating|teamwork|jointly|sharing|cooperating|in groups)\b/iu.test(action)) return "collaborative";
  if (/\b(?:students|pupils|people|children|group|several|two|classmates|friends|boys|girls|teenagers|researchers)\b/iu.test(photo.who)) return "group-based";
  if (/\b(?:alone|single|one|individual|person|man|woman|boy|girl|student|child|teenager|researcher)\b/iu.test(photo.who)
    && !/\b(?:and|teacher|with (?:another|his|her|their))\b/iu.test(photo.who)) return "independent";
}

// This is an optional teaching hypothesis, never an answer key. In particular,
// a group at adjacent desks need not be collaborating or supervised.
export function planComparison(plan: string, photos: Scene[], previous = "") {
  const subject = comparisonSubject(plan);
  const object = subject.match(/^(?:ways?|methods?|forms?|types?) of (.+)$/iu)?.[1];
  const scenes = photos.map(p => Object.values(p).join(" ")).join(" ");
  const settingTask = locationIsSubject(subject || evaluationPlan(plan).join(" "));
  const visual = !settingTask && (onlySetting(previous) ||
    /\b(?:telescope|astronomy)\w*\b/iu.test(previous) && /\b(?:microscope|biology)\w*\b/iu.test(previous) &&
    !/\b(?:independent|collaborative|guided|individually|teamwork|group-based)\b/iu.test(previous));
  const unsupportedGuidance = /\b(?:teacher[- ]guided|teacher[- ]led|guided by (?:a |the )?teacher)\b/iu.test(previous) &&
    !photos.some(p => approach(p) === "teacher-guided");
  if (previous.trim() && !visual && !unsupportedGuidance) return previous;
  if (!subject || settingTask || !photos.every(p => p.who.trim() && p.action.trim())) return "";
  const [a, b] = photos.map(approach);
  if (object && object.length <= 420 && /^(?:exploring|studying|learning|researching|investigating|doing|working|training|practising|travelling|traveling|exercising|playing)\b/iu.test(object) &&
      a && b && (a === "independent") !== (b === "independent")) {
    return (a === "independent" ? "An " : "A ") + a + " way of " + object + " vs " +
      (b === "independent" ? "an " : "a ") + b + " way of " + object;
  }
  if (/\b(?:films?|movies?)\b/iu.test(subject) && /\b(?:cinema|movie theat(?:er|re))\b/iu.test(scenes) && /\bhome\b/iu.test(scenes)) {
    const pair = photos.map(p => {
      const scene = Object.values(p).join(" ");
      if (/\bhome\b/iu.test(scene)) return "private home viewing";
      if (/\b(?:cinema|movie theat(?:er|re))\b/iu.test(scene)) return "a shared public screening";
    });
    if (pair.every(Boolean) && pair[0] !== pair[1]) return pair.join(" vs ");
  }
  return "";
}

// A legacy vision model may still return only a description of the scenes.
// Keep the observation fields, but don't elevate such a sentence into a key.
export function suggestedComparison(result: { comparison?: z.infer<typeof comparisonSchema>; differences?: string }, plan = "") {
  const c = result.comparison;
  if (c) {
    if (!c.axis || !c.first || !c.second || c.first.toLowerCase() === c.second.toLowerCase()) return "";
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
    return "Если речь о самостоятельной и совместной работе, покажи, как выбранный способ влияет на темп работы и обмен идеями. Место можно уточнить в описании фото.";
  }
}
