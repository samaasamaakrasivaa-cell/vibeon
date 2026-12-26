import assert from "node:assert/strict";
import { frozenCheckpoint, newAssessmentVersion, readOnlyAssessment } from "../src/lib/assessment-profiles";
import { snapshot, summary } from "../src/lib/checkpoints/data";
import { checkpointResult, type Definition } from "../src/lib/checkpoints/definition";
import { finalHint } from "../src/lib/placement/engine";
import { ege38Language } from "../src/lib/ege-writing-38";

const profiles = ["checkpoints","placement","lessons","writing38","speaking4"] as const;
const key = (name:string) => "ASSESSMENT_" + name.toUpperCase();
// No app server or live database. Scope flag changes to this test process.
const prior = new Map(profiles.map(p => [key(p), process.env[key(p)]]));
try {
  for (const profile of profiles) delete process.env[key(profile)];
  for (const profile of profiles) {
    assert.equal(newAssessmentVersion(profile), undefined);
    process.env[key(profile)] = "true";
    assert.equal(newAssessmentVersion(profile), undefined);
    process.env[key(profile)] = "v1.3";
    assert.deepEqual(profiles.filter(p=>newAssessmentVersion(p)),[profile]);
    assert(!readOnlyAssessment(profile,"v1.3"));
    delete process.env[key(profile)];
    assert(readOnlyAssessment(profile,"v1.3"));
    assert(readOnlyAssessment(profile,"vNext"));
    assert(!readOnlyAssessment(profile,undefined));
  }
  const definition: Definition = {title:"Synthetic", level:"B2",version:1, stages:[{title:"Quiz", hints:false, graded:true, tasks:[
    {type:"test-multi",title:"",content:"1\nA*\nB\nC*\nD"}, {type:"essay",title:"",content:"Write."}
  ]}]};
  const answers={"0:0:0":{value:"[2]",unknown:false},"0:1:0":{value:"Draft",unknown:false}};
  const legacy = checkpointResult(definition,answers);
  assert(!legacy.split);
  assert.equal(legacy.rows[1].max,1);
  process.env.ASSESSMENT_CHECKPOINTS="v1.3";
  const next = {...definition,assessmentVersion:newAssessmentVersion("checkpoints")};
  const marks={"0:1:0":{score:10,max:20}};
  const graded=checkpointResult(next,answers,marks);
  assert.equal(graded.split?.percent,75);
  const bytes = JSON.stringify({definition:next,topic:"Quiz",marks,scores:summary(graded)});
  delete process.env.ASSESSMENT_CHECKPOINTS;
  const stored=snapshot(JSON.parse(bytes));
  assert(stored && frozenCheckpoint(stored));
  assert.deepEqual(summary(checkpointResult(stored.definition,answers,stored.marks)),JSON.parse(bytes).scores);
  assert.deepEqual(checkpointResult(definition,answers),legacy);
  assert.equal(finalHint([3,null,5],false),3);
  assert.equal(finalHint([3,null,5],true),null);
  assert(ege38Language(0,0,4,1,undefined,false).ambiguity);
  assert(!ege38Language(0,0,4,1,undefined,true).ambiguity);
  console.log("PASS: independent switches, frozen versioned snapshot, legacy reader, unchanged split and placement.");
} finally {
  for (const [k,v] of prior) if (v===undefined) delete process.env[k]; else process.env[k]=v;
}
