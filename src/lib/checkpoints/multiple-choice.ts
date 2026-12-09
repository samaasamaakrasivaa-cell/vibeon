import { parse, splitTestContent } from "../tasks/parse";
import { sentenceOrder } from "./sentence";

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

export function scoreMultipleChoice(value: string, options: string[], accepted: string[]) {
  const selected = sentenceOrder(value, options.length) ?? [];
  if (selected.length === options.length && accepted.length < options.length) return 0;
  return Math.max(0, selected.reduce((sum, index) => sum + (accepted.includes(options[index]) ? 1 : -1), 0));
}
