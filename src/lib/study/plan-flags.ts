import "server-only";

export function planFlags() {
  const planning = process.env.HOMEWORK_PLANNING !== "off";
  return {
    planning,
    fragments: process.env.HOMEWORK_FRAGMENTS !== "off",
    reminders: planning && process.env.HOMEWORK_PLAN_REMINDERS !== "off",
  };
}
