import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { openingReady, matchesOpening, takeOpening, transferOpening } from "../src/lib/class/short-opening";
import { describeHomework, homeworkUrl } from "../src/lib/homework-progress";
import { homeworkTarget } from "../src/lib/study/homework-target";

const step = { ...describeHomework({ id: "gap", type: "gap", content: "Try [one].", options: {} }, {}),
  generation: 1, batch: "batch", planVersion: 4 };
const href = homeworkUrl("lesson", step);
const opening = { id: randomUUID(), target: homeworkTarget("lesson", [step], step), expires: Date.now() + 300_000 };

test("short session matches only the exact active exercise and assignment", () => {
  assert(matchesOpening(opening, "lesson", step, opening.expires - 1));
  assert(!matchesOpening(opening, "lesson", step, opening.expires));
  assert(!matchesOpening(opening, "other", step, Date.now()));
  for (const change of [{ id: "x" }, { generation: 2 }, { planVersion: 5 }, { batch: "other" }, { locked: true }]) {
    assert(!matchesOpening(opening, "lesson", { ...step, ...change }, Date.now()));
  }
});

test("dashboard click is consumed once and never inferred from ordinary conditions", () => {
  const values = new Map<string, string>([["homework:fragments:lesson", '{"minutes":5,"mode":"any"}']]);
  const origin = "https://example.test";
  const location = { href: origin + href, origin };
  const history = { state: {}, replaceState(_: unknown, __: string, url: string) { location.href = origin + url; } };
  const sessionStorage = { getItem: (key: string) => values.get(key),
    setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) };
  const previous = new Map<string, PropertyDescriptor | undefined>();
  try {
    for (const [key, value] of Object.entries({ location, history, sessionStorage })) {
      previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
    assert.equal(takeOpening(href), undefined);
    const link = transferOpening(href, opening);
    assert(!link.includes(opening.id));
    location.href = origin + link;
    assert.deepEqual(takeOpening(href), { id: opening.id, expires: opening.expires, restored: false });
    assert.equal(location.href, origin + href);
    location.href = origin + link;
    assert.equal(takeOpening(href), undefined);
    location.href = origin + transferOpening(href, opening);
    assert.equal(takeOpening(homeworkUrl("lesson", { ...step, generation: 2 })), undefined);
    location.href = origin + transferOpening(href, { ...opening, expires: 1 });
    assert.equal(takeOpening(href), undefined);
    transferOpening(href, opening);
    location.href = origin + href;
    assert.equal(takeOpening(href), undefined);
    location.href = origin + transferOpening(href, opening, true);
    assert.deepEqual(takeOpening(href), { id: opening.id, expires: opening.expires, restored: true });
    sessionStorage.setItem = () => { throw new Error("storage disabled"); };
    assert.equal(transferOpening(href, opening), href);
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test("opening orders normal edits but failed or unavailable analytics cannot block them", async () => {
  const events: string[] = [];
  const request = new Promise<void>(resolve => setTimeout(() => { events.push("open"); resolve(); }, 20));
  await openingReady(request);
  events.push("answer");
  assert.deepEqual(events, ["open", "answer"]);
  await openingReady(Promise.reject(new Error("offline")));
  await openingReady(new Promise(() => {}), 10);
});
