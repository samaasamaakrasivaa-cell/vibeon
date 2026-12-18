"use client";
import { useEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { fmtTime, parseTime, videoEmbed } from "@/lib/tasks/parse";
import { Icon } from "../Icon";

/** Исходник нужен для выбора границ по кадру. Сам отрывок играет в карточке задания. */
export function VideoClip({ src, start, end, onChange }: { src: string; start?: number; end?: number; onChange: (v: { clipStart?: number; clipEnd?: number }) => void }) {
  const { t } = useT();
  const v = videoEmbed(src);
  const [dur, setDur] = useState<number | null>(null);
  const [now, setNow] = useState<number | null>(null);
  const [manual, setManual] = useState("");
  const frame = useRef<HTMLIFrameElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const yt = v?.host === "youtube" ? /embed\/([\w-]{11})/.exec(v.src)?.[1] : null;

  // YouTube: плеер присылает infoDelivery с duration и currentTime, если «подписаться» сообщением listening
  useEffect(() => {
    if (!yt) return;
    const onMsg = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.origin !== "https://www.youtube.com") return;
      try {
        const d = JSON.parse(String(e.data));
        const i = d?.info ?? {};
        if (typeof i.duration === "number" && i.duration > 0) setDur(Math.ceil(i.duration));
        if (typeof i.currentTime === "number") setNow(i.currentTime);
      } catch { /* не JSON */ }
    };
    window.addEventListener("message", onMsg);
    const ping = setInterval(() => frame.current?.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: "clip", channel: "widget" }), "https://www.youtube.com"), 1000);
    return () => { window.removeEventListener("message", onMsg); clearInterval(ping); };
  }, [yt]);

  if (!v) return <p className="small text-bad m-0" role="alert">{t("bld.videoInvalid")}</p>;
  const max = dur ?? Math.min(86399, Math.max(Number(manual) * 60 || 3600, (start ?? 0) + 1, end ?? 0));
  const s = Math.min(start ?? 0, max - 1), e = Math.min(end && end > s ? end : max, max);
  const set = (a: number, b: number) => onChange({ clipStart: a > 0 ? Math.round(a) : undefined, clipEnd: b < max || (dur === null && end) ? Math.round(b) : undefined });
  const pauseSource = () => {
    video.current?.pause();
    frame.current?.contentWindow?.postMessage(JSON.stringify({ event: "command", func: "pauseVideo", args: [] }), "https://www.youtube.com");
  };
  const seek = (x: number) => {
    pauseSource();
    if (video.current) video.current.currentTime = x;
    if (yt) frame.current?.contentWindow?.postMessage(JSON.stringify({ event: "command", func: "seekTo", args: [x, true] }), "https://www.youtube.com");
  };
  const canMark = now !== null; // текущее место известно — можно ставить начало и конец по плееру
  const field = (val: number | undefined, put: (x: number) => void, label: string) => (
    <label className="vclip-f"><span className="small muted">{label}</span>
      <input className="input" defaultValue={val === undefined ? "" : fmtTime(val)} key={val ?? "empty"} placeholder="—"
        onFocus={event => event.currentTarget.select()}
        onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }}
        onBlur={event => {
          const input = event.currentTarget;
          if (input.value === input.defaultValue) return;
          const value = Math.round(parseTime(input.value));
          if (Number.isFinite(value)) put(Math.max(0, Math.min(dur ?? 86399, value)));
          input.value = input.defaultValue;
        }} aria-label={label} />
    </label>
  );
  const manualOnly = v.timing === "manual";
  return (
    <div className="vclip">
      <div className="flex items-center gap-2"><Icon name="clock" size="sm" /><b className="small grow">{t(manualOnly ? "bld.manualTimes" : "bld.clip")}</b>
        {(start || end) ? <button type="button" className="btn plain sm" onClick={() => onChange({ clipStart: undefined, clipEnd: undefined })}>{t("bld.clipAll")}</button> : null}
      </div>
      {manualOnly && <p className="small muted m-0">{t(v.kind === "external" ? "bld.videoExternal" : "bld.videoManual")}</p>}
      {(yt || v.kind === "file") && <span className="small muted">{t("bld.clipSource")}</span>}
      {yt && <iframe ref={frame} src={`https://www.youtube.com/embed/${yt}?enablejsapi=1&rel=0`} title={t("bld.clip")} className="vclip-player" allow="autoplay; encrypted-media; picture-in-picture" allowFullScreen />}
      {v.kind === "file" && <video ref={video} src={src} controls preload="metadata" className="vclip-player"
        onLoadedMetadata={(ev) => { const x = ev.currentTarget.duration; if (Number.isFinite(x) && x > 0) setDur(Math.ceil(x)); }}
        onTimeUpdate={(ev) => setNow(ev.currentTarget.currentTime)} />}
      {(yt || v.kind === "file") && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn secondary sm" disabled={!canMark} onClick={() => set(Math.min(now!, e - 1), e)}>⟦ {t("bld.clipMarkStart")}</button>
          <button type="button" className="btn secondary sm" disabled={!canMark} onClick={() => { pauseSource(); set(s, Math.max(now!, s + 1)); }}>{t("bld.clipMarkEnd")} ⟧</button>
          <span className="small muted">{canMark ? t("bld.clipNow", { t: fmtTime(now!) }) : t("bld.clipPlay")}</span>
        </div>
      )}
      {!manualOnly && <div className="vclip-range">
        <input type="range" min={0} max={max} step={1} value={s} onChange={(ev) => { const x = Math.min(Number(ev.target.value), e - 1); set(x, e); seek(x); }} aria-label={t("bld.clipFrom")} />
        <input type="range" min={0} max={max} step={1} value={e} onChange={(ev) => { const x = Math.max(Number(ev.target.value), s + 1); set(s, x); seek(x); }} aria-label={t("bld.clipTo")} />
        <div className="vclip-sel" style={{ left: `${(s / max) * 100}%`, right: `${100 - (e / max) * 100}%` }} />
        {now !== null && <div className="vclip-now" style={{ left: `${Math.min(100, (now / max) * 100)}%` }} />}
      </div>}
      <div className="flex flex-wrap items-end gap-3">
        {field(start ?? 0, x => {
          const value = Math.min(x, (dur ?? 86400) - 1);
          onChange({ clipStart: value || undefined, clipEnd: end && end > value ? end : undefined });
          seek(value);
        }, t("bld.clipFrom"))}
        {field(end ?? dur ?? undefined, x => {
          const value = x ? Math.max(x, s + 1) : undefined;
          onChange({ clipEnd: value });
          if (value) seek(value);
        }, t("bld.clipTo"))}
        <span className="small muted pb-2">{dur ? t("bld.clipLen", { d: fmtTime(dur) }) : null}</span>
        {(start || end) && (yt || v.kind === "file") ? <button type="button" className="btn plain sm" onClick={() => seek(s)}>{t("bld.clipFromStart")}</button> : null}
      </div>
      {!manualOnly && !dur && v.kind !== "file" && (
        <label className="flex items-center gap-2 small muted">{t("bld.clipManual")}<input className="input" style={{ width: 80 }} inputMode="numeric" value={manual} onChange={(ev) => setManual(ev.target.value.replace(/[^\d]/g, ""))} /></label>
      )}
      {v.timing === "start" && <p className="small muted m-0">{t("bld.clipNoEnd")}</p>}
    </div>
  );
}
