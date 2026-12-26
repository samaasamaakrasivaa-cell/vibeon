// Playwright Page после входа ученика в синтетический урок.
// В секции нужны соседние карточки, поле пропуска и разделитель между карточками.
const assert = require("node:assert/strict");

module.exports = async function checkStudentLessonSpacing(student) {
  const original = student.viewportSize();
  const results = [];
  try {
    await student.locator(".as-student main .tk-gap").first().waitFor();
    await student.evaluate(() => document.fonts.ready);
    for (const width of [320, 375, 768, 1360]) {
      await student.setViewportSize({ width, height: 900 });
      const measurement = await student.evaluate(async () => {
        await new Promise(requestAnimationFrame);
        const main = document.querySelector(".as-student main");
        const cards = [...main.querySelectorAll(':scope > [id^="task-"]')];
        const boxes = cards.map(card => card.querySelector(".tk, .tk-hr").getBoundingClientRect());
        const gaps = [], separators = [];
        for (let i = 1; i < cards.length; i++) {
          const divider = cards[i].querySelector(".tk-hr") || cards[i - 1].querySelector(".tk-hr");
          (divider ? separators : gaps).push(boxes[i].top - boxes[i - 1].bottom);
        }
        return {
          gaps, separators,
          header: boxes[0].top - main.querySelector(".bld-sec-title").parentElement.getBoundingClientRect().bottom,
          overflow: Math.max(...[document.documentElement, main, ...cards].map(el => el.scrollWidth - el.clientWidth)),
        };
      });
      const { gaps, separators, header, overflow } = measurement;
      assert.ok(gaps.length && separators.length >= 2, "Check mixed lesson fixture");
      for (const gap of gaps) assert.equal(gap, width <= 820 ? 16 : 20, width + "px lesson");
      for (const gap of separators) assert.equal(gap, 18, width + "px divider");
      assert.equal(header, 16);
      assert.equal(overflow, 0);
      results.push({ width, ...measurement });
    }
    return results;
  } finally {
    if (original) await student.setViewportSize(original);
  }
};
