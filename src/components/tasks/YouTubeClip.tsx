"use client";
import { useEffect, useRef, useState } from "react";
import { timeline, type Clip } from "@/lib/class/video";
import { fmtTime } from "@/lib/tasks/parse";
import { useT } from "@/lib/i18n/client";
import { useVideoRoom } from "../class/VideoRoom";

type Selection = { videoId: string; startSeconds: number; endSeconds?: number };
type Player = {
  cueVideoById: (selection: Selection) => void;
  loadVideoById: (selection: Selection) => void;
  mute: () => void;
  unMute: () => void;
  pauseVideo: () => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  destroy: () => void;
};
type Api = { Player: new (node: HTMLElement, config: Record<string, unknown>) => Player };
let loading: Promise<Api> | undefined;
function youtube() {
  const w = window as Window & { YT?: Api; onYouTubeIframeAPIReady?: () => void };
  if (w.YT?.Player) return Promise.resolve(w.YT);
  if (!loading)
    loading = new Promise<Api>((resolve, reject) => {
      const tag = document.createElement("script");
      const previous = w.onYouTubeIframeAPIReady;
      const fail = () => {
        loading = undefined;
        tag.remove();
        reject(Error("iframe api"));
      };
      const timeout = setTimeout(fail, 15000);
      w.onYouTubeIframeAPIReady = () => {
        clearTimeout(timeout);
        if (w.YT?.Player) resolve(w.YT);
        else fail();
        previous?.();
      };
      tag.onerror = () => {
        clearTimeout(timeout);
        fail();
      };
      tag.src = "https://www.youtube.com/iframe_api";
      document.head.appendChild(tag);
    });
  return loading;
}

