// Trusted #632 synthetic callback. Never follow the dummy external link.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");

module.exports = async ({teacher: t, student: s, lessonId}) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(new URL(process.env.DATABASE_URL).pathname, "/agent_test");
  const db = new PrismaClient();
  try {
    const {templateId} = await db.lessonInstance.findUniqueOrThrow({where:{id:lessonId}});
    await db.lessonTemplate.update({where:{id:templateId},data:{
      title:"How to Manage New Year Anxiety and Set Realistic Goals",
      tasks:{create:Array.from({length:10},(_,order)=>({
        type:order===9?"gap":"text", section:"lesson", order, options:order===9?{checkMode:"instant"}:{},
        title:order===9?"Complete the sentences with the missing words. Then explain your choices.":"Discuss the questions",
        content:order===9?"We [went] and [came] back.":"What would you do?",
      }))},
    }});
    const path = "/class/"+lessonId+"?tab=lesson";
    for (const page of [t,s]) {
      await page.goto(path);
      await page.locator("header .cls-crumb small:not([role=status])").waitFor();
      assert.equal(await page.locator("header .cls-crumb button").count(),1);
      assert.equal(await page.locator("aside .cls-what,aside .cls-call").count(),0);
    }
    const edit = t.locator("header button[aria-label*='ссылку']");
    assert.equal(await s.locator("header button[aria-label*='ссылку']").count(),0);
    assert.equal(await s.locator("header a.cls-call").count(),0);
    await edit.press("Enter");
    const link = "https://example.invalid/meeting";
    const input = t.locator("dialog[open] input[inputmode=url]");
    await input.fill(link);
    await input.press("Enter");
    await t.locator("header a.cls-call").waitFor();
    await s.reload();
    await s.locator("header a.cls-call").waitFor();
    assert.equal(await s.locator("header a.cls-call").getAttribute("href"),link);
    await edit.click();
    assert.equal(await input.inputValue(),link);
    await t.keyboard.press("Escape");
    for (const page of [t,s]) for (const width of [1360,390,320]) {
      await page.setViewportSize({width,height:900});
      const layout = await page.evaluate(()=>{
        const box = sel=>document.querySelector(sel).getBoundingClientRect();
        const num = [...document.querySelectorAll("main .tk-num")].find(e=>e.textContent==="10");
        const title = num.parentElement.querySelector(".tk-title");
        const range = document.createRange();
        range.selectNodeContents(title);
        const first = range.getClientRects()[0], square=num.getBoundingClientRect();
        return {width:document.documentElement.scrollWidth, axis:Math.abs(first.top+first.height/2-square.top-square.height/2),
          top:box(".cls-tabs").top-box(".cls-snote").top,
          left:box(".cls-crumb").left-box(".cls-tabs").left,
          lines:box(".cls-crumb b").height/parseFloat(getComputedStyle(document.querySelector(".cls-crumb b")).lineHeight)};
      });
      assert(layout.width<=width+1 && layout.axis<=3, JSON.stringify(layout));
      if (width===1360) assert(Math.abs(layout.top)<1 && Math.abs(layout.left)<1 && Math.round(layout.lines)===2);
    }
    const second = s.locator("input.tk-gap").nth(1);
    await second.fill("come");
    await second.blur();
    await s.locator(".tk-tries-dots .bad").waitFor();
    await second.fill("came");
    await second.blur();
    await t.locator(".tk-tries-dots .ok").waitFor();
    const dots = t.locator(".tk-gapw .tk-tries-dots").nth(1);
    await dots.scrollIntoViewIfNeeded();
    await dots.press("Enter");
    await t.locator(".tk-comment-toggle").press("Enter");
    const note = t.locator(".tk-tries-note");
    await note.fill("Second gap only");
    await note.press("Enter");
    await s.locator(".tk-tries-dots.noted").click();
    assert.equal(await s.locator(".tk-gnote-txt").innerText(),"Second gap only");
    assert.equal(await s.locator(".tk-flag-badge,[data-menu-flag],[data-difficulty]").count(),0);
    await dots.press("Enter");
    await t.locator("[data-menu-flag='1']").press("Enter");
    await dots.locator(".tk-flag-badge").waitFor();
    await t.keyboard.press("Escape");
    await t.reload();
    await dots.locator(".tk-flag-badge").waitFor();
    await dots.click();
    assert.equal(await t.locator(".tk-gnote-txt").innerText(),"Second gap only");
    assert.equal(await t.locator(".tk-flag-badge").count(),1);
    assert.equal(await t.locator(".tk-attempts .bad").count(),1);
    assert.equal(await t.locator(".tk-attempts .ok").count(),1);
    assert.equal(await t.locator("input.tk-gap.ok").inputValue(),"came");
    await t.locator("[data-menu-flag='1']").click();
    await dots.locator(".tk-flag-badge").waitFor({state:"detached"});
    assert.equal(await t.locator(".tk-attempts .ok").count(),1);
    assert.equal(await t.locator(".tk-gnote-txt").innerText(),"Second gap only");
  } finally { await db.$disconnect(); }
};
