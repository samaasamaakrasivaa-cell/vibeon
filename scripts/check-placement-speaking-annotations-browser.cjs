const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const { PrismaClient } = require('@prisma/client');
const { chromium } = require('playwright');
const { emptyState } = require('../src/lib/placement/engine.ts');
const { speechSource, TRANSCRIPT_DISPLAY_VERSION } = require('../src/lib/placement/speech-transcript.ts');
const { speakingLanguageSource } = require('../src/lib/placement/speaking-language.ts');
const { publishedAnnotations } = require('../src/lib/placement/ai-feedback.ts');
const { RUB_V2 } = require('../src/lib/placement/rubric.ts');
const { wsAssessmentSource, readWsAssessment, updateWsAssessment } = require('../src/lib/placement/ws-assessment.ts');
const db = new PrismaClient();
const url = 'http://127.0.0.1:3394';
async function main() {
  const local = new URL(process.env.DATABASE_URL);
  assert.equal(local.hostname, '127.0.0.1'); assert.equal(local.pathname, '/placement_synthetic');
  assert.equal(process.env.BILLING_SCHEDULER, 'off'); assert.equal(process.env.AI_PROVIDER, 'mock');
  assert.equal(process.env.TELEGRAM_BOT_TOKEN, ''); assert.equal(process.env.SMTP_HOST, '');
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_BIN, headless: true, args:['--no-sandbox']});
  const ids = [], attempts = [], errors = [];
  async function teacher(name) {
    const token = randomUUID();
    const user = await db.user.create({data:{name,email:randomUUID()+'@example.test',role:'TEACHER',lang:'RU',timezone:'Europe/Moscow',
      teacherProfile:{create:{trialUntil:new Date(Date.now()+86400000*5)}},sessions:{create:{tokenHash:createHash('sha256').update(token).digest('hex'),expiresAt:new Date(Date.now()+86400000)}}}});
    ids.push(user.id);
    const ctx = await browser.newContext({baseURL:url});
    await ctx.addCookies([{name:'vo_session',value:token,url}]);
    await ctx.route('**/*',r=>new URL(r.request().url()).origin === url?r.continue():r.abort());
    const page = await ctx.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', e=>errors.push(e.message));
    return {user,page};
  }
  const read = id=> db.placementAttempt.findUniqueOrThrow({where:{id}});
  async function waitFor(id,predicate){ for(let i=0;i<80;i++){const a=await read(id);if(predicate(a))return a;await new Promise(r=>setTimeout(r,200));} throw new Error('Expected persisted state not observed'); }
  async function open(page,id){const res=await page.goto('/teacher/placement/'+id);assert.equal(res.status(),200); const speaking=page.locator('details.prblock').filter({has:page.locator('summary').getByText('Говорение',{exact:true})});await speaking.locator('summary').first().click();await page.locator('.pl-correction').filter({has:page.getByText('We was',{exact:true})}).first().waitFor();return speaking;}
  const row=(page,phrase)=>page.locator('.pl-correction').filter({has:page.getByText(phrase,{exact:true})});
  const click=(page,phrase,name)=>row(page,phrase).getByRole('button',{name,exact:true}).click();
  try {
    const own=await teacher('Synthetic teacher'), outsider=await teacher('Synthetic outsider');
    const wav=Buffer.alloc(46);wav.write('RIFF');wav.writeUInt32LE(38,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(2,40);
    await fs.mkdir(process.env.UPLOAD_DIR,{recursive:true}); await fs.writeFile(process.env.UPLOAD_DIR+'/synthetic-speaking.wav',wav);
    const item={id:'synthetic-speaking',type:'speaking',skill:'speaking',level:'B1',band:2,topic_en:'Trip',topic_ru:'Поездка',intro_en:'Talk about a trip.',intro_ru:'Расскажите о поездке.',expects:[],questions:[{q:'What happened on the trip?',prep_sec:10,speak_sec:40}]};
    const answer='We was early. The equipment was useful.';
    const state={...emptyState(),section:'done',parts:['speaking'],sdates:{speaking:Date.now()},items:{[item.id]:item},speaking:{id:item.id,rec:{'1':'synthetic-speaking.wav|audio/wav'}}};
    const source=speechSource(state), base={rubric:2,speechTranscript:{source,texts:[answer],english:[0],timings:[[]]},speechDisplay:{source,questions:{0:{text:answer,version:TRANSCRIPT_DISPLAY_VERSION}}},syntheticHistory:{untouched:true}};
    const prepared=speakingLanguageSource(state,base);assert(prepared);
    const make=(original,corrected,category,kind='error')=>({part:0,start:answer.indexOf(original),end:answer.indexOf(original)+original.length,original,corrected,criterion:category==='grammar'?'grammar':'vocabulary',category,kind,explanation:'Synthetic comment'});
    const language={source,revision:prepared.revision,at:new Date().toISOString(),unplaced:0,edits:[make('We was','We were','grammar'),make('equipment','gear','vocabulary')]};
    const initial=await db.placementAttempt.create({data:{teacherId:own.user.id,mode:'link',guestName:'Synthetic pupil',token:randomUUID(),status:'submitted',state,review:{...base,speakingLanguage:language}}}); attempts.push(initial.id);
    await open(own.page,initial.id);
    // Another teacher cannot see this review.
    const denied=await outsider.page.goto('/teacher/placement/'+initial.id); assert.equal(denied.status(),404);
    const firstPost=own.page.waitForRequest(r=>r.method()==='POST' && !!r.headers()['next-action'] && !!r.postData()?.includes('dismissed'));
    await click(own.page,'We was','Отклонить замечание');
    const firstRequest=await firstPost;
    const dismissed=await waitFor(initial.id,a=>a.review.speakingLanguage.edits[0].decision==='dismissed');
    assert.deepEqual(dismissed.state,initial.state);assert.deepEqual(dismissed.review.speechTranscript,initial.review.speechTranscript);assert.deepEqual(dismissed.review.syntheticHistory,{untouched:true});assert.equal(dismissed.review.placementAnnotationEvents.length,1);
    // Replay the exact old server action as a stale tab would, with the original revision.
    const replay=async (page,req)=>{ const {cookie, 'content-length':length, ...headers}=req.headers();return page.request.post(req.url(),{headers,data:req.postDataBuffer()}); };
    const refused=await replay(own.page,firstRequest); assert.match(await refused.text(),/Проверка изменилась/);
    assert.equal((await read(initial.id)).review.placementAnnotationEvents.length,1);
    const foreign=await replay(outsider.page,firstRequest); assert.ok(foreign.status() >= 400 || /not found|Error|\"ok\":false/.test(await foreign.text())); // no mutation from another teacher
    assert.equal((await read(initial.id)).review.placementAnnotationEvents.length,1);
    await open(own.page,initial.id); await row(own.page,'We was').getByText('Отклонено',{exact:true}).waitFor();
    await click(own.page,'We was','Вернуть замечание'); await waitFor(initial.id,a=>!a.review.speakingLanguage.edits[0].decision);
    await click(own.page,'We was','Отклонить замечание'); await waitFor(initial.id,a=>a.review.speakingLanguage.edits[0].decision==='dismissed');
    await click(own.page,'equipment','Принять замечание'); await waitFor(initial.id,a=>a.review.speakingLanguage.edits[1].decision==='accepted');
    await own.page.getByRole('button',{name:'Оценить по критериям',exact:true}).click();
    const assessed=await waitFor(initial.id,a=>!!a.review.ai?.speaking?.at);
    assert.equal(assessed.review.ai.speaking.edits[0].decision,'dismissed');assert.equal(assessed.review.ai.speaking.edits[1].decision,'accepted');
    assert(!assessed.review.ai.speaking.why.grammar.includes('We were'));
    assert.deepEqual(publishedAnnotations(assessed.review.ai.speaking.edits,answer,0).map(e=>e.original),['equipment']);
    await open(own.page,initial.id); await row(own.page,'We was').getByText('Отклонено',{exact:true}).waitFor();
    const scoredPost=own.page.waitForRequest(r=>r.method()==='POST' && !!r.headers()['next-action'] && !!r.postData()?.includes('dismissed'));
    await click(own.page,'equipment','Отклонить замечание'); const scoredRequest=await scoredPost; const final=await waitFor(initial.id,a=>a.review.ai.speaking.edits[1].decision==='dismissed');
    assert.deepEqual(final.review.speaking,assessed.review.speaking);assert.deepEqual(final.state,initial.state);
    assert.equal(publishedAnnotations(final.review.ai.speaking.edits,answer,0).length,0);
    await click(own.page,'equipment','Вернуть замечание'); await waitFor(initial.id,a=>!a.review.ai.speaking.edits[1].decision);
    await click(own.page,'equipment','Принять замечание'); await waitFor(initial.id,a=>a.review.ai.speaking.edits[1].decision==='accepted');
    // Lock just this criterion and prove the annotation action cannot change it from a stale browser.
    const beforeLock=await read(initial.id), wsSource=wsAssessmentSource(state,'speaking',RUB_V2);
    const synced=updateWsAssessment(beforeLock.review,wsSource,{type:'sync'});
    const generation=readWsAssessment(synced,wsSource).generation;
    const locked=updateWsAssessment(synced,wsSource,{type:'criterion',generation,id:'vocabulary',decision:{mark:beforeLock.review.speaking.vocabulary,comment:'Synthetic approved comment',teacherId:own.user.id,at:new Date().toISOString()}});
    await db.placementAttempt.update({where:{id:initial.id},data:{review:locked}});
    const lockedReply=await replay(own.page,scoredRequest); assert.match(await lockedReply.text(),/Проверка изменилась/);
    assert.equal((await read(initial.id)).review.ai.speaking.edits[1].decision,'accepted');
    await open(own.page,initial.id);
    assert.equal(await row(own.page,'equipment').getByRole('button',{name:'Отклонить замечание',exact:true}).count(),0);
    assert.equal(await row(own.page,'We was').getByRole('button',{name:'Вернуть замечание',exact:true}).count(),1);

    // A partially submitted test can still review its completed Speaking language stage.
    const active=await db.placementAttempt.create({data:{teacherId:own.user.id,mode:'link',guestName:'Synthetic active',token:randomUUID(),status:'active',state:{...state,section:'writing'},review:{...base,speakingLanguage:language}}});attempts.push(active.id);
    await open(own.page,active.id);await click(own.page,'We was','Отклонить замечание');await waitFor(active.id,a=>a.review.speakingLanguage.edits[0].decision==='dismissed');
    assert.equal(await db.delivery.count(),0);assert.deepEqual(errors,[]);
    console.log('PASS: first-stage dismiss/restore/accept persisted, rubric retained decisions, post-score dismissal did not change marks, active attempt usable, stale tab, locked criterion and wrong teacher denied, zero external delivery');
  } finally {await browser.close(); await db.placementAttempt.deleteMany({where:{id:{in:attempts}}});await db.user.deleteMany({where:{id:{in:ids}}});await db.$disconnect();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
