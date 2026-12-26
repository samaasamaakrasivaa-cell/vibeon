// Проверка ИИ на сервере: тестовые запросы к Yandex Cloud (текст, озвучка, распознавание речи, OCR).
// Только свои примеры — данные платформы не читаются. Ключи берутся из окружения контейнера и не печатаются.
const folder = process.env.YANDEX_CLOUD_FOLDER_ID || "", key = process.env.YANDEX_CLOUD_API_KEY || "";
const H = { Authorization: `Api-Key ${key}`, "x-folder-id": folder };
const short = (s) => String(s).replace(/\s+/g, " ").slice(0, 220);
let bad = 0;
const report = (name, ok, info) => { console.log(`${ok ? "OK  " : "FAIL"} ${name}: ${info}`); if (!ok) bad++; };

async function llm(model) {
  const r = await fetch("https://llm.api.cloud.yandex.net/foundationModels/v1/completion", {
    method: "POST", headers: { ...H, "Content-Type": "application/json" },
    body: JSON.stringify({ modelUri: `gpt://${folder}/${model}`, completionOptions: { stream: false, temperature: 0, maxTokens: "60" }, messages: [{ role: "system", text: "You check English grammar. Answer in one short line." }, { role: "user", text: "Correct this sentence: I go to London last year." }] }),
  });
  const b = await r.text();
  if (!r.ok) return report(`текст (${model})`, false, `HTTP ${r.status} ${short(b)}`);
  report(`текст (${model})`, true, short(JSON.parse(b).result?.alternatives?.[0]?.message?.text ?? ""));
}

async function speech() {
  const r = await fetch("https://tts.api.cloud.yandex.net/speech/v1/tts:synthesize", {
    method: "POST", headers: { Authorization: H.Authorization, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ text: "Hello! I think learning English is very useful.", lang: "en-US", voice: process.env.YANDEX_TTS_VOICE || "john", format: "lpcm", sampleRateHertz: "16000", folderId: folder }),
  });
  if (!r.ok) { report("озвучка (SpeechKit TTS)", false, `HTTP ${r.status} ${short(await r.text())}`); return report("распознавание речи (SpeechKit STT)", false, "нет аудио из озвучки — не проверено"); }
  const pcm = Buffer.from(await r.arrayBuffer());
  report("озвучка (SpeechKit TTS)", pcm.length > 1000, `${Math.round(pcm.length / 32000 * 10) / 10} с аудио`);
  const s = await fetch(`https://stt.api.cloud.yandex.net/speech/v1/stt:recognize?folderId=${folder}&lang=en-US&format=lpcm&sampleRateHertz=16000`, { method: "POST", headers: { Authorization: H.Authorization }, body: new Uint8Array(pcm) });
  const b = await s.text();
  if (!s.ok) return report("распознавание речи (SpeechKit STT)", false, `HTTP ${s.status} ${short(b)}`);
  report("распознавание речи (SpeechKit STT)", true, `«${short(JSON.parse(b).result ?? "")}»`);
}

async function ocr() {
  // белая картинка 1×1: проверяем доступ к Vision OCR (текста на ней нет — ответ пустой)
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC";
  const r = await fetch("https://ocr.api.cloud.yandex.net/ocr/v1/recognizeText", { method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ mimeType: "PNG", languageCodes: ["en", "ru"], model: "page", content: png }) });
  const b = await r.text();
  report("распознавание текста (Vision OCR)", r.ok, r.ok ? "доступ есть" : `HTTP ${r.status} ${short(b)}`);
}


