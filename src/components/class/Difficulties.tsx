"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { attemptKey, type Difficulty, type DifficultySnapshot } from "@/lib/class/difficulties";
import { builderRevision } from "@/lib/tasks/builder-revision";
import { testRoundToken } from "@/lib/tasks/test-result";
import { topicLabel } from "@/lib/tasks/tags";
import { useT } from "@/lib/i18n/client";
import type { ClassData } from "./ClassRoom";
import type { Answers } from "../tasks/store";
import styles from "./Difficulties.module.css";

export function useDifficulties(d: ClassData, answers: Record<string, Answers>, connected: boolean,
  resetTick: Record<string, number>, generation: (task: string, sid: string) => number) {
  const { lang } = useT();
  const en = lang === "en";
  const url = d.role === "teacher" && !d.preview ? `/api/class/${d.id}/difficulties` : "";
  const key = JSON.stringify([url, d.me.id, d.templateId, d.live.templatePinnedAt, d.materialRevision, resetTick]);
  const [data, setData] = useState<{ key: string; value: DifficultySnapshot & { generations: Record<string, Record<string, number>> } }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const snapshot = data?.key === key ? data.value : undefined;
  const seq = useRef(0);
  const writing = useRef(false);
  const [retryRead, setRetryRead] = useState(0);
  const refresh = useCallback(async () => {
    if (!url || writing.current) return;
    const n = ++seq.current;
    try {
      const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw Error();
      const value = await response.json();
      if (seq.current === n) { setData({ key, value }); setError(""); }
    } catch { if (seq.current === n) setError("read"); }
  }, [key, url]);
  useEffect(() => {
    if (!url) return;
    void refresh();
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      seq.current++;
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [refresh, connected, url, retryRead, d]);

  function scope(task: ClassData["tasks"][number], sid: string) {
    const member = d.group?.members.find(m => m.sid === sid);
    if (!d.templateId || (d.group ? !member : sid !== d.student?.id)) return;
    const lesson = member?.instanceId ?? d.id;
    return { lesson, sid, task: task.id, template: task.sourceTemplateId ?? d.templateId, pin: d.live.templatePinnedAt ?? 0,
      revision: builderRevision(task.options) ?? null, generation: Math.max(generation(task.id, sid), snapshot?.generations[lesson]?.[task.id] ?? 0),
      round: testRoundToken(answers[sid]?.[task.id]), reset: snapshot?.resets[JSON.stringify([lesson, task.id])] ?? "" };
  }
  const flags = snapshot?.flags ?? [];
  const name = (sid: string) => d.group?.members.find(m => m.sid === sid)?.name ?? d.student?.name ?? "";
  const slot = (task: ClassData["tasks"][number], sid: string | null, homework = false, whole = false) => {
    const a = url && sid && scope(task, sid);
    if (!a) return null;
    const active = flags.filter(f => !f.archived && attemptKey(f) === attemptKey(a));
    return (index: number, menu = false, option?: number) => {
      const existing = active.find(f => f.index === index && f.option === option && !!f.whole === whole)
        ?? (whole ? active.find(f => !f.whole) : undefined);
      const target = JSON.stringify([attemptKey(a), index, option, existing?.index]);
      const failed = error === target || error === "read";
      const suffix = " · " + name(a.sid) + (whole && (!existing || existing.whole)
        ? "" : " · №" + ((existing?.index ?? index) + 1)) + (option === undefined ? "" : " · " + String.fromCharCode(65 + option));
      const label = (failed ? (en ? "Could not save or load. Retry" : "Не удалось сохранить или загрузить. Повторить")
        : existing ? (en ? "Remove difficulty flag" : "Снять отметку «Было затруднение»")
          : (en ? "Had difficulty" : "Было затруднение")) + suffix;
      const toggle = async () => {
        if (writing.current) return;
        if (!snapshot || error === "read") return refresh();
        writing.current = true;
        const n = ++seq.current;
        setBusy(target);
        try {
          const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...a, index: existing?.index ?? index, option, homework,
              whole: existing ? existing.whole : whole || undefined, on: !existing, id: existing?.id }), signal: AbortSignal.timeout(8000) });
          if (!response.ok) throw Error();
          const value = await response.json();
          if (seq.current === n) { setData({ key, value }); setError(""); }
        } catch { setError(target); }
        finally {
          writing.current = false;
          setBusy("");
          if (seq.current !== n) setRetryRead(i => i + 1);
        }
      };
      const action = failed ? (en ? "Retry" : "Повторить") : existing ? (en ? "Remove flag" : "Снять отметку")
        : (en ? "Mark difficulty" : "Отметить как затруднение");
      const control = <button type="button" className={menu ? styles.menuFlag : styles.flag}
        data-difficulty={menu ? undefined : index} data-menu-flag={menu ? index : undefined} aria-label={menu ? action + suffix : label} title={label}
        aria-pressed={!!existing} aria-invalid={failed} disabled={!!busy || (!snapshot && !failed)}
        onMouseDown={e => e.preventDefault()} onClick={e => { e.stopPropagation(); void toggle(); }}>
        {failed ? "!" : busy === target ? "…" : <svg aria-hidden="true" viewBox="0 0 20 20" width="15" height="15"
          fill={existing ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
          <path d="M4 18V3q3-2 6 0t6 0v9q-3 2-6 0t-6 0" /></svg>}
        {menu && action}
      </button>;
      return { control, marked: !!existing, failed };
    };
  };
  const list = (go: (flag: Difficulty) => void) => !url ? null : <>
    {error && <p role="alert" className="small">{en ? "Could not sync difficulty flags" : "Не удалось обновить флажки"}
      <button type="button" className="btn sm plain" onClick={() => { setError(""); void refresh(); }}>{en ? "Refresh" : "Обновить"}</button></p>}
    {!!flags.length && <details className={styles.list}>
      <summary>{en ? "Difficulties" : "Затруднения"} · {flags.length}</summary>
      {flags.map(f => {
        const task = d.tasks.find(t => t.id === f.task && !t.hidden && (t.section === "lesson" || t.section === "homework"));
        const a = task && scope(task, f.sid);
        const current = !f.archived && a && attemptKey(a) === attemptKey(f);
        const title = <>{f.title || f.type}{!f.whole && " · №" + (f.index + 1)}{f.option !== undefined && " · " + String.fromCharCode(65 + f.option)}
          <small>{[name(f.sid), new Date(f.at).toLocaleDateString(en ? "en-GB" : "ru-RU"),
            topicLabel(f.itemTopic, f.itemTopic, lang) || topicLabel(f.topic, f.topicName, lang)].filter(Boolean).join(" · ")}</small></>;
        return current ? <button key={f.id} type="button" onClick={() => go(f)}>{title}</button>
          : <div key={f.id}>{title}<small>{en ? "Archive" : "Архив"}</small></div>;
      })}
    </details>}
  </>;
  return { slot, list };
}
