import { z } from "zod";
import { approach, comparisonGuide, suggestionSubject, locationIsSubject, type ComparisonGuide } from "./speaking4-comparison";

const phrase = z.string().trim().min(1).max(170);
const pair = z.tuple([phrase, phrase]);
const option = z.object({
  axis: phrase, first: phrase, second: phrase, statement: z.string().trim().min(1).max(500),
  pros: pair, cons: pair,
}).strict();
// A teacher may explicitly choose a hypothetical interpretation after checking
// the original photos. The model cannot set this private field in its response.
const savedOption = option.extend({ subject: z.string().trim().min(1).max(500).optional(), teacherSubject: z.string().trim().min(1).max(500).optional() });
export const comparisonOptionsSchema = z.array(savedOption).max(3);
// A bad suggestion must never hide valid photo descriptions.
export const visionOptionsSchema = z.array(option.nullable().catch(null))
  .transform(items => items.filter(item => item !== null).slice(0, 3)).optional().catch(undefined);

export type ComparisonOption = z.infer<typeof savedOption>;
type Scene = Parameters<typeof comparisonGuide>[1][number];
type Choice = { teacherIdea?: true; guide: ComparisonGuide; pros: string[]; cons: string[] };

// Short plans can omit the subject. Remember it independently of the active guide.
export function withOptionSubjects(options: ComparisonOption[] | undefined, subject?: string) {
  return (options ?? []).map(o => o.subject || o.teacherSubject || !subject?.trim() ? o : { ...o, subject: subject.trim() });
}

// Refreshing ordinary suggestions must not detach the arguments of the
// teacher's selected contrast. Reserve one slot for it, even on an axis clash.
export function refreshedOptions(previous: ComparisonOption[] | undefined, incoming: ComparisonOption[], activeAxis: string) {
  const personal = previous?.filter(item => item.teacherSubject);
  const keep = personal?.find(item => item.axis === activeAxis) ?? personal?.[0];
  if (!keep) return incoming;
  return [keep, ...incoming.filter(item => item.axis.toLowerCase() !== keep.axis.toLowerCase())].slice(0, 3);
}

export function comparisonChoices(plan: string, photos: Scene[], options: ComparisonOption[] = [], fallback = "", includeLocal = true) {
  const shared = suggestionSubject(plan);
  const subject = shared || options.find(o => !o.teacherSubject && o.subject)?.subject || options[0]?.teacherSubject && options[0].subject || fallback.trim() || options.find(o => o.teacherSubject)?.teacherSubject || "";
  const choices: Choice[] = [];
  if (!subject || subject.length > 500 || photos.length !== 2 || photos.some(p => !p.who.trim() || !p.action.trim())) return choices;
  const seen = new Set<string>();
  const scenes = photos.map(p => [p.who, p.action, p.details, p.place].join(" "));
  const methods = photos.map(approach);
  const scope = /\b(?:explor\w*|investigat\w*|studying|research\w*|observ\w*)\b/iu.test(subject) && !locationIsSubject(subject);
  function add(item: ComparisonOption, reverse = false) {
    const { axis, first, second, statement, pros, cons } = item;
    const focus = shared || item.teacherSubject || item.subject || subject;
    const guide = comparisonGuide("", photos, "", { subject: focus, axis, first, second, statement }, !!item.teacherSubject);
    // Do not attach the model's pros and cons to a repaired or unrelated pair.
    if (guide.categories !== first + " vs " + second || guide.statement !== statement) return;
    const axisKey = axis.toLowerCase();
    const pairKey = guide.categories.toLowerCase();
    const family = /\b(?:teacher[- ](?:guided|led)|self[- ]directed)\b/u.test(pairKey) ? "autonomy" :
      /\b(?:individual|alone|solo)\b/u.test(pairKey) && /\b(?:group|collaborative|team)\b/u.test(pairKey) ? "participation" :
      /\b(?:microscopic|microscale)\b/u.test(pairKey) && /\b(?:distant|remote|macroscopic)\b/u.test(pairKey) ? "scale" : pairKey;
    if (seen.has(axisKey) || seen.has(family)) return;
    seen.add(axisKey);
    seen.add(family);
    choices.push({ ...(item.teacherSubject && { teacherIdea: true }), guide, pros: reverse ? [...pros].reverse() : pros, cons: reverse ? [...cons].reverse() : cons });
  }
  for (const item of options) add(item);
  if (!includeLocal) return choices;

  // Local recovery for earlier confirmations. Keep the alternatives independent
  // of the learner's response and respect photo order, including for examples.
  const local = (index: number, axis: string, a: string, b: string, pros: [string, string], cons: [string, string]) => {
    const [first, second] = index === 0 ? [a, b] : [b, a];
    add({ axis, first, second, pros, cons, statement:
      "The first photo illustrates " + first + ", whereas the second illustrates " + second + "." }, index === 1);
  };
  const solo = methods.indexOf("independent");
  const object = subject.match(/^(?:ways?|methods?|forms?|types?) of (\w+ing\b.{0,112})$/iu)?.[1];
  if (object && !locationIsSubject(subject) && solo >= 0 && methods[1 - solo] && methods[1 - solo] !== "independent") {
    if (methods.includes("teacher-guided")) {
      local(solo, "Degree of learner autonomy", "a self-directed way of " + object, "a teacher-guided way of " + object,
        ["Choose your own approach", "Get feedback as you work"], ["Harder to spot your own mistakes", "Less freedom to choose your method"]);
    }
    if (!methods.includes("teacher-guided") || /\b(?:students|pupils|group|children)\b/iu.test(photos[1 - solo].who)) {
      local(solo, "Individual or group participation", "an individual way of " + object, "a group-based way of " + object,
        ["Work at your own pace", "Exchange ideas with others"], ["Organise everything yourself", "Other participants can distract you"]);
    }
  }
  const far = scenes.findIndex(s => /\btelescopes?\b|телескоп/iu.test(s));
  if (scope && far >= 0 && /\bmicroscopes?\b|микроскоп/iu.test(scenes[1 - far])) {
    local(far, "Scale of observation", "the study of distant objects", "the study of microscopic structures",
      ["Observe distant objects without travelling to them", "See details invisible to the naked eye"],
      ["Clouds may block observations of the sky", "Preparing a sample can alter its structure"]);
  }
  if (/\b(?:films?|movies?)\b/iu.test(subject)) {
    const home = scenes.findIndex(s => /\bhome\b/iu.test(s));
    if (home >= 0 && /\b(?:cinema|movie theat(?:er|re))\b/iu.test(scenes[1 - home])) {
      local(home, "Social setting of the viewing experience", "private home viewing", "a shared public screening",
        ["Choose who watches with you", "Enjoy the audience’s reactions"], ["Miss the atmosphere of a crowd", "Other viewers may disturb you"]);
      local(home, "Control over viewing time", "a flexible viewing schedule at home", "a fixed cinema screening",
        ["Pause when necessary", "Plan around a known finishing time"], ["Interruptions may break concentration", "Late arrivals may miss the beginning"]);
    }
  }
  return choices.slice(0, 3);
}
