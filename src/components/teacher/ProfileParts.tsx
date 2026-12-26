"use client";
import { renewalAmount, renewalCount } from "@/lib/billing/renewal-details";
import { LinkMaker } from "./InviteForm";
import { addFeedback } from "@/lib/teacher/actions";
import { payerLinkAction } from "@/lib/billing/actions";
import { useEffect, useRef, useState, useTransition } from "react";
import { NOTE_CATS, noteLimit, normalizedNote, type NoteCategory } from "@/lib/teacher/private-note";
import { useRouter } from "next/navigation";
import { Dialog } from "../Dialog";
import { PackRenewalActions } from "../finance/PackRenewalActions";
import { LessonDates } from "../finance/PackDates";
import { PackTicket } from "./PackTicket";
import { Icon } from "../Icon";
import { useT } from "@/lib/i18n/client";
import { TIMEZONES } from "@/lib/time";
import { billNow, confirmLessonPaid, requestPackPayment, undoLessonPaid } from "@/lib/billing/actions";
import {
  addPack, archiveStudent, packReturn, requestTgConnect, deleteStudent, savePayment, updateStudentProfile, type Result,
} from "@/lib/teacher/actions";

function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => Promise<Result>, after?: () => void) =>
    start(async () => {
      setError(null);
      const r = await fn().catch(() => ({ ok: false as const, error: "Error" }));
      if (!r.ok) return setError(r.error);
      // Обновление страницы — после завершения действия, вне этой операции (внутри неё два обновления
      // иногда блокировали друг друга). Само действие тоже обновляет страницу через revalidatePath.
      setTimeout(() => router.refresh(), 0);
      after?.();
    });
  return { pending, error, run };
}

export type ProfileData = {
  id: string; name: string; lastName: string; email: string; phone: string; telegram: string; timezone: string; callLink: string;
  course: string; level: string; interests: string; examGoal: string; source: string; birthday: string; startedAt: string; archived: boolean;
};

export function ProfileActions({ p }: { p: ProfileData }) {
  const { t } = useT();
  const [edit, setEdit] = useState(false);
  const { pending, error, run } = useRun();
  const [f, setF] = useState(p);
  const field = (k: keyof ProfileData, label: string, type = "text") => (
    <div className="field">
      <label htmlFor={`pf-${k}`}>{label}</label>
      <input id={`pf-${k}`} type={type} className="input" value={f[k] as string} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
    </div>
  );
  return (
    <div className="flex flex-wrap gap-2">
      <button className="btn secondary sm" onClick={() => { setF(p); setEdit(true); }}><Icon name="pencil" size="sm" />{t("prof.edit")}</button>
      <button className="btn secondary sm" disabled={pending} onClick={() => run(() => archiveStudent(p.id, !p.archived))}>
        <Icon name="archive" size="sm" />{p.archived ? t("prof.restore") : t("prof.toArchive")}
      </button>
      <Dialog open={edit} onClose={() => setEdit(false)} title={t("prof.edit")} wide>
        <div className="grid-2">
          {field("name", t("ob.first"))}
          {field("lastName", t("ob.last"))}
          {field("email", t("auth.email"), "email")}
          {field("phone", t("ob.phone"), "tel")}
          {field("telegram", "Telegram")}
          <div className="field">
            <label htmlFor="pf-tz">{t("prof.tz")}</label>
            <select id="pf-tz" className="select" value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })}>
              {TIMEZONES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
        </div>
        <div className="mt-3">{field("callLink", t("prof.callLink"), "url")}</div>
        <div className="grid-2 mt-3">
          {field("course", t("prof.course"))}
          {field("level", t("prof.level"))}
          {field("interests", t("prof.interests"))}
          {field("examGoal", t("prof.examGoal"))}
          {field("birthday", t("prof.birthday"), "date")}
          {field("startedAt", t("prof.started"), "date")}
          {field("source", t("prof.source"))}
        </div>
        {error && <div className="alert mt-3">{error}</div>}
        <div className="actions">
          <button className="btn secondary" onClick={() => setEdit(false)}>{t("common.cancel")}</button>
          <button className="btn primary" disabled={pending} onClick={() => run(() => { const { archived: _a, ...rest } = f; void _a; return updateStudentProfile(p.id, rest); }, () => setEdit(false))}>{t("common.save")}</button>
        </div>
      </Dialog>
    </div>
  );
}

type NoteDraft = { text: string; expected: string; rev: string };
type NoteState = "saving" | "saved" | "error" | "limit" | "conflict";

/** A short-lived, per-tab recovery copy survives route changes and failed saves. The server
 * compares the prior value and serializes category changes, so recovery cannot overwrite newer work. */
