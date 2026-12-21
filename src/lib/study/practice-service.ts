import { assignedCheckpoint, checkpointRequests, saveCheckpointRequests } from "../checkpoints/practice-reminders";
import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { meetingAvailable, readMeeting } from "../live/meeting-server";
import { isoDay } from "../time";
import { required } from "../homework-priority";
import { confirmedCompletion } from "./practice-completion";
import { practiceMode } from "./practice-frequency";
import { runningTimer, type HomeworkTarget } from "./homework-target";
import { readPracticeChoices, resolvePracticeChoice } from "./session-practice-candidates";
import { addPracticeDeferral, canOfferPracticeHelp, nextPracticeOccasion, recentSessionEnd,
  sessionPracticeLimits as limits, waitingPracticeLimit, type PracticeDeferrals, type PracticeOccasion } from "./session-practice";
import type { PracticeCopy } from "./session-practice-copy";

type Tx = Prisma.TransactionClient;
type Choice = Awaited<ReturnType<typeof readPracticeChoices>>[number];
type Opportunity = PracticeOccasion & { source:string; moment:PracticeCopy["moment"]; earlier:number; cutoff?:number; limit:2|4 };
type Offer = Opportunity & { token:string; tried:string[]; target:HomeworkTarget; version:string; help:boolean; variant:number };
type State = {
  invited?:{key:string; at:number};
  resume?:{ endKey:string; target:HomeworkTarget; until:number; shown?:boolean };
  checkpoint?:{token:string; id:string; until:number};
  studentId:string; impressions:{ key:string; at:number; visibleUntil:number }[];
  history:Record<string,PracticeDeferrals>; hidden:Record<string,number>; active?:Offer; variant:number;
};
const day = 86400000;
function stateFor(notify:unknown, studentId:string, now:number, zone:string):State {
  const saved = (notify as { practiceOffersV1?:State })?.practiceOffersV1;
  if (saved?.studentId !== studentId) return { studentId, impressions:[], history:{}, hidden:{}, variant:0 };
  const history = Object.entries(saved.history).filter(([,h]) =>
    Math.max(h.helpShownAt ?? 0,...h.days) >= now-limits.helpHistory).slice(-90);
  const hidden = Object.entries(saved.hidden).filter(([,at]) => isoDay(new Date(at),zone) === isoDay(new Date(now),zone));
  return { studentId, invited:saved.invited && saved.invited.at >= now-day ? saved.invited : undefined,
    resume:saved.resume && saved.resume.until >= now ? saved.resume : undefined,
    checkpoint:saved.checkpoint && saved.checkpoint.until >= now ? saved.checkpoint : undefined, impressions:saved.impressions.filter(i => i.at > now-7*day).slice(-24),
    history:Object.fromEntries(history), hidden:Object.fromEntries(hidden), variant:saved.variant,
    active:saved.active && saved.active.validUntil >= now ? saved.active : undefined };
}

async function persist(tx:Tx, userId:string, state:State) {
  await tx.$executeRaw`UPDATE "User" SET notify=jsonb_set(notify,'{practiceOffersV1}',${JSON.stringify(state)}::jsonb) WHERE id=${userId}`;
}

export type PracticeRequest = { action:"discover"|"refresh"|"later"|"another"|"open"|"help"|"return"|"startNotice"|"join";
  occurrence?:string; target?:HomeworkTarget; lessonId?:string; receipt?:string; token?:string; returnId?:string; waiting?:boolean };
export type PracticeResult = {
  now:number; next?:number; card?:{ token:string; copy:PracticeCopy; another:boolean; until:number };
  valid?:boolean; url?:string; back?:{ id:string; startsAt:number; started:boolean; occurrence?:string; continuing?:boolean; notice?:boolean }; stale?:boolean; noReplacement?:boolean;
};

function forStudent(choice:Choice, offer:Offer, timeZone:string, now:number):PracticeResult {
  const {step} = choice;
  const action = step.action;
  if (action !== "check" && action !== "submit" && action !== "revise" && action !== "fill") return { now };
  return { now, card:{ token:offer.token, until:offer.validUntil, another:false, copy:{
    moment:offer.help ? "help" : offer.moment, topic:choice.title, type:step.type, action,
    selected:choice.items.length, missing:step.missing.length, optional:!required(step),
    issuedAt:choice.issuedAt, timeZone, filled:step.filled, count:step.count, variant:offer.variant,
    completesHomework:choice.completesHomework && choice.items.length === step.missing.length,
    minutes:offer.reason === "waiting" ? Math.floor((offer.earlier-now)/60000) : undefined,
  } } };
}

