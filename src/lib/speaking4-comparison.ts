import { z } from "zod";

// Both vision routes use this instruction. The external service receives only
// the approved worksheet images. Context added by the browser stays local.
export const comparisonInstruction = [
  "Observation: fill photos with visible facts only. Keep the two scenes separate.",
  "Generalisation: use the project and the objects and audience of advantages and disadvantages in plan points 2 and 3.",
  "Identify one shared dimension of the two ways of doing that activity. In comparison give a short axis and two parallel neutral noun phrases.",
  "For example, for exploring nature alone vs in a group, compare independent investigation with collaborative investigation, if supported.",
  "Alternatively compare the scale of phenomena studied. For films, a shared public screening and private home entertainment can be contrasted.",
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
