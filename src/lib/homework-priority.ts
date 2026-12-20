import type { StepInfo } from "./homework-progress";

export const priorities = ["essential","recommended","extra"] as const;
export type Priority = typeof priorities[number];
export function isPriority(value: unknown): value is Priority {
  return priorities.some(p => p === value);
}
export function priorityLabel(p:Priority, en:boolean) {
  return (en ? {essential:"Essential",recommended:"Recommended",extra:"Extra practice"} :
    {essential:"Обязательно",recommended:"Рекомендуется",extra:"Дополнительно"})[p];
}
export const priorityKey = "homeworkPrioritiesV1";
type Change = { priority:Priority; at:number; batch:string; version:number; due:number|null };
export type PriorityState = Pick<Change,"priority"|"version"> & Partial<Pick<Change,"at"|"due">>;
export function changes(live:unknown) {
  return (live as Record<string,Record<string,Change[]>> | null)?.[priorityKey] ?? {};
}
export function priorityState(live:unknown, id:string, generation:number): PriorityState {
  const last = changes(live)[id+":"+generation]?.at(-1);
  return last && isPriority(last.priority) ? {priority:last.priority,version:last.version,at:last.at,due:last.due} :
    {priority:"essential",version:0};
}
export function appendPriority(live:unknown,id:string,generation:number,batch:string,priority:Priority,due:Date|null,at:number) {
  const all=changes(live), key=id+":"+generation;
  const entry:Change={priority,batch,at,version:priorityState(live,id,generation).version+1,
    due:priority==="essential" && due && +due>at ? +due : null};
  return {...all,[key]:[...(all[key]??[]),entry]};
}
export const required = (s:Pick<StepInfo,"priority">) => !s.priority || s.priority==="essential";
export function priorityProgress(steps:StepInfo[]) {
  function count(items:StepInfo[]) {
    const blocked=items.filter(s=>s.phase==="blocked").length;
    const valid=items.filter(s=>s.phase!=="material" && s.phase!=="blocked");
    const done=valid.filter(s=>s.phase==="completed").length;
    return {total:valid.length,done,remaining:valid.length-done,blocked};
  }
  const essential=count(steps.filter(required));
  const optional=count(steps.filter(s=>!required(s)));
  return {essential, optional, recommended:count(steps.filter(s=>s.priority==="recommended")),
    extra:count(steps.filter(s=>s.priority==="extra")), remainingAll:essential.remaining+optional.remaining,
    essentialReady:essential.total>0 && !essential.remaining && !essential.blocked,
    skipped:steps.reduce((n,s)=>n+(s.skipped??0),0),
    readyToCheck:steps.filter(s=>s.phase==="readyToCheck").length};
}
export function optionalLabel(step:StepInfo,en:boolean) {
  const title=priorityLabel(step.priority??"extra",en);
  if(step.phase==="revision")return title+(en?" · Feedback available":" · Есть замечания учителя");
  if(step.phase==="readyToCheck")return title+(en?" · Check answers":" · Можно проверить ответы");
  if(step.phase==="ready")return title+(en?" · Draft saved":" · Черновик сохранён");
  return title;
}
export function skipLabel(n:number,en:boolean) {
  return en ? "Checked · Skipped "+n : "Проверено · пропущено "+n;
}
export function lockedFormat(options:unknown, category?:string|null) {
  const o=(options??{}) as Record<string,unknown>;
  return category==="exams" || category==="ege_oge" || !!(o.checkpointAudio || o.checkpoint || o.placement ||
    o.fixedVolume || o.exam || o.ege38 || o.speaking4);
}