// node aicheck.js probe — какие модели доступны каталогу и по какому адресу API (ничего из данных платформы не читается)
async function probe() {
  const OH = { Authorization: H.Authorization, "OpenAI-Project": folder, "x-folder-id": folder, "Content-Type": "application/json" };
  for (const base of ["https://llm.api.cloud.yandex.net/v1", "https://ai.api.cloud.yandex.net/v1"]) {
    try {
      const r = await fetch(`${base}/models`, { headers: OH });
      const b = await r.text();
      let ids = "";
      try { ids = (JSON.parse(b).data ?? []).map((m) => m.id).join(", "); } catch { ids = short(b); }
      console.log(`MODELS ${base}/models → HTTP ${r.status}: ${short(ids).slice(0, 2000)}`);
      if (r.ok) try { for (const m of JSON.parse(b).data ?? []) console.log(`  model: ${m.id}`); } catch {}
    } catch (e) { console.log(`MODELS ${base} → ${short(e.message)}`); }
  }
  const names = (process.argv[3] || "qwen3-235b-a22b-fp8/latest,deepseek-v32/latest,deepseek-v3.2/latest,qwen3-235b-a22b/latest,gpt-oss-120b/latest,yandexgpt/latest").split(",");
  const msg = [{ role: "user", content: "Reply with one word: OK" }];
  for (const n of names) {
    const uri = `gpt://${folder}/${n}`;
    for (const base of ["https://llm.api.cloud.yandex.net/v1", "https://ai.api.cloud.yandex.net/v1"]) {
      try {
        const r = await fetch(`${base}/chat/completions`, { method: "POST", headers: OH, body: JSON.stringify({ model: uri, messages: msg, max_tokens: 20, temperature: 0 }) });
        const b = await r.text();
        let out = short(b);
        try { const j = JSON.parse(b); if (r.ok) out = `«${short(j.choices?.[0]?.message?.content ?? "")}» model=${j.model ?? ""}`; } catch {}
        console.log(`${r.ok ? "OK  " : "FAIL"} openai ${base.replace("https://", "")} ${n}: HTTP ${r.status} ${out}`);
      } catch (e) { console.log(`FAIL openai ${base} ${n}: ${short(e.message)}`); }
    }
    try {
      const r = await fetch("https://llm.api.cloud.yandex.net/foundationModels/v1/completion", { method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ modelUri: uri, completionOptions: { stream: false, temperature: 0, maxTokens: "20" }, messages: [{ role: "user", text: "Reply with one word: OK" }] }) });
      const b = await r.text();
      let out = short(b);
      try { const j = JSON.parse(b); if (r.ok) out = `«${short(j.result?.alternatives?.[0]?.message?.text ?? "")}»`; } catch {}
      console.log(`${r.ok ? "OK  " : "FAIL"} native ${n}: HTTP ${r.status} ${out}`);
    } catch (e) { console.log(`FAIL native ${n}: ${short(e.message)}`); }
  }
}

// node aicheck.js try:model1,model2 — мини-проверка ошибок в JSON-режиме: качество, время, валидный ли JSON (тестовый текст, не данные платформы)
async function tryModels(names) {
  const OH = { Authorization: H.Authorization, "OpenAI-Project": folder, "Content-Type": "application/json" };
  const text = "Last summer I go to London with my friend. We was very exited because it was our first travel abroad. The weather were nice and we visited many museum.";
  const sys = 'You check English texts of Russian-speaking learners (level B1). Return ONLY valid JSON: {"edits":[{"original":"exact fragment","corrected":"fix","explanation":"short, in Russian"}],"comment":"1-2 sentences in Russian"}';
  for (const n of names) {
    for (const rf of [true, false]) {
      const t0 = Date.now();
      try {
        const r = await fetch("https://llm.api.cloud.yandex.net/v1/chat/completions", { method: "POST", headers: OH, signal: AbortSignal.timeout(120000), body: JSON.stringify({ model: `gpt://${folder}/${n}`, temperature: 0.2, max_tokens: 1500, ...(rf ? { response_format: { type: "json_object" } } : {}), messages: [{ role: "system", content: sys }, { role: "user", content: text }] }) });
        const b = await r.text(); const ms = Date.now() - t0;
        if (!r.ok) { console.log(`FAIL ${n} json_mode=${rf}: HTTP ${r.status} ${short(b)}`); continue; }
        const j = JSON.parse(b); const c = j.choices?.[0]?.message?.content ?? ""; const u = j.usage ?? {};
        let ok = false, edits = "";
        try { const x = JSON.parse(c.replace(/^[\s\S]*?(\{)/, "$1").replace(/\}[^}]*$/, "}")); ok = true; edits = (x.edits ?? []).map((e) => `${e.original}→${e.corrected}`).join(" | "); } catch {}
        console.log(`OK   ${n} json_mode=${rf}: ${(ms / 1000).toFixed(1)} с · токены ${u.prompt_tokens ?? "?"}/${u.completion_tokens ?? "?"} · JSON ${ok ? "валидный" : "НЕвалидный"} · think ${/<think>/.test(c) ? "да" : "нет"} · ${short(edits).slice(0, 400)}`);
      } catch (e) { console.log(`FAIL ${n} json_mode=${rf}: ${short(e.message)}`); }
    }
  }
}

