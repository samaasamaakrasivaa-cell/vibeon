"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Invitation } from "@/lib/class/delivery";
import styles from "./ClassRoom.module.css";

export const hint = (id: unknown) => {
  if (typeof id === "string") window.dispatchEvent(new CustomEvent("class-invite", { detail: id }));
};

type Props = {
  en: boolean;
  lesson?: string;
  blocked?: boolean;
  safeExit?: () => Promise<boolean>;
  apply?: (invite: Invitation) => void;
  visible?: (invite: Invitation) => boolean;
};

function unsafe() {
  return (
    document.hidden ||
    !!document.querySelector('dialog[open],[aria-modal="true"],[role="dialog"],[data-local-audio]') ||
    !!document.activeElement?.matches("textarea,input,[contenteditable=true]")
  );
}

// The wake-up has no destination. Resolve it again with the current session
// on every transition, including explicit acceptance from an older room.
export function ClassInvite(props: Props) {
  const router = useRouter();
  const latest = useRef(props);
  latest.current = props;
  const [offer, setOffer] = useState<string>();
  const [busy, setBusy] = useState(false);
  const accept = useRef<() => void>(() => {});
  useEffect(() => {
    let stopped = false;
    let current = "";
    let lastAt = 0;
    let transitioning = false;
    let timeout: ReturnType<typeof setTimeout>;
    let retry: ReturnType<typeof setTimeout>;
    let edited = false;
    const edit = () => {
      edited = true;
    };
    const send = async (id: string, stage: string): Promise<Invitation | undefined> => {
      const res = await fetch("/api/class/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, stage, from: props.lesson }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return;
      return (await res.json()).invitation;
    };
    const handle = async (id: string, agreed = false) => {
      if (transitioning || stopped || document.hidden || (!agreed && current === id)) return;
      const start = performance.now();
      const item = await send(id, "delivered").catch(() => undefined);
      if (
        !item ||
        stopped ||
        item.at < lastAt ||
        (!agreed && current === id) ||
        performance.now() - start >= item.remaining ||
        document.hidden
      )
        return;
      lastAt = item.at;
      current = id;
      clearTimeout(timeout);
      clearTimeout(retry);
      setOffer(undefined);
      setBusy(false);
      const deadline = start + item.remaining;
      timeout = setTimeout(() => {
        setOffer(undefined);
        clearTimeout(retry);
      }, deadline - performance.now());
      const here = item.sameRoom;
      const wait = () => {
        setOffer(id);
        setBusy(agreed);
        void send(id, "waiting").catch(() => {});
        accept.current = () => void handle(id, true);
      };
      if (!here) {
        if (
          (!agreed && (props.lesson || item.elsewhere || location.pathname !== "/student" || edited)) ||
          latest.current.blocked ||
          unsafe()
        )
          return wait();
        if (latest.current.safeExit) {
          if (!(await latest.current.safeExit().catch(() => false))) return wait();
          // Flushing work can take seconds. Do not follow a stale or revoked target.
          const fresh = await send(id, "delivered").catch(() => undefined);
          if (!fresh || fresh.lesson !== item.lesson || fresh.at !== item.at) return;
        }
        if (stopped || id !== current || performance.now() >= deadline) return;
        if (unsafe() || latest.current.blocked) return wait();
        if (edited && !agreed) return wait();
        transitioning = true;
        router.push("/class/" + encodeURIComponent(item.lesson) + "?tab=" + item.tab);
        return;
      }
      if (latest.current.blocked || unsafe()) return wait();
      latest.current.apply?.(item);
      const check = async () => {
        if (stopped || current !== id || performance.now() >= deadline) return;
        if (!unsafe() && !latest.current.blocked && latest.current.visible?.(item)) {
          if (await send(id, "applied").catch(() => undefined)) return;
        }
        if (!stopped && current === id && performance.now() < deadline) retry = setTimeout(check, 1500);
      };
      retry = setTimeout(check, 250);
    };
    const wake = (event: Event) => void handle((event as CustomEvent<string>).detail);
    window.addEventListener("class-invite", wake);
    document.addEventListener("input", edit, true);
    return () => {
      stopped = true;
      clearTimeout(timeout);
      clearTimeout(retry);
      window.removeEventListener("class-invite", wake);
      document.removeEventListener("input", edit, true);
    };
  }, [props.lesson, router]);
  if (!offer) return null;
  return (
    <div role="status" className={styles.invite}>
      {busy
        ? props.en
          ? "Finish saving first"
          : "Сначала завершите сохранение"
        : props.en
          ? "Your teacher is calling you to class"
          : "Преподаватель приглашает в класс"}
      <button type="button" className="btn sm primary" onClick={() => accept.current()}>
        {props.en ? "Go to class" : "Перейти в класс"}
      </button>
      <button type="button" className="btn sm" onClick={() => setOffer(undefined)}>
        {props.en ? "Stay" : "Остаться"}
      </button>
    </div>
  );
}
