"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { hadWrongTry, progressOf } from "@/lib/tasks/progress";
import type { TaskOptions, TaskType } from "@/lib/tasks/catalog";
import { homeworkRewardFromScore, homeworkRewardFromSteps, type HomeworkRewardKind } from "@/lib/homework-reward";
import { useTaskAnswer, useTaskRole } from "../tasks/store";
import styles from "./HomeworkReward.module.css";

type RewardApi = {
  held: number;
  celebrate: (input: { key: string; from: DOMRect; kind: HomeworkRewardKind; once?: boolean }) => void;
};

const HomeworkRewardContext = createContext<RewardApi | null>(null);

export const useHomeworkReward = () => useContext(HomeworkRewardContext);
export const useHomeworkHeld = () => useContext(HomeworkRewardContext)?.held ?? 0;

export function heldHomeworkProgress(done: number, remaining: number, total: number, held: number) {
  if (held <= 0 || total <= 0) return { done, remaining };
  return { done: Math.max(0, done - held), remaining: Math.min(total, remaining + held) };
}

const art: Record<HomeworkRewardKind, string> = {
  great: '<svg viewBox="0 0 96 96" aria-hidden="true"><circle cx="48" cy="48" r="46" fill="#FFF4D6"/><path d="M48 14c6 12-1 19-7 24-6 6-11 12-11 22 0 11 8 19 18 19s18-8 18-19c0-8-4-15-10-20 7 3 12-3 11-12-5 5-11 7-15 4 4-7 3-12-4-18z" fill="#FF9F0A"/><path d="M48 36c3 7 0 11-3 14-3 3-5 6-5 11 0 6 4 10 8 10s8-4 8-10c0-4-2-7-4-10 3 1 6-1 5-6-3 3-5 3-7 2 2-4 2-7-2-11z" fill="#FFE08A"/></svg>',
  good: '<svg viewBox="0 0 96 96" aria-hidden="true"><circle cx="48" cy="48" r="46" fill="#E7F8EE"/><path d="M30 54c2-10 7-17 14-21 2 7-1 11-4 15 6-2 11 1 14 6l4-11c2-4 7-4 9-1 2 2 1 6 0 8l-5 7c5 1 9 5 9 11 0 7-6 11-14 11H40c-8 0-14-5-14-12 0-4 2-8 4-13z" fill="#34C759"/><path d="M62 30c4-2 8 1 9 5M67 25c4 0 8 3 8 7" fill="none" stroke="#0A84FF" stroke-width="3.2" stroke-linecap="round"/></svg>',
  weak: '<svg viewBox="0 0 96 96" aria-hidden="true"><circle cx="48" cy="48" r="46" fill="#EEF3FF"/><circle cx="48" cy="48" r="24" fill="#fff" stroke="#0A84FF" stroke-width="4"/><circle cx="39" cy="44" r="3.2" fill="#0A84FF"/><circle cx="57" cy="44" r="3.2" fill="#A55CF5"/><path d="M37 57c3.2 4 6.6 5.8 11 5.8s7.8-1.8 11-5.8" fill="none" stroke="#34C759" stroke-width="3.4" stroke-linecap="round"/></svg>',
  sent: '<svg viewBox="0 0 96 96" aria-hidden="true"><circle cx="48" cy="48" r="46" fill="#F3EAFE"/><circle cx="48" cy="48" r="24" fill="#fff" stroke="#A55CF5" stroke-width="4"/><circle cx="39" cy="44" r="3.2" fill="#0A84FF"/><circle cx="57" cy="44" r="3.2" fill="#A55CF5"/><path d="M37 58h22" fill="none" stroke="#0A84FF" stroke-width="3.4" stroke-linecap="round"/></svg>',
};

const colors = ["#34C759", "#0A84FF", "#A55CF5", "#FF9F0A", "#5E5CE6"];

function targetBar() {
  const phone = window.matchMedia("(max-width: 820px)").matches;
  const selector = phone ? "[data-homework-reward-phone] .hwbar" : "[data-homework-reward-side] .hwbar";
  return document.querySelector(selector) ?? document.querySelector("[data-homework-reward-plaque] .hwbar");
}

