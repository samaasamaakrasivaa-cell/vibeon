"use client";
import { youtubeClip } from "@/lib/class/video";
import { VideoRoom } from "../class/VideoRoom";
import { YouTubeClip } from "./YouTubeClip";
import { useContext, useRef, useState } from "react";
import { useT } from "@/lib/i18n/client";
import type { TaskOptions } from "@/lib/tasks/catalog";
import { fmtTime, videoEmbed } from "@/lib/tasks/parse";
import { Icon } from "../Icon";

/** Один и тот же плеер в конструкторе, уроке и домашнем задании. */
export function TaskVideo({ title, options }: { title: string; options: TaskOptions }) {
  const { t } = useT();
  const room = useContext(VideoRoom);
  const video = useRef<HTMLVideoElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [failed, setFailed] = useState(false);
  const [playError, setPlayError] = useState(false);
  const src = options.src?.trim() ?? "";
  const start = options.clipStart ?? 0;
  const end = options.clipEnd && options.clipEnd > start ? options.clipEnd : undefined;
  const source = videoEmbed(src, { start, end });
  if (!source) return <div className="tk-empty"><Icon name="video" />{t("tk.noVideo")}</div>;

  const clip = youtubeClip(options);
  if (clip && (room || clip.start || clip.end)) {
    return <YouTubeClip key={JSON.stringify([room?.id,room?.slot,clip,title])} clip={clip} title={title || t("bld.clip")}/>;
  }
  const hasTime = !!(start || end);
  const automatic = source.timing === "clip" && !failed;
  const launch = () => {
    const player = video.current;
    if (player) {
      player.currentTime = start;
      void player.play().catch(error => {
        if (error.name !== "AbortError") setPlayError(true);
      });
    } else if (frame.current) {
      // Перезапуск всегда использует текущие границы. Автозапуск только по нажатию.
      const url = new URL(source.src);
      url.searchParams.set("autoplay", source.host === "rutube" ? "true" : "1");
      frame.current.src = url.href;
    }
  };
  const keepInClip = (player: HTMLVideoElement) => {
    // У некоторых кодеков позиция после seek округляется до ближайшего кадра.
    if (player.currentTime < start - 0.02 && start < player.duration) player.currentTime = start;
    if (end && player.currentTime >= end) {
      player.pause();
      if (player.currentTime > end + 0.02) player.currentTime = end;
    }
  };
  return <div className="flex flex-col gap-2">
    {(hasTime || automatic) && <div className="flex flex-wrap items-center gap-2">
      {automatic && <button type="button" className="btn tinted sm" onClick={launch}>
        <span aria-hidden="true">▶</span>{hasTime ? t("tk.playClip") : t("tk.playVideo")}
      </button>}
      {hasTime && <span className="small muted flex items-center gap-1">
        <Icon name="clock" size="sm" />
        {end ? t(automatic ? "tk.clip" : "tk.manualClip", { a: fmtTime(start), b: fmtTime(end) })
          : t("tk.clipFrom", { a: fmtTime(start) })}
      </span>}
    </div>}
    {failed && <p className="small text-bad m-0" role="alert">{t("tk.videoFailed")}</p>}
    {source.kind === "file" && !failed && <video key={source.src} ref={video} src={source.src} controls playsInline
      className="tk-img" preload="metadata" onError={() => setFailed(true)}
      onLoadedMetadata={({ currentTarget: player }) => {
        if (start >= player.duration) setPlayError(true);
        else {
          setPlayError(false);
          if (start) player.currentTime = start;
        }
      }}
      onPlay={({ currentTarget: player }) => {
        if (start >= player.duration) { player.pause(); setPlayError(true); return; }
        setPlayError(false);
        if (player.currentTime < start || (end && player.currentTime >= end)) player.currentTime = start;
      }}
      onSeeked={event => keepInClip(event.currentTarget)}
      onTimeUpdate={event => keepInClip(event.currentTarget)} />}
    {playError && !failed && <p className="small text-bad m-0" role="alert">{t("tk.clipFailed")}</p>}
    {source.kind === "iframe" && <iframe ref={frame} src={source.src} className="tk-video"
      allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowFullScreen title={title || t("bld.clip")} />}
    {(source.kind !== "file" || failed) && <a className="btn tinted sm self-start" href={src} target="_blank" rel="noopener noreferrer">
      <Icon name="link" size="sm" />{t("tk.openVideo")}
    </a>}
  </div>;
}
