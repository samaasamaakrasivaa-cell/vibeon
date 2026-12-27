import { parse, splitTestContent } from "../tasks/parse";
import { sentenceOrder } from "./sentence";

export const multipleChoiceRescoreEnabled = true;
export const multipleChoiceScoringModes = ["per-option", "any-correct"] as const;
export type MultipleChoiceScoringMode = typeof multipleChoiceScoringModes[number];

export const multipleChoiceInstruction = "Choose all grammatically correct sentences. Some sets have more than one correct answer.";

const setHeading = /^(?:set\s+|набор\s+)?\d+[.):]?$/i;
const markedOption = (line: string) => /[*✓]$/.test(line);

function optionSets(content: string) {
  return splitTestContent(content).blocks.map(block =>
    block.length === 5 && setHeading.test(block[0]) ? block.slice(1) : block);
}

export function isMultipleChoice(content: string) {
  // In the legacy format the first line is a question, which may end in * or ✓.
  // When the remaining lines have only one key, multi: true disambiguates.
  return splitTestContent(content).blocks.some(block => block.slice(1).filter(markedOption).length > 1);
}

export function multipleChoiceSets(content: string) {
  return optionSets(content).map((lines, index) => {
    const parsed = parse("test", [String(index + 1), ...lines].join("\n"));
    if (parsed.kind !== "test") throw new Error("Expected test options");
    const { options, correct } = parsed.qs[0];
    return { question: String(index + 1), options, accepted: correct.map(i => options[i]),
      marked: lines.some(markedOption) };
  });
}

export function multipleChoiceScores(value: string, options: string[], accepted: string[]): Record<MultipleChoiceScoringMode, number> {
  const selected = sentenceOrder(value, options.length) ?? [];
  const correct = selected.filter(index => accepted.includes(options[index])).length;
  return {
    "per-option": selected.length === options.length && accepted.length < options.length
      ? 0 : Math.max(0, correct - (selected.length - correct)),
    "any-correct": accepted.length > 1 && correct > 0 ? accepted.length : 0,
  };
}

export const questionModes = ["one", "partial", "exact"] as const;
export type QuestionMode = typeof questionModes[number];
export const choicePrompt = {
  one: "Choose one correct answer.",
  partial: "Choose all correct answers. Each incorrect choice cancels one correct choice. Selecting every option scores zero if any option is incorrect.",
  exact: "Choose all correct answers. Only the exact set earns credit.",
};
export function questionScore(mode:QuestionMode, value:string, options:string[], accepted:string[]) {
  const selected = sentenceOrder(value,options.length);
  if (!selected || !accepted.length || new Set(accepted).size !== accepted.length ||
      new Set(options).size !== options.length || accepted.some(key=>!options.includes(key))) throw new Error("Invalid question or answers");
  const correct = selected.filter(index => accepted.includes(options[index])).length;
  if (mode==="one") return selected.length===1 && correct===1 ? accepted.length : 0;
  if (mode==="exact") return selected.length===accepted.length && correct===accepted.length ? accepted.length : 0;
  return multipleChoiceScores(value,options,accepted)["per-option"];
}
