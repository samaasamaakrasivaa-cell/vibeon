// Playwright callback for the isolated agent lab. Both pages are already
// authenticated through the login form. Uses only the lab's synthetic lesson.
const assert = require("node:assert/strict");

module.exports = async ({ teacher, student, lessonId }) => {
  const path = "/class/" + lessonId;
  const field = page => page.locator("#cls-snote textarea");
  const tabs = page => page.locator(".cls-tabs button");
  const active = (page, index) => tabs(page).nth(index).evaluate(el => el.ariaCurrent === "page");
  const waitForTab = (page, index) => page.waitForFunction(i =>
    document.querySelectorAll(".cls-tabs button")[i]?.ariaCurrent === "page", index, { timeout: 8000 });

  for (const page of [teacher, student]) {
    // The lab is intentionally disconnected from the public internet.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "onLine", { get: () => !window.offlineTest });
    });
    await page.setViewportSize({ width: 1360, height: 850 });
    await page.goto(path + "?tab=homework");
    await waitForTab(page, 1);
    await page.waitForTimeout(1000);
    await tabs(page).first().click();
    await waitForTab(page, 0);
    await page.reload();
    await waitForTab(page, 0);
    await field(page).waitFor();
  }

  const draft = "Synthetic note after network interruption";
  await student.context().setOffline(true);
  try {
    await student.evaluate(() => {
      window.offlineTest = true;
      window.dispatchEvent(new Event("offline"));
    });
    await field(student).fill(draft);
    await student.waitForFunction(() =>
      document.querySelector("#cls-snote [role=status]")?.textContent === "!", null, { timeout: 4000 });
  } finally {
    await student.context().setOffline(false);
  }
  const y = await field(student).evaluate(el => el.getBoundingClientRect().top);
  await student.evaluate(() => {
    window.offlineTest = false;
    window.dispatchEvent(new Event("online"));
  });
  await teacher.waitForFunction(value =>
    document.querySelector("#cls-snote textarea")?.value === value, draft, { timeout: 12000 });
  assert(await field(student).evaluate(el => document.activeElement === el));
  assert(Math.abs(await field(student).evaluate(el => el.getBoundingClientRect().top) - y) < 2);
  await student.reload();
  await waitForTab(student, 0);
  assert.equal(await field(student).inputValue(), draft);

  for (const i of [2, 3, 1, 0]) {
    await tabs(teacher).nth(i).click();
    await waitForTab(teacher, i);
    await teacher.reload();
    await waitForTab(teacher, i);
    await teacher.waitForTimeout(500);
    assert(await active(teacher, i));
  }
};