export function YouTubeClip({ clip, title }: { clip: Clip; title: string }) {
  const { t, lang } = useT();
  const label = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const { room, snapshot, send, busy, failed, recovering, retry } = useVideoRoom();
  const holder = useRef<HTMLDivElement>(null);
  const [player, setPlayer] = useState<Player>();
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  const [blocked, setBlocked] = useState(false);
  const [position, setPosition] = useState(clip.start);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [seek, setSeek] = useState<number>();
  const { videoId, start, end } = clip;
  const shared = snapshot?.playback;
  const following = !!shared && !room?.teacher;
  const pausedForSync = !!shared && (!room?.connected || failed || recovering);
  const corrections = useRef<number[]>([]);
  const previousShared = useRef(false);
  const intent = useRef({ position: start, playing: false });
  const issued = useRef(0);
  const events = useRef<(state: number) => void>(() => {});

  useEffect(() => {
    let disposed = false;
    let instance: Player | undefined;
    const root = holder.current!;
    const timeout = setTimeout(() => setError(true), 22000);
    void youtube()
      .then((api) => {
        if (disposed) return;
        const node = document.createElement("div");
        root.replaceChildren(node);
        instance = new api.Player(node, {
          host: "https://www.youtube-nocookie.com",
          videoId,
          width: "100%",
          height: "100%",
          playerVars: {
            origin: location.origin,
            rel: 0,
            playsinline: 1,
            controls: 0,
            disablekb: 1,
            start,
            ...(end ? { end } : {}),
          },
          events: {
            onReady: ({ target }: { target: Player }) => {
              if (disposed) return;
              clearTimeout(timeout);
              const frame = root.querySelector("iframe");
              if (frame) frame.title = title;
              setPlayer(target);
              setError(false);
              setDuration(target.getDuration());
            },
            onStateChange: ({ data }: { data: number }) => {
              if (!disposed) events.current(data);
            },
            onAutoplayBlocked: () => {
              if (!disposed) setBlocked(true);
            },
            onError: () => {
              if (!disposed) setError(true);
            },
          },
        });
      })
      .catch(() => {
        if (!disposed) setError(true);
      });
    return () => {
      disposed = true;
      clearTimeout(timeout);
      instance?.destroy();
      root.replaceChildren();
    };
  }, [videoId, start, end, title, reload]);

  function apply(at: number, play: boolean) {
    if (!player) return;
    const pos = at < start || (end && at >= end) ? start : at;
    intent.current = { position: pos, playing: play };
    issued.current = Date.now();
    setPosition(pos);
    setPlaying(play);
    setBlocked(false);
    const selection = { videoId, startSeconds: pos, ...(end ? { endSeconds: end } : {}) };
    if (play) player.loadVideoById(selection);
    else {
      player.pauseVideo();
      player.cueVideoById(selection);
    }
  }

  function control(at: number, play: boolean) {
    if (following || pausedForSync || busy) return;
    if (shared) send({ position: at, playing: play });
    else apply(at, play);
  }

  useEffect(() => {
    if (!player) return;
    if (pausedForSync) {
      player.pauseVideo();
      setPlaying(false);
      return;
    }
    if (shared) {
      const target = timeline(clip, shared, Date.now());
      apply(target.position, target.playing);
    } else if (previousShared.current || !issued.current) apply(start, false);
    previousShared.current = !!shared;
  }, [player, shared, pausedForSync]);

  // A provider can return an earlier keyframe or reject an out-of-range
  // start. Fail closed instead of repeatedly reloading the same video.
  function correct(at: number) {
    const now = Date.now();
    corrections.current = corrections.current.filter((t) => now - t < 5000);
    if (corrections.current.length >= 3) {
      intent.current.playing = false;
      player?.pauseVideo();
      setPlaying(false);
      setError(true);
      return;
    }
    corrections.current.push(now);
    apply(at, true);
  }

  function finish() {
    if (!intent.current.playing) return;
    apply(start, false);
    if (shared && room?.teacher && !busy) send({ position: start, playing: false });
  }
  events.current = (state) => {
    if (!player) return;
    const current = player.getCurrentTime();
    if (player.getDuration()) setDuration(player.getDuration());
    if (state === 0) {
      finish();
      return;
    }
    if (duration && start >= duration && state === 1) {
      player.pauseVideo();
      setError(true);
      return;
    }
    if (state === 1) {
      if (pausedForSync || (shared && !timeline(clip, shared, Date.now()).playing)) {
        apply(position, false);
        return;
      }
      if (current < start - 0.05 || (end && current >= end)) {
        correct(shared ? timeline(clip, shared, Date.now()).position : start);
        return;
      }
      intent.current.playing = true;
      setPlaying(true);
      setBlocked(false);
    }
    if (state === 2 && intent.current.playing && Date.now() - issued.current > 500) {
      if (end && current >= end - 0.05) finish();
      else if (shared && room?.teacher) control(current, false);
      else {
        setPlaying(false);
        intent.current.playing = false;
        if (following) setBlocked(true);
      }
    }
  };
  useEffect(() => {
    if (!player || !playing || blocked) return;
    // Local player clock only. No network polling and no updates to answers.
    const timer = setInterval(() => {
      const now = Date.now();
      const target = shared && timeline(clip, shared, now);
      if (target && !target.playing) {
        finish();
        return;
      }
      if (player.getPlayerState() !== 1) {
        if (now - issued.current > 4500 && player.getPlayerState() !== 3) setBlocked(true);
        return;
      }
      const at = player.getCurrentTime();
      if (end && at >= end) {
        finish();
        return;
      }
      if (at < start - 0.05 || (target && Math.abs(at - target.position) > 1.5 && now - issued.current > 2500)) {
        correct(target?.position ?? start);
        return;
      }
      setPosition(Math.max(start, at));
    }, 100);
    return () => clearInterval(timer);
  }, [player, playing, blocked, shared]);
  const limit = end && duration ? Math.min(end, duration) : (end ?? duration);
  const disabled = !player || busy || pausedForSync || error;
  return (
    <div className="flex flex-col gap-2" data-youtube-clip>
      {room && (
        <div className="flex flex-wrap items-center gap-2">
          {room.teacher ? (
            <label className="small flex gap-2 items-center">
              <input
                type="checkbox"
                checked={!!shared}
                disabled={!snapshot || !room.connected || failed || recovering || busy || !player}
                onChange={() => send(shared ? null : { position: start, playing: false })}
              />
              {label("Совместный просмотр", "Watch together")}
            </label>
          ) : (
            shared && (
              <span className="small muted">{label("Управляет преподаватель", "Teacher controls playback")}</span>
            )
          )}
          {failed && (
            <button className="btn plain sm" type="button" onClick={retry}>
              {label("Повторить синхронизацию", "Retry sync")}
            </button>
          )}
          {pausedForSync && <span role="status">{label("Ожидаем связь", "Waiting for connection")}</span>}
        </div>
      )}
      <div className="tk-video overflow-hidden" style={{ minHeight: 200 }} ref={holder} />
      {error ? (
        <div role="alert">
          {t("tk.clipFailed")}{" "}
          <button
            type="button"
            className="btn tinted sm"
            onClick={() => {
              setPlayer(undefined);
              setMuted(false);
              corrections.current = [];
              issued.current = 0;
              setError(false);
              setReload((n) => n + 1);
            }}
          >
            {label("Повторить", "Retry")}
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {blocked && (
            <button
              className="btn primary sm"
              type="button"
              disabled={disabled}
              onClick={() => {
                const goal = shared && timeline(clip, shared, Date.now());
                apply(goal?.position ?? position, goal?.playing ?? true);
              }}
            >
              {label("Нажмите для воспроизведения", "Click to play")}
            </button>
          )}
          {!following && (
            <>
              <button
                type="button"
                className="btn tinted sm"
                disabled={disabled}
                onClick={() => control(position, !playing)}
              >
                {playing ? label("Пауза", "Pause") : label("Воспроизвести", "Play")}
              </button>
              <button type="button" className="btn plain sm" disabled={disabled} onClick={() => control(start, true)}>
                {start || end ? t("tk.playClip") : t("tk.playVideo")}
              </button>
              {limit > start && (
                <input
                  type="range"
                  aria-label={label("Позиция видео", "Video position")}
                  min={start}
                  max={limit}
                  step="0.1"
                  className="min-w-0 max-w-full flex-1"
                  disabled={disabled}
                  value={seek ?? position}
                  onChange={(e) => setSeek(Number(e.target.value))}
                  onPointerCancel={() => setSeek(undefined)}
                  onBlur={() => setSeek(undefined)}
                  onKeyUp={() => {
                    if (seek != null) {
                      control(seek >= limit ? start : seek, playing && seek < limit);
                      setSeek(undefined);
                    }
                  }}
                  onPointerUp={(e) => {
                    const value = Number(e.currentTarget.value);
                    control(value >= limit ? start : value, playing && value < limit);
                    setSeek(undefined);
                  }}
                />
              )}
            </>
          )}
          <button
            type="button"
            className="btn plain sm"
            disabled={!player}
            onClick={() => {
              if (muted) player?.unMute();
              else player?.mute();
              setMuted(!muted);
            }}
          >
            {muted ? label("Включить звук", "Unmute") : label("Выключить звук", "Mute")}
          </button>
          <span className="small muted">
            {fmtTime(seek ?? position)}
            {limit > 0 && " / " + fmtTime(limit)}
          </span>
        </div>
      )}
    </div>
  );
}