export function HomeworkRewardProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [held, setHeld] = useState(0);
  const [layer, setLayer] = useState<HTMLElement | null>(null);
  const played = useRef(new Set<string>());
  const layerRef = useRef<HTMLDivElement>(null);

  useEffect(() => { setLayer(document.body); }, []);

  const celebrate = useCallback((input: { key: string; from: DOMRect; kind: HomeworkRewardKind; once?: boolean }) => {
    if (!enabled) return;
    if (input.once !== false && played.current.has(input.key)) return;
    played.current.add(input.key);
    setHeld((count) => count + 1);
    const land = () => {
      const target = targetBar()?.closest("[data-homework-reward-phone], [data-homework-reward-side], [data-homework-reward-plaque]") ?? targetBar();
      target?.classList.remove(styles.pulse);
      void (target as HTMLElement | null)?.offsetWidth;
      target?.classList.add(styles.pulse);
      setHeld((count) => Math.max(0, count - 1));
    };
    const fly = layerRef.current;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const bar = targetBar();
    if (reduce || !fly || !bar) {
      land();
      return;
    }
    const to = bar.getBoundingClientRect();
    const startX = input.from.left + input.from.width / 2;
    const startY = input.from.top + input.from.height / 2;
    const endX = to.left + Math.min(to.width * 0.72, Math.max(16, to.width - 16));
    const endY = to.top + to.height / 2;
    const phone = window.matchMedia("(max-width: 820px)").matches;
    const midX = (startX + endX) / 2 + (phone ? 36 : 10);
    const midY = Math.min(startY, endY) - 84;
    const hero = document.createElement("div");
    hero.className = styles.hero;
    hero.innerHTML = art[input.kind];
    hero.style.left = `${startX}px`;
    hero.style.top = `${startY}px`;
    fly.appendChild(hero);
    const started = performance.now();
    const duration = 980;
    const frame = (now: number) => {
      const t = Math.min(1, (now - started) / duration);
      const ease = 1 - (1 - t) ** 3;
      const x = (1 - ease) ** 2 * startX + 2 * (1 - ease) * ease * midX + ease ** 2 * endX;
      const y = (1 - ease) ** 2 * startY + 2 * (1 - ease) * ease * midY + ease ** 2 * endY;
      const scale = t < 0.16 ? 0.85 + t * 2.2 : 1.2 - t * 0.42;
      hero.style.left = `${x}px`;
      hero.style.top = `${y}px`;
      hero.style.transform = `scale(${scale}) rotate(${(1 - t) * -12}deg)`;
      hero.style.opacity = t > 0.86 ? String((1 - t) / 0.14) : "1";
      if (t < 1) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    for (let i = 0; i < 12; i++) {
      const spark = document.createElement("span");
      spark.className = styles.spark;
      spark.style.background = colors[i % colors.length];
      spark.style.left = `${startX}px`;
      spark.style.top = `${startY}px`;
      fly.appendChild(spark);
      const angle = (Math.PI * 2 * i) / 12;
      spark.animate([
        { transform: "translate(0,0) scale(.4)", opacity: 1 },
        { transform: `translate(${Math.cos(angle) * 42}px, ${Math.sin(angle) * 34}px) scale(1)`, opacity: 1, offset: 0.35 },
        { transform: `translate(${endX - startX}px, ${endY - startY}px) scale(.3)`, opacity: 0 },
      ], { duration: 920, delay: 70 + i * 16, easing: "cubic-bezier(.2,.7,.2,1)", fill: "forwards" });
    }
    window.setTimeout(() => {
      const plus = document.createElement("span");
      plus.className = styles.plus;
      plus.textContent = "+1";
      plus.style.left = `${endX + 8}px`;
      plus.style.top = `${endY - 18}px`;
      fly.appendChild(plus);
      plus.animate([
        { transform: "translateY(8px)", opacity: 0 },
        { transform: "translateY(-10px)", opacity: 1, offset: 0.4 },
        { transform: "translateY(-22px)", opacity: 0 },
      ], { duration: 700, fill: "forwards" });
      land();
    }, duration);
    window.setTimeout(() => { fly.replaceChildren(); }, duration + 760);
  }, [enabled]);

  const api = useMemo(() => ({ held, celebrate }), [held, celebrate]);
  if (!enabled) return children;
  return <HomeworkRewardContext.Provider value={api}>
    {children}
    {layer && createPortal(<div ref={layerRef} className={styles.fly} aria-hidden="true" />, layer)}
  </HomeworkRewardContext.Provider>;
}

export function HomeworkInstantReward({ task }: { task: { id: string; type: string; content: string; options: TaskOptions } }) {
  const reward = useHomeworkReward();
  const role = useTaskRole();
  const answer = useTaskAnswer(task.id);
  const seen = useRef<boolean | null>(null);
  const instant = (task.options.checkMode ?? "button") === "instant";
  useEffect(() => {
    if (!reward || role !== "student" || !instant) return;
    const steps = progressOf({ id: task.id, type: task.type as TaskType, content: task.content, options: task.options }, answer);
    const scored = !!steps?.some((step) => step === "ok" || step === "bad");
    const done = scored && !!steps?.length && steps.every((step) => step !== "todo");
    if (seen.current === null) { seen.current = done; return; }
    if (!seen.current && done) {
      const card = document.getElementById(`task-${task.id}`);
      const from = card?.getBoundingClientRect();
      if (from) reward.celebrate({
        key: task.id,
        from,
        kind: homeworkRewardFromSteps(steps, hadWrongTry(task, answer)),
      });
    }
    seen.current = done;
  }, [answer, instant, reward, role, task]);
  return null;
}

export function rewardFromCheck(errors: number, total: number, hist: Record<string, { ok?: boolean }[]>) {
  const wrong = Object.values(hist).some((tries) => tries.some((item) => item && item.ok === false));
  return homeworkRewardFromScore(Math.max(0, total - errors), total, wrong);
}
