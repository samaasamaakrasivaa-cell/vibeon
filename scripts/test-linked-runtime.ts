import assert from "node:assert/strict";
import { changeLinkedPolicy, linkedPolicy } from "../src/lib/linked-runtime";

let row: {value: {version:string; enabled:boolean}} | undefined;
const db = { aiCache: {
  findUnique: async () => row,
  createMany: async ({data}: {data: NonNullable<typeof row>[]}) => {
    if (row) return {count:0};
    row = data[0]; return {count:1};
  },
  updateMany: async ({where,data}: {where:{value:{equals:{version:string;enabled:boolean}}};data:NonNullable<typeof row>}) => {
    if (where.value.equals.version !== row?.value.version || where.value.equals.enabled !== row.value.enabled) return {count:0};
    row = data; return {count:1};
  },
}} as unknown as Parameters<typeof linkedPolicy>[0];

async function test() {
  delete process.env.EGE_LINKED_SOURCE;
  const read = () => linkedPolicy(db);
  const write = (version:string, enabled:boolean) => changeLinkedPolicy(db,version,enabled);
  assert.deepEqual(await read(),{version:"initial",enabled:false,perSlide:false});
  assert.equal(await write("initial",false),false);
  assert.equal((await Promise.all([write("initial",true),write("initial",true)])).filter(Boolean).length,1);
  const on = await read();
  assert.ok(on.enabled && on.perSlide);
  assert.equal(await write("initial",false),false);
  assert.equal((await Promise.all([write(on.version,false),write(on.version,false)])).filter(Boolean).length,1);
  const off = await read();
  assert.ok(!off.enabled && off.perSlide);
  assert.equal(await write(on.version,true),false);
  process.env.EGE_LINKED_SOURCE="1";
  assert.equal((await read()).version,"legacy");
  assert.equal(await write("legacy",false),false);
  process.env.EGE_LINKED_SOURCE="unexpected";
  assert.equal((await read()).enabled,false);
  delete process.env.EGE_LINKED_SOURCE;
  row = {value:{version:"broken",enabled:true}};
  assert.equal((await read()).enabled,false);
  assert.equal(await write("invalid",true),false);
  console.log("PASS initial, duplicate, concurrent, stale, rollback, legacy, invalid");
}
test().catch(error => { console.error(error); process.exitCode = 1; });
