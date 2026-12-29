// Standalone unit. No sessions, HTTP, database or app server.
const assert = require('node:assert/strict')
const req = require('node:module').createRequire(process.cwd()+'/package.json')
global.React=req('react')
process.env.OWNER_EMAIL='owner@example.invalid'
delete process.env.EGE_LINKED_SOURCE
let user = {email:'owner@example.invalid',emailVerifiedAt:new Date(),isAdmin:false}
let row
function mock(name,exports) {
  const id=req.resolve(name)
  req.cache[id]={id,filename:id,loaded:true,exports}
}
mock('next/navigation',{notFound(){throw Error('DENY')},redirect(path){throw Error('redirect '+path)}})
mock('./src/lib/auth/session.ts',{requireUser:async()=>user})
mock('./src/lib/db.ts',{db:{aiCache:{
 findUnique:async()=>row,
 createMany:async({data})=>{if(row)return {count:0};row=data[0];return {count:1}},
 updateMany:async({data,where})=>{if(row.value.version!==where.value.equals.version)return {count:0}; row=data;return {count:1}}
}}})
const Page=req('./src/app/admin/linked-source/page.tsx').default
function find(v,tag){
 if(!v || typeof v!=='object')return
 if(v.type===tag)return v
 for(const item of [].concat(v.props?.children??[])){const match=find(item,tag);if(match)return match}
}
async function form(){
 const html=await Page({searchParams:Promise.resolve({})})
 const f=find(html,'form')
 const body=new FormData()
 for(const c of f.props.children) if(c.type==='input')body.append(c.props.name,c.props.value)
 return ()=>f.props.action(body)
}
;(async()=>{
 const owner=user
 const submit=await form()
 for(const u of [{...owner,emailVerifiedAt:null},{...owner,email:'admin@example.invalid',isAdmin:true},{...owner,email:'teacher@example.invalid'}]){
   user=u; await assert.rejects(form,/DENY/);await assert.rejects(submit,/DENY/);assert.equal(row,undefined)
 }
 user=owner
 await assert.rejects(submit,/redirect \/admin\/linked-source$/); assert.equal(row.value.enabled,true)
 await assert.rejects(submit,/stale=1/);assert.equal(row.value.enabled,true)
 await assert.rejects(await form(),/redirect \/admin\/linked-source$/);assert.equal(row.value.enabled,false)
 console.log('PASS simulated owner form and action, stale submission, ordinary/admin/unverified denial')
})().catch(e=>{console.error(e);process.exitCode=1})