// Diagnostic branch only. One fixed EN → RU pass, no user input, retries or fallbacks.
async function translate650() {
  const texts = [
    "bank",
    "book",
    "spring",
    "light",
    "match",
    "fair",
    "run",
    "seal",
    "put off",
    "take off",
    "look up",
    "run out of",
    "give in",
    "get along with",
    "break the ice",
    "spill the beans",
    "once in a blue moon",
    "under the weather",
    "a piece of cake",
    "on the same page",
    "We'll put the meeting off until Friday.",
    "I put the meeting off because two people could not attend today",
    "The smell put me off.",
    "We had to put off the meeting.",
    "We can book a table.",
    "I left my book on the table.",
    "We sat on the river bank.",
    "The bank approved the loan.",
    "The plane took off.",
    "Take off your coat, please.",
    "Look up the word in a dictionary.",
    "Look up at the sky!",
    "Does she run the shop?",
    "We run every morning.",
    "The bag is light.",
    "Turn on the light.",
    "The watch spring broke.",
    "Flowers bloom in spring.",
    "If you can't make it, let me know.",
    "While looking for the best way to learn a new language, remember to practise a little every single day.",
  ];
  const fail = (status, elapsedMs = 0, characters = 0) => {
    process.exitCode = 1;
    console.log(JSON.stringify({ status, elapsedMs, characters }));
  };
  if (process.argv.length !== 3) return fail("invalid_arguments");
  if (!key.trim() || process.env.AI_PROVIDER !== "yandex") return fail("unavailable");
  const total = texts.reduce((n, text) => n + Array.from(text).length, 0);
  if (texts.length !== 40 || total !== 796 || total > 5000) return fail("limit");

  for (const text of texts) {
    const characters = Array.from(text).length;
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    try {
      const response = await fetch("https://translate.api.cloud.yandex.net/translate/v2/translate", {
        method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(4500),
        headers: { Authorization: `Api-Key ${key}`, "Content-Type": "application/json", "x-data-logging-enabled": "false" },
        body: JSON.stringify({ sourceLanguageCode: "en", targetLanguageCode: "ru", format: "PLAIN_TEXT", texts: [text] }),
      });
      if (response.status !== 200) return fail(response.status, elapsed(), characters);
      const items = (await response.json())?.translations;
      const translation = Array.isArray(items) && items.length === 1 && items[0]?.text;
      if (typeof translation !== "string" || translation.length > 220 || !/[а-яё]/i.test(translation) ||
          /[^а-яё .,!?'«»“”():—–-]/i.test(translation) || translation.includes(key) || (folder && translation.includes(folder))) {
        return fail("invalid", elapsed(), characters);
      }
      console.log(JSON.stringify({ status: 200, elapsedMs: elapsed(), characters, translation }));
    } catch (error) {
      const timeout = error?.name === "TimeoutError" || error?.name === "AbortError";
      return fail(timeout ? "timeout" : error?.name === "SyntaxError" ? "invalid" : "network", elapsed(), characters);
    }
  }
}

(async () => {
  if (process.argv[2] === "translate650") return translate650();
  console.log(`AI_PROVIDER=${process.env.AI_PROVIDER || "(пусто)"} · каталог задан: ${folder ? "да" : "нет"} · ключ задан: ${key ? "да" : "нет"}`);
  if (!folder || !key) { console.log("FAIL нет ключей в окружении контейнера"); process.exit(1); }
  if (process.argv[2] === "probe") return probe();
  if ((process.argv[2] || "").startsWith("try:")) return tryModels(process.argv[2].slice(4).split(","));
  for (const f of [() => llm(process.env.AI_MODEL_FAST || "yandexgpt-lite/latest"), () => llm(process.env.AI_MODEL_STRONG || "yandexgpt/latest"), speech, ocr]) {
    try { await f(); } catch (e) { report("запрос", false, short(e.message)); }
  }
  console.log(bad ? `Итог: ошибок ${bad}` : "Итог: всё работает");
})();