export function PrivateNote({ id, ownerId, initial, notes = {} }: { id: string; ownerId: string; initial: string; notes?: Record<string, string> }) {
  const { t, lang } = useT();
  const en = lang === "en";
  const [cat, setCat] = useState<NoteCategory>("general");
  const [vals, setVals] = useState<Record<string, string>>({ ...notes, general: initial });
  const [states, setStates] = useState<Partial<Record<NoteCategory, NoteState>>>({});
  const drafts = useRef<Partial<Record<NoteCategory, NoteDraft>>>({});
  const baseline = useRef<Record<string, string>>({ ...notes, general: initial });
  const remote = useRef<Partial<Record<NoteCategory, string>>>({});
  const inFlight = useRef(new Set<NoteCategory>());
  const timers = useRef<Partial<Record<NoteCategory, ReturnType<typeof setTimeout>>>>({});
  const mounted = useRef(false);
  const storageOk = useRef(true);
  const prefix = `vo:private-note:${ownerId}:${id}:`;
  const keyOf = (k: NoteCategory) => prefix + k;
  const status = (k: NoteCategory, state: NoteState) => { if (mounted.current) setStates(old => ({ ...old, [k]: state })); };
  const store = (k: NoteCategory, draft: NoteDraft) => {
    try { sessionStorage.setItem(keyOf(k), JSON.stringify(draft)); } catch { storageOk.current = false; }
  };
  const sameStored = (k: NoteCategory, rev: string) => {
    try { return (JSON.parse(sessionStorage.getItem(keyOf(k)) || "null") as NoteDraft | null)?.rev === rev; } catch { return false; }
  };
  const clearStored = (k: NoteCategory, rev: string) => {
    try { if (sameStored(k, rev)) sessionStorage.removeItem(keyOf(k)); } catch { /* Optional recovery storage. */ }
  };
  const schedule = (k: NoteCategory) => {
    clearTimeout(timers.current[k]);
    timers.current[k] = setTimeout(() => void flush(k), 900);
  };
  async function flush(k: NoteCategory) {
    clearTimeout(timers.current[k]);
    const draft = drafts.current[k];
    if (!draft || inFlight.current.has(k) || remote.current[k] !== undefined) return;
    if (draft.text.length > noteLimit(k)) { status(k, "limit"); return; }
    inFlight.current.add(k);
    status(k, "saving");
    let saved = false;
    try {
      const response = await fetch(`/api/teacher/students/${encodeURIComponent(id)}/private-note`, {
        method: "POST", headers: { "Content-Type": "application/json" }, keepalive: true,
        body: JSON.stringify({ key: k, text: draft.text, expected: draft.expected }),
      });
      const data = await response.json();
      if (response.status === 409 && typeof data.current === "string") {
        remote.current[k] = data.current;
        status(k, "conflict");
        return;
      }
      if (!response.ok || typeof data.value !== "string") { status(k, "error"); return; }
      saved = true;
      baseline.current[k] = data.value;
      const latest = drafts.current[k];
      if (latest?.rev === draft.rev) {
        delete drafts.current[k];
        clearStored(k, draft.rev);
        if (mounted.current) setVals(old => ({ ...old, [k]: data.value }));
        status(k, "saved");
      } else if (latest) {
        const rebased = { ...latest, expected: data.value };
        drafts.current[k] = rebased;
        // If another mount already replaced this entry, do not overwrite its recovery copy.
        if (sameStored(k, latest.rev)) store(k, rebased);
      }
    } catch { status(k, "error"); }
    finally {
      inFlight.current.delete(k);
      // A newer edit may have arrived in flight. Finish it even if the component just unmounted.
      if (saved && drafts.current[k]) void flush(k);
    }
  }
  const flushAll = () => { for (const k of NOTE_CATS) void flush(k); };
  useEffect(() => {
    mounted.current = true;
    for (const k of NOTE_CATS) {
      try {
        const item = JSON.parse(sessionStorage.getItem(keyOf(k)) || "null") as NoteDraft | null;
        if (!item || typeof item.rev !== "string" || typeof item.text !== "string" || typeof item.expected !== "string") continue;
        const current = baseline.current[k] ?? "";
        if (normalizedNote(k, item.text) === current) { clearStored(k, item.rev); continue; }
        drafts.current[k] = item;
        setVals(old => ({ ...old, [k]: item.text }));
        if (item.expected !== current) { remote.current[k] = current; status(k, "conflict"); }
        else if (item.text.length > noteLimit(k)) status(k, "limit");
        else void flush(k);
      } catch { /* Unavailable or unreadable local recovery storage. */ }
    }
    const hide = () => flushAll();
    const unload = (e: BeforeUnloadEvent) => {
      if (!storageOk.current && Object.keys(drafts.current).length) { e.preventDefault(); e.returnValue = true; }
    };
    window.addEventListener("pagehide", hide);
    window.addEventListener("beforeunload", unload);
    return () => {
      mounted.current = false;
      flushAll();
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("beforeunload", unload);
    };
    // The parent keys this component by owner and student; a mount has one stable note scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const change = (k: NoteCategory, text: string) => {
    const draft = { text, expected: drafts.current[k]?.expected ?? baseline.current[k] ?? "", rev: crypto.randomUUID() };
    drafts.current[k] = draft;
    store(k, draft);
    setVals(old => ({ ...old, [k]: text }));
    if (remote.current[k] !== undefined) { status(k, "conflict"); return; }
    if (text.length > noteLimit(k)) { clearTimeout(timers.current[k]); status(k, "limit"); return; }
    status(k, "saving");
    schedule(k);
  };
  const chooseRemote = (k: NoteCategory, keepMine: boolean) => {
    const value = remote.current[k];
    const draft = drafts.current[k];
    if (value === undefined || !draft) return;
    delete remote.current[k];
    baseline.current[k] = value;
    if (keepMine) {
      const next = { ...draft, expected: value, rev: crypto.randomUUID() };
      drafts.current[k] = next; store(k, next); void flush(k);
    } else {
      delete drafts.current[k]; clearStored(k, draft.rev);
      setVals(old => ({ ...old, [k]: value })); status(k, "saved");
    }
  };
  const text = vals[cat] ?? "";
  const state = states[cat];
  const limit = noteLimit(cat);
  const filled = (k: string) => !!vals[k]?.trim();
  return (
    <section className="card sm notecard">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="cardtitle">{t("prof.privateNote")}</p>
        <span className="small text-text3" role="status">{state === "saving" ? t("common.saving") : state === "saved" ? `✓ ${t("common.saved")}` : state === "error" || state === "limit" || state === "conflict" ? (en ? "Not saved" : "Не сохранено") : ""}</span>
      </div>
      <div className="ncats" role="tablist" aria-label={t("prof.privateNote")}>
        {NOTE_CATS.map(k => <button key={k} type="button" role="tab" aria-selected={cat === k} className={`ncat ${cat === k ? "on" : ""} ${filled(k) ? "has" : ""}`} onClick={() => { void flush(cat); setCat(k); }}>
          {t(`nt.${k}` as "nt.general")}{filled(k) && k !== cat && <i aria-hidden="true" />}
          {k !== cat && states[k] && states[k] !== "saved" && <span className="text-bad" title={en ? "Unsaved changes" : "Несохранённые изменения"}> •</span>}
        </button>)}
      </div>
      {cat !== "general" && <p className="nhint">{t(`nt.${cat}Hint` as "nt.interestsHint")}</p>}
      <textarea key={cat} className="textarea" value={text} aria-label={t(`nt.${cat}` as "nt.general")} aria-invalid={text.length > limit || undefined}
        placeholder={cat === "general" ? t("prof.privatePh") : t(`nt.${cat}Ph` as "nt.interestsPh")} onChange={e => change(cat, e.target.value)} onBlur={() => void flush(cat)} />
      <span className={`small ${text.length > limit ? "text-bad" : "muted"}`}>{text.length}/{limit}</span>
      {text.length > limit && <p role="alert" className="small text-bad">{en ? `Shorten by ${text.length-limit} characters to save. Your full text remains here.` : `Сократите текст на ${text.length-limit} симв., чтобы сохранить. Весь введённый текст остаётся в поле.`}</p>}
      {state === "error" && <div role="alert" className="small text-bad">{en ? "Could not save. Your draft is retained in this tab." : "Не удалось сохранить. Черновик остаётся в этой вкладке."} <button type="button" className="btn plain sm" onClick={() => void flush(cat)}>{en ? "Retry" : "Повторить"}</button></div>}
      {state === "conflict" && <div role="alert" className="small text-bad">{en ? "This note was changed elsewhere. Choose which version to keep." : "Заметку изменили в другой вкладке. Выберите, какую версию оставить."}
        <p className="whitespace-pre-wrap break-words">{en ? "Saved version:" : "Сохранённая версия:"} {remote.current[cat] || "—"}</p>
        <button type="button" className="btn secondary sm" onClick={() => chooseRemote(cat, false)}>{en ? "Use saved version" : "Оставить сохранённую"}</button> <button type="button" className="btn tinted sm" disabled={text.length > limit} onClick={() => chooseRemote(cat, true)}>{en ? "Save my version" : "Сохранить мою версию"}</button>
      </div>}
    </section>
  );
}

export type PaymentData = {
  id: string; payType: "PACK" | "POSTPAID"; billRule: string; remindEveryDays: number | null; price: number | null;
  packPrices: { n: number; price: number; main?: boolean }[]; payerName: string; payerContact: string;
  pack: {
    finished: boolean; purchased: boolean; completedAt?: string; incomplete: boolean; outstanding: string[];
    open?: { id: string; reported: boolean; editable: boolean };
    history: { id: string; date: string; dates: string[]; complete: boolean }[];
    id: string; left: number; total: number; price: number; since?: string; ends?: string | null; frozen?: string | null; invoiceId?: string | null; used?: { id: string; date: string; missed: boolean }[] } | null;
  today?: string;
  payerLinked?: boolean; studentName?: string; teacherName?: string;
  lessonsPay?: { id: string; date: string; price: number; pay: { state: "paid" | "billed" | "pack" | "unpaid"; invId: string | null; quick: boolean } }[];
};

/** Оплата проведённых уроков: у каждого — состояние и «Оплачено» (всегда, даже если счёт не выставлен). */
function LessonPays({ list }: { list: NonNullable<PaymentData["lessonsPay"]> }) {
  const { t, lang } = useT();
  const { pending, error, run } = useRun();
  const fmt = (n: number) => (n ? new Intl.NumberFormat(lang === "ru" ? "ru-RU" : "en-GB").format(n).replace(/,/g, " ") + " ₽" : "—");
  const open = list.filter((x) => x.pay.state === "unpaid" || x.pay.state === "billed");
  return (
    <div className="lpays">
      <div className="flex items-center gap-2"><b className="grow">{t("lp.title")}</b>{open.length > 0 && <span className="pill red">{t("lp.openN", { n: open.length })}</span>}</div>
      {list.map((x) => (
        <div key={x.id} className="lprice">
          <span className="grow">{x.date}</span>
          <b className="small">{fmt(x.price)}</b>
          {x.pay.state === "paid" && <span className="pill green">✓ {t("lp.paid")}</span>}
          {x.pay.state === "paid" && x.pay.quick && <button type="button" className="btn plain sm" disabled={pending} onClick={() => confirm(t("lp.undoQ")) && run(() => undoLessonPaid(x.id, x.pay?.invId ?? undefined))}>{t("lp.undo")}</button>}
          {x.pay.state === "pack" && <span className="pill grey">{t("lp.pack")}</span>}
          {(x.pay.state === "unpaid" || x.pay.state === "billed") && <>
            <span className={`pill ${x.pay.state === "billed" ? "orange" : "red"}`}>{t(x.pay.state === "billed" ? "lp.billed" : "lp.unpaid")}</span>
            <button type="button" className="btn primary sm" disabled={pending} onClick={() => {
              let sum: number | undefined;
              if (!x.price) { const v = renewalAmount(prompt(t("lp.askSum")) ?? ""); if (!v) return; sum = v; }
              run(() => confirmLessonPaid(x.id, sum, x.pay.invId));
            }}><Icon name="check" size="sm" />{t("lp.confirm")}</button>
          </>}
        </div>
      ))}
      {error && <div className="alert mt-2">{error}</div>}
    </div>
  );
}

const PACK_RULES = ["pack_left_1", "pack_left_2", "pack_end"];
const POST_RULES = ["after_5", "after_15", "after_30", "after_60", "next_day", "every_4_weeks"];

/** «Мама — Ирина» → «Ирина»: для обращения в сообщении. */
const payerFirst = (s: string) => (s.split(/\s[—–-]\s/).pop() ?? s).trim();

export function PaymentCard({ p, earnedMonth }: { p: PaymentData; earnedMonth: string }) {
  const { t, lang } = useT();
  const { pending, error, run } = useRun();
  const [payType, setPayType] = useState(p.payType);
  const [rule, setRule] = useState(p.billRule || (p.payType === "PACK" ? "pack_left_1" : "after_15"));
  const [remind, setRemind] = useState<number | null>(p.remindEveryDays ?? 3);
  const [price, setPrice] = useState(p.price ? String(p.price) : "");
  // 4 / 8 / 12 и любые другие размеры, которые уже есть у ученика (например, 10) — чтобы не потерять их при сохранении
  const [packPrices, setPackPrices] = useState(() => [...new Set([4, 8, 10, 12, ...p.packPrices.map((x) => x.n)])].sort((a, b) => a - b).map((n) => ({ n, raw: String(p.packPrices.find((x) => x.n === n)?.price || "") })));
  // основной абонемент: по нему выставляется счёт за новый абонемент
  const [mainN, setMainN] = useState<number>(() => p.packPrices.find((x) => x.main)?.n ?? (p.pack && p.packPrices.some((x) => x.n === p.pack!.total) ? p.pack.total : p.packPrices.find((x) => x.n === 8 && x.price > 0)?.n ?? p.packPrices.find((x) => x.price > 0)?.n ?? 8));
  const [payerOn, setPayerOn] = useState(!!(p.payerName || p.payerContact));
  const [payerName, setPayerName] = useState(p.payerName);
  const [payerContact, setPayerContact] = useState(p.payerContact);
  const [saved, setSaved] = useState(false);
  const [newPack, setNewPack] = useState(false);
  const [np, setNp] = useState({ n: 8, price: 0, start: "", other: false, operation: "", raw: "", gift: false });
  const packs = packPrices.map(({ n, raw }) => ({ n, price: renewalAmount(raw) }));
  const invalid = (price !== "" && price !== "0" && !renewalAmount(price)) || renewalAmount(price) >= 1_000_000 ||
    packPrices.some(x => x.raw !== "" && x.raw !== "0" && !renewalAmount(x.raw));
  // «Вручную» больше не предлагаем; у тех, у кого оно уже стоит, — оставляем видимым
  const rules = payType === "PACK" ? PACK_RULES : rule === "manual" ? [...POST_RULES, "manual"] : POST_RULES;

  const payload = (pt: "PACK" | "POSTPAID", r: string) => ({ payType: pt, billRule: r, remindEveryDays: remind, price: renewalAmount(price) || null, packPrices: packs.map((x) => ({ ...x, price: x.price || (x.n === mainN ? (renewalAmount(price) || 0) * x.n : 0), main: x.n === mainN })).filter((x) => x.price > 0), payerOn, payerName, payerContact });
  const save = () => run(() => savePayment(p.id, payload(payType, rule)), () => setSaved(true));
  // тип оплаты переключается сразу, без кнопки «Сохранить»
  const switchType = (pt: "PACK" | "POSTPAID") => {
    if (pt === payType || invalid) return;
    const r = pt === "PACK" ? "pack_left_1" : "after_15";
    run(() => savePayment(p.id, payload(pt, r)), () => { setPayType(pt); setRule(r); });
  };
  const packPrice = (n: number) => packs.find((x) => x.n === n)?.price || (renewalAmount(price) || 0) * n;
  const openNew = () => { setNp({ operation: crypto.randomUUID(), raw: "", gift: false, n: mainN, price: packPrice(mainN), start: p.today ?? "", other: ![4, 8, 12].includes(mainN) }); setNewPack(true); };
  const used = p.pack?.used ?? [];

  return (
    <section className="card sm paybox">
      <p className="cardtitle">{t("prof.payment")}</p>
      {/* тип оплаты — две заметные карточки на своей строке */}
      <div className="paytype" role="radiogroup" aria-label={t("prof.payType")}>
        {([["PACK", "cards", t("prof.pack"), t("pay.typePackSub")], ["POSTPAID", "coin", t("prof.postpaid"), t("pay.typePostSub")]] as const).map(([k, ic, name, sub]) => (
          <button key={k} type="button" role="radio" aria-checked={payType === k} aria-pressed={payType === k} disabled={pending} onClick={() => switchType(k)}>
            <span className="paytype-ic"><Icon name={ic} size="sm" /></span>
            <span className="paytype-tx"><b>{name}</b><small>{sub}</small></span>
          </button>
        ))}
      </div>

      {payType === "PACK" && (p.pack ? (
        <>
          <PackTicket studentId={p.id} packId={p.pack.id} invoiceId={p.pack.invoiceId} today={p.today ?? ""} pack={{ left: p.pack.left, total: p.pack.total, since: p.pack.since, purchased: p.pack.purchased, ends: p.pack.ends ?? null, frozen: p.pack.frozen ?? null, completedAt: p.pack.completedAt, incomplete: p.pack.incomplete, used: used.map((u) => u.date) }} />
          {!!p.pack.outstanding.length && <div className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
            <b>{lang === "ru" ? "После окончания абонемента" : "Since the last pack"}</b>
            <LessonDates dates={p.pack.outstanding} />
          </div>}
          <div className="mt-3 flex flex-col items-start gap-2">
            {p.pack.open ? <>
              <a className="btn tinted sm" href={`/teacher/finance?tab=check&c=${p.pack.open.reported ? "toCheck" : "waiting"}&hl=${p.pack.open.id}#inv-${p.pack.open.id}`}>
                {p.pack.open.reported ? t("pay.reportedByStudent") : lang === "ru" ? "Запрос отправлен · Ожидаем оплату" : "Request sent · Awaiting payment"} →
              </a>
              {p.pack.open.editable && <PackRenewalActions studentId={p.id} packId={p.pack.id} replace={p.pack.open.id} />}
            </> : p.pack.finished ? <PackRenewalActions profile studentId={p.id} packId={p.pack.id} /> :
              <button className="btn secondary sm" disabled={invalid || pending} onClick={openNew}><Icon name="plus" size="sm" />{t("prof.newPack")}</button>}
          </div>
          <details className="paymore">
            <summary><span>{t("pay.deductHistory")}</span><span className="small muted">{used.length}</span><Icon name="chevd" size="sm" /></summary>
            <div className="packused">
              {used.length === 0 ? <p className="hint m-0">{t("prof.packNoUsed")}</p> : used.map((u) => (
                <div key={u.id} className="lprice">
                  <span className="grow">{u.date}</span>
                  <button type="button" className="btn plain sm" disabled={pending} onClick={() => confirm(t("prof.packReturnQ", { d: u.date })) && run(() => packReturn(u.id))}>{t("prof.packReturn")}</button>
                </div>
              ))}
            </div>
            {p.pack.history.map(row => <div key={row.id} className="mt-3 small">
              <b>{t("prof.pack")} · {row.date}</b>
              <LessonDates dates={row.dates} />
              {!row.complete && <span className="muted">{lang === "ru" ? "Часть дат недоступна" : "Some dates unavailable"}</span>}
            </div>)}
          </details>
        </>
      ) : (
        <div className="payempty">
          <p className="m-0 small muted">{t("prof.noPack")}</p>
          <button className="btn primary w-full" disabled={invalid || pending} onClick={openNew}><Icon name="plus" size="sm" />{t("prof.newPack")}</button>
        </div>
      ))}
      {payType === "POSTPAID" && (
        <div className="payempty">
          <p className="m-0"><b>{price ? t("pay.lessonPriceShort", { p: `${renewalAmount(price).toLocaleString("ru-RU")} ₽` }) : t("prof.lessonPrice")}</b></p>
          <button className="btn primary w-full" disabled={pending} onClick={() => run(() => billNow(p.id))}><Icon name="msg" size="sm" />{t("pay.billNow")}</button>
          <span className="small muted">{t("pay.billNowHint")}</span>
        </div>
      )}
      {error && !newPack && <div className="alert mt-3">{error}</div>}
      {!!p.lessonsPay?.length && <LessonPays list={p.lessonsPay} />}

      <details className="paymore" onChange={() => setSaved(false)}>
        <summary><span>{t("pay.settings")}</span><Icon name="chevd" size="sm" /></summary>
        <p className="small muted mt-0">{t("pay.settingsSub")}</p>
        <div className="flex flex-col gap-3">
          <div className="field">
            <label htmlFor="pr-price">{t("prof.lessonPrice")}</label>
            <input id="pr-price" className="input" inputMode="numeric" value={price} onChange={(e) => { setPrice(e.target.value); setSaved(false); }} placeholder="3000" />
          </div>
          {payType === "PACK" && (
            <div className="field">
              <span className="flabel">{t("prof.packPrices")}</span>
              {packs.map((x, i) => (
                <div key={x.n} className="grid grid-cols-[110px_1fr_auto] items-center gap-2">
                  <label className="flex items-center gap-2 small"><input type="radio" name={`main-${p.id}`} checked={mainN === x.n} onChange={() => { setMainN(x.n); setSaved(false); }} aria-label={`${t("prof.mainPack")}: ${x.n}`} />{x.n} {t("prof.lessons")}</label>
                  <input className="input" inputMode="numeric" value={packPrices[i].raw} placeholder={price ? String(renewalAmount(price) * x.n) : "—"}
                    onChange={(e) => { setPackPrices(packPrices.map((y, j) => j === i ? { ...y, raw: e.target.value } : y)); setSaved(false); }} aria-label={`${x.n}`} />
                  <span className="small text-text3 min-w-[90px]">{x.price ? `${Math.round(x.price / x.n)} ₽ / ${t("prof.lessonShort")}` : ""}</span>
                </div>
              ))}
              <span className="hint">{t("prof.mainPackHint", { n: mainN })} {t("prof.packHint")}</span>
            </div>
          )}
          <div className="field">
            <label htmlFor="pr-rule">{t(payType === "PACK" ? "bill.packReminder" : "prof.whenBill")}</label>
            <select id="pr-rule" className="select" value={rule} onChange={(e) => setRule(e.target.value)}>
              {rules.map((r) => <option key={r} value={r}>{t(`bill.${r}` as never)}</option>)}
            </select>
            {payType === "PACK" && <span className="hint">{t("bill.packEndHint")}</span>}
          </div>
          <div className="setting">
            <span className="muted">{t("prof.remind")}</span>
            <select className="select" style={{ width: "auto" }} value={remind ?? 0} onChange={(e) => setRemind(Number(e.target.value) || null)} aria-label={t("prof.remind")}>
              <option value={1}>{t("prof.every1")}</option>
              <option value={3}>{t("prof.every3")}</option>
              <option value={7}>{t("prof.every7")}</option>
              <option value={0}>{t("prof.never")}</option>
            </select>
          </div>
          {payType === "PACK" && <p className="hint">{lang === "ru"
            ? "Напоминание по запросу на продление можно отправить вручную в финансах."
            : "Renewal reminders are sent manually from Finance."}</p>}
          <label className="setting">
            <span className="muted">{t("prof.payer")}</span>
            <span className="switch"><input type="checkbox" checked={payerOn} onChange={(e) => setPayerOn(e.target.checked)} /><span /></span>
          </label>
          {payerOn && (
            <div className="grid-2">
              <div className="field"><label htmlFor="py-n">{t("prof.payerName")}</label><input id="py-n" className="input" value={payerName} onChange={(e) => setPayerName(e.target.value)} placeholder={t("prof.payerNamePh")} /></div>
              <div className="field"><label htmlFor="py-c">{t("prof.payerContact")}</label><input id="py-c" className="input" value={payerContact} onChange={(e) => setPayerContact(e.target.value)} placeholder="@mama / +7 900 …" /></div>
            </div>
          )}
          {payerOn && (p.payerLinked ? (
            <p className="small text-ok m-0">✓ {t("payer.linked")}</p>
          ) : p.payerName ? (
            <div className="payerbox">
              <LinkMaker label={t("payer.make")} hint={t("payer.hint")} icon="send" make={payerLinkAction.bind(null, p.id)} kind="payer" vars={{ name: payerFirst(p.payerName), teacher: p.teacherName }} />
            </div>
          ) : <p className="hint m-0">{t("payer.saveFirst")}</p>)}
          <div className="flex items-center gap-3">
            <button className="btn primary sm" disabled={pending || !!invalid} onClick={save}>{t("common.save")}</button>
            {invalid && <span role="alert" className="small text-bad">{lang === "ru" ? "Введите цену в целых рублях" : "Enter whole roubles"}</span>}
            {saved && <span className="small text-ok">✓ {t("common.saved")}</span>}
          </div>
        </div>
      </details>
      <div className="paymonth small muted">{t("prof.thisMonth")} <b>{earnedMonth}</b> {t("prof.earnedWord")}</div>

      <Dialog open={newPack} onClose={() => setNewPack(false)} title={t("prof.newPack")}>
        <label className="flex items-center gap-2 mb-3"><input type="checkbox" className="check" checked={np.gift} onChange={e => setNp({ ...np, gift: e.target.checked })} />
          {lang === "ru" ? "Бесплатный абонемент" : "Complimentary pack"}
        </label>
        <span className="flabel">{t("pay.newPackLessons")}</span>
        <div className="chips" role="radiogroup" aria-label={t("pay.newPackLessons")}>
          {[4, 8, 12].map((n) => (
            <label key={n} className="chip"><input type="radio" name="np-n" checked={!np.other && np.n === n} onChange={() => setNp({ ...np, n, raw: "", price: packPrice(n), other: false })} /><span>{n} {n === 4 ? t("pay.lessons4") : t("prof.lessons")}</span></label>
          ))}
          <label className="chip"><input type="radio" name="np-n" checked={np.other} onChange={() => setNp({ ...np, other: true })} /><span>{t("pay.other")}</span></label>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3">
          {np.other && <div className="field"><label htmlFor="np-n">{t("prof.packLessons")}</label><input id="np-n" className="input" inputMode="numeric" value={np.n || ""} onChange={(e) => { const n = renewalCount(e.target.value); setNp({ ...np, n, raw: "", price: packPrice(n) }); }} /></div>}
          {!np.gift && <><div className="field"><label htmlFor="np-p">{t("prof.packPrice")}</label><input id="np-p" className="input" inputMode="numeric" value={np.raw || np.price || ""} onChange={(e) => setNp({ ...np, raw: e.target.value, price: renewalAmount(e.target.value) })} /></div>
          <div className="field"><label htmlFor="np-s">{lang === "ru" ? "Дата оплаты для уже оплаченного пакета" : "Payment date for a paid pack"}</label><input id="np-s" type="date" max={p.today} className="input" value={np.start} onChange={(e) => setNp({ ...np, start: e.target.value })} /></div></>}
        </div>
        {!np.gift && !!np.raw && !np.price && <p role="alert" className="text-bad">{lang === "ru" ? "Введите сумму в целых рублях" : "Enter whole roubles"}</p>}
        {!np.gift && <p className="hint mt-3 mb-0">{np.n > 0 && np.price > 0 ? `${Math.round(np.price / np.n).toLocaleString("ru-RU")} ₽ / ${t("prof.lessonShort")} · ` : ""}{t("pay.newPackPriceHint")} {t("prof.newPackHint")}</p>}
        {error && <div className="alert mt-3">{error}</div>}
        <div className="actions">
          <button className="btn secondary" onClick={() => setNewPack(false)}>{t("common.cancel")}</button>
          {!np.gift && <button className="btn primary" disabled={pending || !(np.n > 0 && np.n <= 100 && np.price > 0 && np.price < 10000000)} onClick={() => run(() => requestPackPayment(p.id, np.n, np.price, p.pack?.id ?? null), () => setNewPack(false))}>{t("prof.requestPay")}</button>}
          <button className="btn secondary" disabled={pending || (!np.gift && (!np.start || !np.price)) || !(np.n > 0 && np.n <= 100)} onClick={() => run(() => addPack(p.id, np.n, np.gift ? 0 : np.price, np.gift ? undefined : np.start, np.operation, p.pack?.id ?? null, np.gift), () => setNewPack(false))}>{np.gift ? (lang === "ru" ? "Добавить бесплатно" : "Add for free") : t("prof.addPack")}</button>
        </div>
      </Dialog>
    </section>
  );
}

export function DeleteStudent({ id, name }: { id: string; name: string }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [pending, start] = useTransition();
  return (
    <>
      <button className="btn plain" style={{ color: "var(--bad)" }} onClick={() => setOpen(true)}>{t("prof.delete")}</button>
      <Dialog open={open} onClose={() => setOpen(false)} title={t("prof.deleteQ")}>
        <p className="muted mt-0">{t("prof.deleteHint")}</p>
        <div className="field"><label htmlFor="dl">{t("prof.deleteType", { name })}</label><input id="dl" className="input" value={typed} onChange={(e) => setTyped(e.target.value)} /></div>
        <div className="actions">
          <button className="btn secondary" onClick={() => setOpen(false)}>{t("common.cancel")}</button>
          <button className="btn danger" disabled={pending || typed.trim() !== name} onClick={() => start(() => deleteStudent(id))}>{t("common.delete")}</button>
        </div>
      </Dialog>
    </>
  );
}

/** «Отправить фидбэк» из анкеты: сохраняется в историю, ученик видит его в «Прогрессе». */
export function FeedbackForm({ studentId }: { studentId: string }) {
  const { t } = useT();
  const router = useRouter();
  const [text, setText] = useState("");
  const [done, setDone] = useState(false);
  const [pending, start] = useTransition();
  return (
    <section className="card sm mb-4">
      <p className="cardtitle">{t("fb.new")}</p>
      <textarea className="textarea" rows={3} value={text} onChange={(e) => { setText(e.target.value); setDone(false); }} placeholder={t("fb.ph")} />
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="button" className="btn primary sm" disabled={pending || !text.trim()} onClick={() => start(async () => { const r = await addFeedback(studentId, text); if (r.ok) { setText(""); setDone(true); router.refresh(); } })}>
          <Icon name="send" size="sm" />{t("fb.send")}
        </button>
        {done ? <span className="small text-ok">✓ {t("fb.sent")}</span> : <span className="hint">{t("fb.hint")}</span>}
      </div>
    </section>
  );
}

/** Значок «бот не подключён» в анкете: нажать — попросить ученика подключить Telegram-бот. */
export function TgAsk({ id }: { id: string }) {
  const { t } = useT();
  const { pending, error, run } = useRun();
  const [sent, setSent] = useState(false);
  return (
    <span className="tgchip">
      <span className="tgchip-ic"><Icon name="telegram" size="sm" /></span>
      <span>{t("prof.tgOff")}</span>
      <button type="button" className="tgchip-act" title={t("prof.tgAskHint")} disabled={pending || sent} onClick={() => run(() => requestTgConnect(id), () => setSent(true))}>{sent ? t("prof.tgAsked") : t("prof.tgAsk")}</button>
      {error && <span className="small text-bad">{error}</span>}
    </span>
  );
}
