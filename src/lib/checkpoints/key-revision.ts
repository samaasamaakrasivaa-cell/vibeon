import { splitTestContent } from "../tasks/parse";
import { itemsForTask, validateDefinition, type Definition } from "./definition";

// Key-only revisions must not alter option order or reinterpret a stored student answer.
export function replaceChoiceKey(definition:Definition,key:string,accepted:number[],explanation:string) {
  const [stage,card,item]=key.split(":").map(Number);
  const copy=structuredClone(definition);
  const task=copy.stages[stage]?.tasks[card];
  if (!task || !["test","test-multi"].includes(task.type)) return;
  const before=itemsForTask(task);
  const old=before[item];
  if (!old?.options || new Set(accepted).size!==accepted.length ||
    accepted.length!==old.accepted?.length || !accepted.every(n=>Number.isInteger(n) && n>=0 && n<old.options!.length)) return;
  const {blocks,context}=splitTestContent(task.content);
  const skip=blocks[item].length-old.options.length;
  blocks[item]=blocks[item].map((line,i)=>i<skip?line:line.replace(/[*✓]$/,"")+(accepted.includes(i-skip)?"*":""));
  task.content=[...(context?["*"+context+"*"]:[]),...blocks.map(b=>b.join("\n"))].join("\n\n");
  task.explanations=before.map((_,i)=>i===item?explanation:task.explanations?.[i]??null);
  const after=itemsForTask(task);
  if (before.length!==after.length || before.some((b,i)=>b.question!==after[i].question ||
    JSON.stringify(b.options)!==JSON.stringify(after[i].options)) ||
    !accepted.every(n=>after[item].accepted?.includes(old.options![n]))) return;
  return validateDefinition(copy);
}
