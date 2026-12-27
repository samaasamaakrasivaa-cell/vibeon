// Master Assessment v1.3, §§ 06–07. Inputs are teacher-approved facts, never model scores.
export const master = "v1.3" as const;
export type Exact = {numerator:number; denominator:number};
export type Quality = { organisation?: number; pronunciation?: number; offTopic?: boolean;
  opportunities?: Record<string, number> };
export type MasterTask = { profile?: typeof master; weights?: number[] };
export type RequirementFact = { status: "met" | "partial" | "missing"; max: number; deduction: number };

function allocate(numerators: number[], divisor: number, exactTarget?: number) {
  const values = numerators.map(n => Math.floor(n / divisor));
  const order = numerators.map((n,i) => ({ i, remainder: n % divisor }))
    .sort((a,b) => b.remainder - a.remainder || (exactTarget == null ? a.i - b.i : b.i - a.i));
  const target = exactTarget ?? Math.round(numerators.reduce((a,b) => a+b, 0) / divisor);
  for (const { i } of order.slice(0, target - values.reduce((a,b) => a+b, 0))) values[i]++;
  return values;
}

// Keep the original integer weights, not a row's previously rounded display maximum.
// Allocate earned and lost cents separately so all displayed rows sum to 10.
export function contentScore<T extends RequirementFact>(rows: T[], weights: number[]) {
  const total = weights.reduce((s,n) => s+n,0);
  if (!total || rows.length !== weights.length || weights.some(n => !Number.isSafeInteger(n) || n <= 0))
    throw new Error("Invalid requirement weights");
  const parts = rows.map((r,i) => weights[i] * (r.status === "met" ? 2 : r.status === "partial" ? 1 : 0));
  const earned = allocate(parts.map(n => n * 500),total);
  const lost = allocate(parts.map((n,i) => (2 * weights[i]-n) * 500),total,1000-earned.reduce((a,b)=>a+b,0));
  return { score: earned.reduce((a,b)=>a+b,0)/100,
    requirements: rows.map((r,i) => ({ ...r, max:(earned[i]+lost[i])/100, deduction:lost[i]/100 })),
    exact: { numerator:parts.reduce((a,b)=>a+b,0)*5, denominator:total } };
}

type Entry = { category: string; index: number; decision?: string; repeatOf?: number; deduction:number; rate:number };
export function masterQuality(entries: Entry[], quality: Quality, speech: boolean, content: number) {
  const weight = speech ? 3 : 4;
  let grammar = 5, vocabulary = 5, count = 0, capped = false;
  const groups: { index:number; occurrences:number; opportunities?:number; systematic:boolean; uncertain:boolean }[] = [];
  for (const e of entries) {
    e.rate = 0;
    e.deduction = 0;
    if (quality.offTopic || e.decision !== "count" || e.repeatOf !== undefined || !["grammar","vocabulary","collocation"].includes(e.category)) continue;
    const occurrences = 1 + entries.filter(x => x.repeatOf === e.index && x.decision === "count").length;
    const opportunities = quality.opportunities?.[e.index];
    const uncertain = occurrences >= 3 && (!opportunities || opportunities < occurrences);
    const systematic = !uncertain && occurrences >= 3 && occurrences * 2 >= opportunities!;
    groups.push({ index:e.index, occurrences, opportunities, systematic, uncertain });
    const available = e.category === "grammar" ? grammar : vocabulary;
    const delta = systematic ? 1 : 0.5;
    const applied = Math.min(delta,available);
    if (available < delta) capped = true;
    if (e.category === "grammar") grammar -= applied;
    else vocabulary -= applied;
    e.deduction = applied * weight / 5;
    count++;
  }
  const { organisation, pronunciation, offTopic } = quality;
  const pending = organisation == null || (speech && pronunciation == null) ||
    groups.some(g => g.uncertain && (entries.find(e => e.index === g.index)?.category === "grammar" ? grammar : vocabulary) > 0);
  const earned = ((grammar + vocabulary) * weight + 2 * (organisation ?? 0) + (speech ? 2 * (pronunciation ?? 0) : 0)) / 5;
  const assessment = { grammar, vocabulary, organisation, pronunciation: speech ? pronunciation : undefined,
    weight, earned: offTopic ? 0 : earned, offTopic: !!offTopic };
  return { assessment, groups, count, capped, unresolved: !offTopic && pending,
    score: offTopic ? 0 : Math.round((earned+content)*100)/100,
    deduction: offTopic ? 0 : (10-grammar-vocabulary)*weight/5 };
}

type Row = { exact?:Exact; manual?:boolean; graded:boolean; type:string; score:number|null; max:number; id:string; assessmentVersion?:string };
export const productive = (row: Pick<Row,"type"|"manual">) => row.manual !== false && ["essay","open","record"].includes(row.type);
type Ratio = { n: bigint; d: bigint };
const gcd = (a:bigint,b:bigint):bigint => b ? gcd(b,a%b) : a;
function average(ratios:Ratio[]):Ratio {
  const sum = ratios.reduce((a,b) => {
    const n=a.n*b.d+b.n*a.d, d=a.d*b.d, factor=gcd(n,d);
    return { n:n/factor, d:d/factor };
  },{n:0n,d:1n});
  return {n:sum.n,d:sum.d*BigInt(ratios.length)};
}
const cents = (n:number) => BigInt(Math.round(n*100));
function rate({n,d}:Ratio) {
  // Display precision is separate from the exact pass decision. Keep a threshold-side indicator.
  return Number(n*1000000000000n/d)/1e10;
}
export function splitResult(rows: Row[]) {
  const graded=rows.filter(r=>r.graded);
  if (!graded.some(r=>r.assessmentVersion===master)) return;
  const theory=graded.filter(r=>!productive(r)), tasks=graded.filter(productive);
  const theoryTotal=theory.reduce((v,r)=>v+cents(r.max),0n);
  const theoryScore=theory.reduce((v,r)=>v+cents(r.score??0),0n);
  const a=theoryTotal && theory.every(r=>r.score!==null) ? { n:theoryScore,d:theoryTotal } : null;
  const b=tasks.length && tasks.every(r=>r.score!==null && r.max>0) ?
    average(tasks.map(r=>r.exact ? {n:BigInt(r.exact.numerator)*100n,d:BigInt(r.exact.denominator)*cents(r.max)} :
      {n:cents(r.score!),d:cents(r.max)})) : null;
  const parts=[a,b].filter((p):p is Ratio=>p!==null);
  const result=parts.length && (!theory.length || a) && (!tasks.length || b) ? average(parts) : undefined;
  return { theory: a ? {score:Number(theoryScore)/100,max:Number(theoryTotal)/100, percent:rate(a)} : null,
    practice:b?rate(b):null, percent:result?rate(result):null,
    ratio:result?{n:String(result.n),d:String(result.d)}:null };
}
export type SplitResult = NonNullable<ReturnType<typeof splitResult>>;
export function passed(result:SplitResult,threshold:number) {
  if (!result.ratio) return null;
  const {n,d}=result.ratio;
  return BigInt(n)*10000n >= BigInt(d)*cents(threshold) ? "passed" as const : "retake" as const;
}
