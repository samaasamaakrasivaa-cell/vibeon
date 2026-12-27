// Private calibration only (§12). Intentionally outside src and all grade/publication contracts.
export const axes = {
  writing38: ["W1","W2","W3","W4","W5"],
  speaking4: ["S1","S2","S3","S4","S5"],
} as const;
type Axis = typeof axes[keyof typeof axes][number];
type Observation = { points:0|1|2; evidence:string; rationale:string };
export function calibrate(profile:keyof typeof axes, observations:Partial<Record<Axis,Observation>>) {
  const criteria = axes[profile];
  if (Object.keys(observations).some(k=>!criteria.some(c=>c===k))) throw Error("Unexpected assessment axis");
  const rows=criteria.map(id=>{
    const item=observations[id];
    if (!item || !item.evidence.trim() || !item.rationale.trim()) return {id,points:null,color:"grey"};
    if (![0,1,2].includes(item.points)) throw Error("Unsupported pilot grade");
    return {id,...item,color:["red","amber","green"][item.points]};
  });
  return {profile,rows,total:rows.some(r=>r.points==null)?null:rows.reduce((sum,r)=>sum+(r.points??0),0)};
}
