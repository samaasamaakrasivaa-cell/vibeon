import assert from "node:assert/strict";
import { master, contentScore, masterQuality, passed, splitResult } from "../src/lib/checkpoints/master";
import { questionScore } from "../src/lib/checkpoints/multiple-choice";
import { checkpointResult, studentCards, type Definition } from "../src/lib/checkpoints/definition";
import { keepCurrent, historyAttempt, interimAnswers, type Revision } from "../src/lib/checkpoints/revisions";
import { step5 } from "../src/lib/placement/rubric";
import { finalHint } from "../src/lib/placement/engine";
import { ege38Language, ege38Volume, sourceComparison } from "../src/lib/ege-writing-38";
import { pronunciationForecast, manualLanguageLimit } from "../src/lib/speaking4-review";

for(const base of [0,2,4,6,8]) for(let i=0;i<1296;i++){
  const xs=[1,6,36,216].map(n=>Math.floor(i/n)%6);
  const sum=xs.reduce((a,b)=>a+b,0);
  const expected=Math.min(8,base+[-4,-3,-2,-1,0,1][Number(sum>=5)+Number(sum>=9)+Number(sum>=13)+Number(sum>=17)+Number(sum===20)]);
  for (const writing of [true,false]) assert.equal(step5(xs,base,writing?xs[0]:undefined),
    Math.max(0,writing&&xs[0]<3 ? Math.min(expected,base-2) : expected));
}
assert.equal(step5([1,2,3],2),null);
assert.equal(step5([2.5,2,3,4],2),null);
assert.equal(finalHint([3,5,7,8,2,1]),3);
assert.equal(finalHint([3,5,null,8,2,1]),null);
for(const n of [179,180,275,276]){
  const body="Word. ".repeat(n);
  assert.equal(ege38Volume(body).evaluatedWords,n<180?0:n>275?250:n);
  assert.equal(ege38Volume("A title\n\n"+body,[],true).words,n);
}
for(let s=0;s<7;s++) for(let p=0;p<7;p++){
  const r=ege38Language(0,0,s,p);
  assert.equal(r.k5,s>4||p>4?0:s<=1&&p<=1?2:1);
  assert.equal(!!r.ambiguity,s<=4&&p<=4&&s+p>=5&&!(s===4&&p===1));
}
for(const [words,end,sourceIntervals,whole,part,conflict,zero] of [
  [200,200,"1–40,21–60",60,60,false,false],[200,200,"1-61",61,61,false,true],
  [280,250,"1-70,242-260",89,70,true,false],[280,250,"1-80",80,80,true,false],
  [280,250,"1-70,241-260",90,80,false,true],
] as const) {
  const d={publication:"Test",sourceIntervals};
  assert.deepEqual(sourceComparison(words,end,d),{whole,part,conflict,zero,valid:!conflict});
  if(conflict) for(const matchDecision of ["count","zero"] as const)
    assert.equal(sourceComparison(words,end,{...d,matchDecision}).zero,matchDecision==="zero");
}
assert.equal(sourceComparison(200,200,{sourceIntervals:"1-201",publication:"Test"}).valid,false);
assert.match(pronunciationForecast(9,4,3),/5 ошибок.*2 грубых/);
for(const cap of [undefined,0,1,2,3] as const)
  assert.equal(4+1+manualLanguageLimit({lg:{total:4,gross:0},qualityCap:3,phonetics:null,phoneticsCap:cap}),cap==null?7:Math.min(7,5+cap));
const options=["A","B","C","D"], keys=["A","C"];
for (const [mode,expected] of [["one",[2,0,0,0,0]],["partial",[1,0,2,1,0]],["exact",[0,0,2,0,0]]] as const)
  assert.deepEqual(["[0]","[0,1]","[0,2]","[0,1,2]","[0,1,2,3]"].map(v=>questionScore(mode,v,options,keys)),expected);
