import "server-only";
import { db } from "../db";
import { purgeHomeworkStudyHistory } from "./homework-analytics";

const hour = 60 * 60_000;

// A transaction-scoped lock works across app processes and is released on rollback.
async function sweep(at: number) {
  const committed = await db.$transaction(async tx => {
    const [lock] = await tx.$queryRaw<{ acquired: boolean }[]>`
      SELECT pg_try_advisory_xact_lock(542, 547) AS acquired`;
    if (!lock.acquired) return false;
    await tx.$executeRaw`SET LOCAL lock_timeout = '250ms'`;
    await tx.$executeRaw`SET LOCAL statement_timeout = '4s'`;
    await purgeHomeworkStudyHistory(tx, at);
    return true;
  }, { maxWait: 1000, timeout: 5000 });
  // Only after COMMIT. A skipped lock or rolled-back sweep is not evidence.
  if (committed) console.info("[study] history_cleanup_completed", new Date().toISOString());
  return committed;
}

// Use the existing scheduler's ticks. A failed sweep stays due until a later
// tick succeeds. A competing process never waits for the lock.
export function createHistoryMaintenance(run = sweep) {
  let next = 0;
  let active = false;
  return async (at = Date.now()) => {
    if (active || at < next) return;
    active = true;
    try {
      if (await run(at)) next = at + hour;
    } catch {
      console.error("[study] history_cleanup_failed");
    } finally {
      active = false;
    }
  };
}

export const maintainStudyHistory = createHistoryMaintenance();