function endKey(id:string, session:ReturnType<typeof readMeeting>) {
  return JSON.stringify(["end",id,session.revision,session.startsAt,session.sequence]);
}

const select = {id:true, startsAt:true, live:true, status:true, finishedAt:true, slotId:true, durationMin:true} as const;

export async function practiceRequest(userId:string, input:PracticeRequest):Promise<PracticeResult> {
  if (process.env.SESSION_PRACTICE === "off") return {now:Date.now()};
  return db.$transaction(async tx => {
    const [user] = await tx.$queryRaw<{notify:unknown; timezone:string; studentId:string; teacherId:string}[]>`
      SELECT u.notify,u.timezone,s.id AS "studentId",s."teacherId" FROM "User" u JOIN "Student" s ON s."userId"=u.id
      JOIN "TeacherProfile" t ON t."userId"=s."teacherId" AND t."blockedAt" IS NULL
      WHERE u.id=${userId} AND u.role='STUDENT' AND s.status='ACTIVE' FOR UPDATE OF u`;
    const now = Date.now();
    if (!user) return {now};
    const {studentId,teacherId,timezone:zone,notify} = user;
    const owner = {studentId,teacherId};
    const mode = practiceMode(notify,teacherId,studentId);
    const state = stateFor(notify,studentId,now,zone);
    if (input.action === "return" || input.action === "startNotice" || input.action === "join") {
      if (!input.returnId) return {now};
      const l = await tx.lessonInstance.findFirst({where:{...owner,id:input.returnId},select});
      if (!l || !meetingAvailable(l)) return {now};
      const session = readMeeting(l);
      if (session.endedAt !== null) return {now};
      const started = session.startedAt !== null;
      const key = endKey(l.id,session);
      const resume = state.resume?.endKey === key ? state.resume : undefined;
      const back = {id:l.id,startsAt:+l.startsAt,started,occurrence:key};
      const joining = input.action === "join";
      if (joining && input.occurrence !== key) return {now,stale:true};
      // A scheduled time is only a clock. Only a teacher transition invites
      // the student, even if the student is finishing independently opened work.
      const notice = started && state.invited?.key !== key && input.lessonId !== l.id;
      if (input.action === "return" || (!joining && !notice)) return {now,back:{...back,notice}};
      // Only a deliberate departure, after the client flushes the answer,
      // binds an independently opened task. A different tab may own the notice.
      if (joining && !started) return {now,back};
      const target = input.target ?? resume?.target;
      let continuing = false;
      if (mode !== "off" && target?.taskId && target.lessonId === input.lessonId && session.startedAt !== null) {
        const [choice] = await readPracticeChoices(tx,{userId,now,sourceLessonId:l.id,
          earlierThan:new Date(Math.min(+l.startsAt,now)),sessionStartedAt:session.startedAt,
          limit:4,excludedKeys:new Set(),resume:target});
        if (choice) {
          if (joining) state.resume = {endKey:key,target:choice.target,until:now+day};
          continuing = true;
        }
      }
      state.invited = {key,at:now};
      if (state.active?.reason === "waiting" && state.active.source === l.id) {
        for (const impression of state.impressions) if (impression.key === state.active.key) impression.visibleUntil = now-1;
        delete state.active;
      }
      await persist(tx,userId,state);
      return {now,back:{...back,notice,continuing}};
    }
    const active = state.active;
    const discover = input.action === "discover";
    const check = !discover && state.checkpoint && state.checkpoint.token === input.token ? state.checkpoint : undefined;
    if (!discover && !check && (!active || active.token !== input.token)) return {now,stale:true};
    async function close(result:PracticeResult, hide = false) {
      if (active && hide) state.hidden[active.tried.at(-1)!] = now;
      delete state.active;
      delete state.checkpoint;
      for (const seen of state.impressions) if (seen.key === active?.key) seen.visibleUntil = now-1;
      await persist(tx,userId,state);
      return result;
    }
    if (mode === "off" || input.action === "later") return active || check ? close({now},input.action === "later") : {now};
    const source = input.lessonId ? await tx.lessonInstance.findFirst({where:{...owner,id:input.lessonId,status:{in:["PLANNED","DONE"]}},select}) : null;
    // A session started and ended early is not the next upcoming lesson.
    const ended = source && readMeeting(source).endedAt !== null;
    const next = await tx.lessonInstance.findFirst({where:{...owner,status:"PLANNED",
      ...(ended ? {id:{not:source.id}} : {}),startsAt:{ gt:new Date(now) }},
      orderBy:[{startsAt:"asc"},{id:"asc"}],select});
    const nextAt = next ? +next.startsAt : null;
    const empty = { now, next:nextAt ?? undefined };
    if (input.lessonId && !source) return discover ? empty : close(empty);
    // Check *all* started occurrences, including early starts outside the
    // 30-minute practice window. Shared by discover, refresh and open.
    // Prisma stores startsAt as a UTC timestamp without time zone. Use epoch
    // milliseconds for every bound so PostgreSQL never applies its session TZ.
    const [{busy}] = await tx.$queryRaw<{busy:boolean}[]>`
      SELECT EXISTS (
        SELECT 1 FROM "LessonInstance" l
        CROSS JOIN LATERAL (SELECT (extract(epoch from l."startsAt")*1000)::bigint AS start_ms) clock
        WHERE l."studentId"=${studentId} AND l."teacherId"=${teacherId}
          AND (l.status='PLANNED' OR (l.status='DONE' AND l."finishedAt" IS NULL))
          AND clock.start_ms + (l."durationMin"+30)*60000::bigint > ${now}
          AND l.live #>> '{lessonSession,endedAt}' IS NULL
          AND (l.live #>> '{lessonSession,startedFor}' = clock.start_ms::text
            OR (l.live #>> '{lessonSession,startedAt}' IS NOT NULL AND
                l.live #>> '{lessonSession,startsAt}' = clock.start_ms::text)
            OR (l.status='PLANNED' AND clock.start_ms <= ${now}
                AND clock.start_ms + l."durationMin"*60000::bigint > ${now}))
      ) AS busy`;
    // A teacher-requested checkpoint is a separate dashboard visit. It never
    // becomes a short exercise, starts a test or competes with an imminent lesson.
    const checkpointWindow = !source && !busy && (nextAt === null || nextAt-now > limits.waitingFrom);
    if (check) {
      if (!checkpointWindow || !await assignedCheckpoint(tx,studentId,check.id)) return close({now,noReplacement:true,stale:true});
      if (input.action === "open") return close({now,url:"/student/checkpoints/"+encodeURIComponent(check.id)});
      return {now,valid:true};
    }
    if (discover && checkpointWindow && !active && !state.checkpoint) {
      const requests = checkpointRequests(notify,now);
      const pending = requests.find(r=>!r.shown);
      if (pending) {
        const key = JSON.stringify(["checkpoint",pending.id,pending.at]);
        const until = now+5*60000;
        const eligible = nextPracticeOccasion({occasions:[{key,reason:"checkpoint",validUntil:until}],
          impressions:state.impressions,now,timeZone:zone,nextLessonAt:nextAt,mode});
        if (!eligible) return empty;
        const target = await assignedCheckpoint(tx,studentId,pending.id);
        pending.shown = now;
        await saveCheckpointRequests(tx,userId,requests);
        if (!target) return empty;
        const token = randomUUID();
        state.checkpoint = {token,id:pending.id,until};
        state.impressions.push({key,at:now,visibleUntil:until});
        await persist(tx,userId,state);
        return {now,card:{token,until,another:false,copy:{moment:"checkpoint",type:"checkpoint",
          topic:target.topic,filled:Number(target.started),action:"fill",selected:0,missing:0,optional:false}}};
      }
    }
    const opportunities:Opportunity[] = [];
    if (!busy && source && meetingAvailable(source)) {
      const session = readMeeting(source);
      if (session.endedAt !== null && recentSessionEnd(session.endedAt,now))
        opportunities.push({key:endKey(source.id,session),
          source:source.id, moment:"sessionEnded", reason:"sessionEnded", validUntil:session.endedAt+limits.sessionSignalAge,
          earlier:Math.min(+source.startsAt,now), cutoff:session.startedAt ?? Math.min(+source.startsAt,session.endedAt), limit:4});
    }
    const limit = next && waitingPracticeLimit(+next.startsAt,now);
    if (!busy && next && limit && (!source || (input.waiting && source.id === next.id)) &&
        readMeeting(next).startedAt === null && readMeeting(next).endedAt === null && !runningTimer(next.live)) {
      const session = readMeeting(next);
      opportunities.push({key:JSON.stringify(["wait",next.id,session.revision,session.startsAt]),source:next.id,
        moment:"waiting",reason:"waiting",validUntil:+next.startsAt-limits.waitingUntil,earlier:+next.startsAt,limit});
    }
    if (!busy && source && input.receipt && (discover || active?.reason === "homeworkCompleted")) {
      const event = await confirmedCompletion(tx,input.receipt,userId,studentId,source.id,now);
      if (event) opportunities.push({...event,source:source.id,reason:"homeworkCompleted",earlier:Math.min(now,+source.startsAt),limit:4});
    }
    // A continuation is the learner's own accepted exercise. Consume it once
    // under the user lock, independently of the quota for new suggestions.
    const continuation = opportunities.find(o => o.reason === "sessionEnded" && o.key === state.resume?.endKey);
    if (discover && (state.active?.moment === "resume" || (continuation && (state.resume?.shown || active || state.checkpoint)))) return empty;
    const chosen = discover ? continuation ?? nextPracticeOccasion({occasions:opportunities, impressions:state.impressions,
      now,timeZone:zone,nextLessonAt:nextAt,mode}) : active;
    const occasion = opportunities.find(o => o.key === chosen?.key);
    if (!occasion || (nextAt !== null && nextAt-now < limits.waitingUntil) || (source && runningTimer(source.live))) {
      if (!discover) return close({now});
      const old = (notify as {practiceOffersV1?:State}).practiceOffersV1;
      if (old && JSON.stringify(old) !== JSON.stringify(state)) await persist(tx,userId,state);
      return empty;
    }
    const blocked = new Set(Object.keys(state.hidden));
    if (active && !discover) active.tried.forEach(k => blocked.add(k));
    const choices = () => readPracticeChoices(tx,{userId,now,sourceLessonId:occasion.source,earlierThan:new Date(occasion.earlier),
      sessionStartedAt:occasion.cutoff,limit:occasion.limit,excludedKeys:blocked,
      resume:continuation ? state.resume?.target : undefined});
    let defer = false;
    if (active && !discover) {
      const choice = await resolvePracticeChoice(tx,userId,active.target,occasion.limit,now);
      if (input.action === "open" || input.action === "help") {
        if (input.action === "help" && (!active.help || choice?.step.help)) return close({now,stale:true});
        if (choice) {
          const [path,hash] = choice.href.split("#");
          const url = path + "&practice=" + (input.action === "help" ? "help" : "exercise") + "#" + hash;
          if (occasion.reason === "waiting" && next && input.action === "open") {
            state.resume = { endKey:endKey(next.id,readMeeting(next)), target:active.target, until:now+day };
          }
          return close({now,url,back:occasion.reason === "waiting" ?
            {id:occasion.source,startsAt:occasion.earlier,started:false}:undefined});
        }
      }
      if (!choice && input.action !== "another") {
        const alternative = !continuation && active.tried.length < limits.maxChoices && (await choices()).length > 0;
        return alternative ? {now,stale:true} : close({now,stale:true,noReplacement:true});
      }
      if (input.action === "refresh") return {...empty,valid:true};
      defer = !!choice;
      if (continuation || input.action !== "another" || active.help || active.tried.length >= limits.maxChoices) return {now,noReplacement:true};
    }
    const options = await choices();
    const choice = options[0];
    if (continuation && state.resume) {
      state.resume.shown = true;
      if (!choice) {await persist(tx,userId,state);return empty;}
    }
    if (!choice) return discover ? empty : {now,noReplacement:true};
    const tried = discover ? [] : active!.tried;
    if (active && defer) {
      const prior = tried.at(-1)!;
      state.hidden[prior] = now;
      state.history[prior] = addPracticeDeferral(state.history[prior],active.version,zone,now);
    }
    const history = state.history[choice.key];
    const help = !continuation && !!history && !choice.step.help && canOfferPracticeHelp(history,choice.progressVersion,now);
    if (help) history.helpShownAt = now;
    const offer:Offer = { ...occasion, moment:continuation ? "resume" : occasion.moment, tried:[...tried,choice.key], target:choice.target, token:randomUUID(),
      version:choice.progressVersion, help, variant:state.variant };
    state.active = offer;
    state.variant = (state.variant+1)%3;
    if (discover && !continuation) state.impressions.push({key:occasion.key,at:now,visibleUntil:occasion.validUntil});
    await persist(tx,userId,state);
    const result = forStudent(choice,offer,zone,now);
    if (result.card) result.card.another = !help && offer.tried.length < limits.maxChoices && options.length > 1;
    return {...result,next:nextAt ?? undefined};
  });
}