assert.throws(()=>questionScore("partial","[1,1]",options,keys));
const definition:Definition={version:1,level:"B2",title:"Test",assessmentVersion:master, stages:[{title:"Quiz",hints:false,graded:true,tasks:[
  {type:"test-multi",title:"",content:"1\nA*\nB\nC*\nD"},{type:"essay",title:"",content:"Write."}
]}]};
assert.equal(studentCards(definition)[0].choiceMode,"one");
const result=checkpointResult(definition,{"0:0:0":{value:"[2]",unknown:false},"0:1:0":{value:"Response",unknown:false}});
assert.equal(result.rows[0].score,2);
assert.equal(result.rows[1].max,20);
assert.equal(result.split?.percent,null);
for(let n=1;n<=16;n++) for(let t=0;t<100;t++){
  const rows=Array.from({length:n},(_,i)=>({status:(["met","partial","missing"] as const)[(i+t)%3],max:1,deduction:0}));
  const score=contentScore(rows,rows.map((_,i)=>1+(i*t)%17));
  assert.equal(score.requirements.reduce((v,r)=>v+Math.round(r.max*100),0),1000);
  assert.equal(score.requirements.reduce((v,r)=>v+Math.round((r.max-r.deduction)*100),0),Math.round(score.score*100));
}
assert.equal(contentScore(Array(3).fill({status:"partial"}),[1,1,1]).score,5);
const group=(n:number,index=0,category="grammar")=>Array.from({length:n},(_,i)=>({index:index+i,category,decision:"count",repeatOf:i?index:undefined,rate:0,deduction:0}));
const facts=[...group(4),...group(3,4),...group(1,7),...group(2,8),...group(1,10,"vocabulary"),...group(1,11,"collocation"),...group(1,12,"vocabulary")];
const q=masterQuality(facts,{organisation:4.5,opportunities:{0:5,4:8}},false,9);
assert.equal(q.score,15.6);
assert.equal(q.assessment.grammar,2.5);
assert.equal(q.assessment.vocabulary,3.5);
assert.equal(masterQuality(group(3),{organisation:5},false,10).unresolved,true);
for(const n of [6,7]) assert.equal(masterQuality(group(3),{organisation:5,opportunities:{0:n}},false,10).assessment.grammar,n===6?4:4.5);
assert.equal(masterQuality([],{organisation:0},false,0).score,8);
assert.equal(masterQuality([],{offTopic:true},false,0).score,0);
assert.equal(masterQuality([],{organisation:5},true,10).unresolved,true);
const row=(type:string,score:number,max=20)=>({type,score,max,id:type,graded:true,assessmentVersion:master});
for(const score of [10,14]){
  const s=splitResult([row("test",45,50),row("essay",16),row("record",score)])!;
  assert.equal(s.percent,score===10?77.5:82.5);
  assert.equal(passed(s,s.percent!),"passed");
  assert.equal(passed(s,s.percent!+0.01),"retake");
}
assert.equal(passed(splitResult([row("test",2,3)])!,66.67),"retake");
const revision:Revision={id:"r",requestedAt:"",message:"",phase:"published",mode:"best",initiator:"student",
  mark:{max:20,score:14},answer:{value:"A",unknown:false},submission:{value:"B",unknown:false}};
for(const score of [13,14,15]){
  assert.equal(keepCurrent(revision,{score,max:20}),score<=14);
  assert.equal(keepCurrent({...revision,mode:"latest"},{score,max:20}),false);
}
assert.equal(keepCurrent(revision,{score:10,max:10}),null);
revision.retained={mark:{max:20,score:13}};
assert.equal(historyAttempt(revision).answer?.value,"B");
assert.equal(interimAnswers({interim:{version:"i",attempts:{k:"r"},feedback:{},marks:{}},revisions:{k:[revision]}},{}).k.value,"A");
console.log("Master v1.3: 12960 Placement cases, 1600 allocations, source spans, K5, speaking, groups, retakes, thresholds and choice modes passed.");

