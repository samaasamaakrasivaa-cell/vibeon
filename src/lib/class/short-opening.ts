import type { StepInfo } from "../homework-progress";
import { homeworkTarget, type HomeworkTarget } from "../study/homework-target";

export type ShortOpening = { id: string; expires: number; target: HomeworkTarget; ready?: Promise<void> };

export function matchesOpening(opening: ShortOpening, lesson: string, step: StepInfo, now: number) {
  const target = homeworkTarget(lesson, [step], step);
  return opening.expires > now && !step.locked && target.lessonId === opening.target.lessonId &&
    target.batch === opening.target.batch && target.taskId === opening.target.taskId &&
    target.version === opening.target.version;
}

// Only the first edits can race the opening request. Never stall homework
// on a failed or hung analytics request. Exit writes bypass this wait.
export function openingReady(request: Promise<unknown>, limit = 800) {
  return new Promise<void>(resolve => {
    const timeout = setTimeout(resolve, limit);
    const finish = () => { clearTimeout(timeout); resolve(); };
    void request.then(finish, finish);
  });
}

// A dashboard link causes a document navigation. Transfer one explicit click in
// this tab only. Neither the exposure ID nor any answer belongs in the URL.
const pending = "homework:short-opening";
export function transferOpening(href: string, opening: ShortOpening, restored = false) {
  try {
    const url = new URL(href, location.origin);
    url.searchParams.set("short", "1");
    sessionStorage.setItem(pending, JSON.stringify({ href, id: opening.id, expires: opening.expires, restored }));
    return url.pathname + url.search + url.hash;
  } catch { return href; }
}

export function takeOpening(href: string) {
  try {
    const url = new URL(location.href);
    const raw = sessionStorage.getItem(pending);
    sessionStorage.removeItem(pending);
    if (url.searchParams.get("short") !== "1") return;
    url.searchParams.delete("short");
    const clean = url.pathname + url.search + url.hash;
    history.replaceState(history.state, "", clean);
    const saved = raw && JSON.parse(raw);
    if (clean === href && saved?.href === href && typeof saved.id === "string" &&
        /^[a-f0-9-]{36}$/.test(saved.id) && Number.isSafeInteger(saved.expires) && saved.expires > Date.now()) {
      return { id: saved.id as string, expires: saved.expires as number, restored: saved.restored === true };
    }
  } catch { /* Navigation and answer saving must work without storage. */ }
}