import { calibrate,axes } from "./master-calibration";
import { checkpointTaskReview, checkpointRecommendationBreakdown, defaultGrammar } from "../src/lib/checkpoints/language";
import { exactRecommendation } from "../src/lib/checkpoints/revisions";
for (const profile of ["writing38","speaking4"] as const) {
  for (let i=0;i<243;i++) {
    const values=axes[profile].map((_,j)=>Math.floor(i/3**j)%3);
    const observations=Object.fromEntries(axes[profile].map((axis,j)=>[axis,{points:values[j],evidence:"verified",rationale:"test vector"}]));
    assert.equal(calibrate(profile,observations).total,values.reduce((sum,n)=>sum+n,0));
    delete observations[axes[profile][0]];
    assert.equal(calibrate(profile,observations).total,null);
  }
}
const source="It appear to work.";
const edit={part:0,original:"It appear",corrected:"It appears",kind:"error",category:"grammar",criterion:"grammar",start:0,end:9,explanation:"Agreement"} as const;
const task=checkpointTaskReview({requirements:[
  {instruction:"Explain",status:"met",max:1,deduction:0,explanation:"Yes",evidence:source},
  {instruction:"Justify",status:"missing",max:2,deduction:2,explanation:"Missing",evidence:""},
]}, "Explain. Justify.",source,20,master)!;
const pol={...defaultGrammar,quality:{organisation:5}};
const duplicate={...edit,category:"collocation"} as const;
for(const draft of [[edit,duplicate],[duplicate,edit]]){
  const review=checkpointRecommendationBreakdown(task,draft,source,pol);
  assert.equal(review.count,1);
  assert.equal(review.assessment?.grammar,4.5);
  assert.equal(review.score,12.93);
  const exact=exactRecommendation({max:20,score:12.93},{confirmed:true,draft,grammar:pol,taskReview:task},{value:source});
  assert.ok(exact);
  assert.equal(passed(splitResult([{...row("essay",12.93),exact}])!,64.66),"passed");
  assert.equal(passed(splitResult([row("essay",12.93)])!,64.66),"retake");
}
console.log("Passed: retake precision, duplicate permutation, 486 calibration-only totals and missing evidence.");

import { replaceChoiceKey } from "../src/lib/checkpoints/key-revision";
const keyed:Definition={version:1,level:"B2",title:"Keys",assessmentVersion:master,stages:[{
  title:"Keys",hints:false,graded:true,tasks:[
    {type:"test",title:"Choose",content:"*Context*\n\nQuestion\nA*\nB\n\nNext\nC*\nD"},
    {type:"test-multi",title:"Choose",choiceMode:"partial",content:"1\nA*\nB\nC*\nD"}
  ]
}]};
const attempts={"0:0:0":{value:"B",unknown:false},"0:0:1":{value:"C",unknown:false},"0:1:0":{value:"[1,2]",unknown:false}};
const amended=replaceChoiceKey(keyed,"0:0:0",[1],"test explanation")!;
const amendedMulti=replaceChoiceKey(amended,"0:1:0",[1,2],"additional explanation")!;
assert.equal(checkpointResult(keyed,attempts).correct,1);
assert.equal(checkpointResult(amended,attempts).correct,2);
assert.equal(checkpointResult(amendedMulti,attempts).correct,4);
assert.equal(replaceChoiceKey(keyed,"0:0:0",[1,2],"invalid"),undefined);
assert.equal(replaceChoiceKey(keyed,"0:1:0",[3,3],"invalid"),undefined);
assert.equal(checkpointResult(keyed,attempts,{"0:1:0":true}).correct,3);
assert.deepEqual(studentCards(amendedMulti),studentCards(keyed));
console.log("Passed: stable order, unchanged original and maximum, single/multi key replacement, manual credit.");
