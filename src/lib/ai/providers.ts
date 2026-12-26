import "server-only";
import { speechKitRecognition } from "./speechkit-transcript";
import { DICTATION_CHUNK_SAMPLES, DICTATION_MAX_SAMPLES } from "./teacher-dictation-audio";
import { randomUUID } from "node:crypto";

// Провайдеры ИИ. Ключи — только в .env на сервере; в браузер ничего не уходит.
//   mock               — ответы-заглушки для разработки (без сети)
//   yandex             — YandexGPT (текст), Vision OCR (фото, PDF), SpeechKit (речь)
//   gigachat           — GigaChat (текст); речь и OCR — через Yandex, если заданы его ключи
//   anthropic_gateway  — Claude через промежуточный сервер (AI_GATEWAY_URL), формат Messages API

export type Provider = "mock" | "yandex" | "gigachat" | "anthropic_gateway";
export type ChatMsg = { role: "user" | "assistant"; text: string };
export type ChatReq = { system: string; messages: ChatMsg[]; strong?: boolean; json?: boolean; outputSchema?: object; maxTokens?: number; temperature?: number; dataLogging?: false };
type IncompleteReply = "truncated" | "provider_response";
export type ChatRes = { text: string; model: string; tokensIn: number; tokensOut: number; incomplete?: IncompleteReply };

function completionIssue(status: unknown, final: string[], truncated: string[]): IncompleteReply | undefined {
  // Some compatible gateways omit an explicit completion status.
  if (status == null) return;
  if (typeof status !== "string") return "provider_response";
  if (final.includes(status)) return;
  return truncated.includes(status) ? "truncated" : "provider_response";
}

export const provider = (): Provider => {
  const p = (process.env.AI_PROVIDER || "mock").toLowerCase();
  return p === "yandex" || p === "gigachat" || p === "anthropic_gateway" ? p : "mock";
};

const Y = () => ({ folder: process.env.YANDEX_CLOUD_FOLDER_ID || "", key: process.env.YANDEX_CLOUD_API_KEY || "" });
export const yandexReady = () => !!(Y().folder && Y().key);
const yHeaders = () => ({ Authorization: `Api-Key ${Y().key}`, "x-folder-id": Y().folder });

export class AiHttpError extends Error {}

async function fetchJson(url: string, init: RequestInit, timeoutMs = 60000) {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const body = await r.text();
  if (!r.ok) throw new AiHttpError(`AI HTTP ${r.status}: ${body.slice(0, 300)}`);
  return JSON.parse(body);
}

// ───────── Текст ─────────

async function yandexCompletion(q: ChatReq, schema: boolean): Promise<ChatRes> {
  const model = q.strong ? process.env.AI_MODEL_STRONG || "yandexgpt/latest" : process.env.AI_MODEL_FAST || "yandexgpt-lite/latest";
  const j = await fetchJson("https://llm.api.cloud.yandex.net/foundationModels/v1/completion", {
    method: "POST",
    headers: { ...yHeaders(), "Content-Type": "application/json", ...(q.dataLogging === false ? { "x-data-logging-enabled": "false" } : {}) },
    body: JSON.stringify({
      modelUri: `gpt://${Y().folder}/${model}`,
      ...(schema && q.outputSchema ? { jsonSchema: { schema: q.outputSchema } } : {}),
      completionOptions: { stream: false, temperature: q.temperature ?? 0.3, maxTokens: String(q.maxTokens ?? 2000) },
      messages: [{ role: "system", text: q.system }, ...q.messages.map((m) => ({ role: m.role, text: m.text }))],
    }),
  });
  const u = j.result?.usage ?? {};
  const answer = j.result?.alternatives?.[0];
  const incomplete = completionIssue(answer?.status, ["ALTERNATIVE_STATUS_FINAL"], [
    "ALTERNATIVE_STATUS_TRUNCATED_FINAL", "ALTERNATIVE_STATUS_PARTIAL",
  ]);
  return { text: answer?.message?.text ?? "", model, tokensIn: Number(u.inputTextTokens ?? 0), tokensOut: Number(u.completionTokens ?? 0), incomplete };
}

async function yandexChat(q: ChatReq): Promise<ChatRes> {
  if (!q.outputSchema) return yandexCompletion(q, false);
  try {
    return await yandexCompletion(q, true);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (!/jsonSchema|json_schema|schema/i.test(message)) throw error;
    return yandexCompletion(q, false);
  }
}

let giga: { token: string; until: number } | null = null;
async function gigaToken() {
  if (giga && giga.until > Date.now() + 60000) return giga.token;
  const j = await fetchJson("https://ngw.devices.sberbank.ru:9443/api/v2/oauth", {
    method: "POST",
    headers: { Authorization: `Basic ${process.env.GIGACHAT_AUTH_KEY}`, RqUID: randomUUID(), "Content-Type": "application/x-www-form-urlencoded" },
    body: `scope=${process.env.GIGACHAT_SCOPE || "GIGACHAT_API_PERS"}`,
  });
  giga = { token: j.access_token, until: Number(j.expires_at) };
  return giga.token;
}
async function gigaChat(q: ChatReq): Promise<ChatRes> {
  const model = q.strong ? process.env.AI_MODEL_STRONG || "GigaChat-Pro" : process.env.AI_MODEL_FAST || "GigaChat";
  const j = await fetchJson("https://gigachat.devices.sberbank.ru/api/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${await gigaToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, temperature: q.temperature ?? 0.3, max_tokens: q.maxTokens ?? 2000, messages: [{ role: "system", content: q.system }, ...q.messages.map((m) => ({ role: m.role, content: m.text }))] }),
  });
  return { text: j.choices?.[0]?.message?.content ?? "", model, tokensIn: j.usage?.prompt_tokens ?? 0, tokensOut: j.usage?.completion_tokens ?? 0, incomplete: completionIssue(j.choices?.[0]?.finish_reason, ["stop"], ["length"]) };
}

async function anthropicChat(q: ChatReq): Promise<ChatRes> {
  const base = (process.env.AI_GATEWAY_URL || "").replace(/\/$/, "");
  if (!base) throw new Error("AI_GATEWAY_URL is empty");
  const model = q.strong ? process.env.AI_MODEL_STRONG || "claude-sonnet-5-5" : process.env.AI_MODEL_FAST || "claude-haiku-5-5";
  const j = await fetchJson(`${base}/v1/messages`, {
    method: "POST",
    headers: { "x-api-key": process.env.AI_GATEWAY_KEY || "", "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
    body: JSON.stringify({ model, max_tokens: q.maxTokens ?? 2000, temperature: q.temperature ?? 0.3, system: q.system, messages: q.messages.map((m) => ({ role: m.role, content: m.text })) }),
  });
  const text = (j.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("");
  return { text, model, tokensIn: j.usage?.input_tokens ?? 0, tokensOut: j.usage?.output_tokens ?? 0, incomplete: completionIssue(j.stop_reason, ["end_turn", "stop_sequence"], ["max_tokens", "model_context_window_exceeded", "pause_turn"]) };
}

// ───────── Модели Yandex AI Studio по OpenAI-совместимому API ─────────
// Проверено на каталоге: https://llm.api.cloud.yandex.net/v1/chat/completions, ключ — «Api-Key», каталог — заголовок OpenAI-Project,
// модель — gpt://<каталог>/<имя>/latest (deepseek-v32, aliceai-llm, deepseek-v4.1-flash, qwen3.6-35b-a3b, yandexgpt-5.1 …).
// Открытые модели (DeepSeek, Qwen) работают только через этот адрес, не через foundationModels/v1/completion.

export type LlmMsg = { role: "system" | "user" | "assistant"; content: string };
type StudioVisionMessage = {
  role: "user";
  content: ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[];
};
export type LlmOpts = { json?: boolean; jsonMode?: boolean; temperature?: number; maxTokens?: number; timeoutMs?: number; /** «размышления» DeepSeek/Qwen для этого вызова (иначе AI_REASONING_EFFORT) */ reasoning?: string; dataLogging?: false; store?: false };

/** Полное имя модели: «deepseek-v32/latest» → gpt://<каталог>/deepseek-v32/latest (полный URI оставляем как есть). */
export const modelUri = (name: string) => (name.includes("://") ? name : `gpt://${Y().folder}/${name.replace(/^\/+/, "")}`);

/** Размышления модели (<think>…</think>) в ответ не попадают. */
export const stripThink = (s: string) => s.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*<\/think>/i, "").trim();

export async function studioChat(spec: string, messages: (LlmMsg | StudioVisionMessage)[], o: LlmOpts = {}): Promise<ChatRes> {
  // «deepseek-v32/latest#low» — модель и глубина «размышлений»; размышлениям нужен запас токенов и времени
  const [model, think] = spec.split("#");
  const reasoning = o.reasoning || think || "";
  if (reasoning && reasoning !== "none") o = { ...o, reasoning, maxTokens: Math.max(o.maxTokens ?? 0, 20000), timeoutMs: Math.max(o.timeoutMs ?? 0, 300000) };
  const multimodal = messages.some(({ content }) => Array.isArray(content));
  const endpoint = multimodal ? "https://ai.api.cloud.yandex.net/v1/chat/completions" : "https://llm.api.cloud.yandex.net/v1/chat/completions";
  const j = await fetchJson(endpoint, {
    method: "POST",
    ...(multimodal ? { redirect: "error", cache: "no-store" } : {}),
    headers: { Authorization: `Api-Key ${Y().key}`, "OpenAI-Project": Y().folder, "Content-Type": "application/json", ...(o.dataLogging === false ? { "x-data-logging-enabled": "false" } : {}) },
    body: JSON.stringify({
      model: modelUri(model), messages, ...(o.store === false ? { store: false } : {}), temperature: o.temperature ?? 0.2, max_tokens: o.maxTokens ?? 4000,
      // По умолчанию разбор опирается на промпт: Alice AI может зацикливаться в режиме JSON.
      // Сценарий может включить этот режим для проверенной модели, схема по-прежнему проверяется в приложении.
      ...(o.json && (o.jsonMode || process.env.AI_JSON_MODE === "1") ? { response_format: { type: "json_object" } } : {}),
      // DeepSeek и Qwen в AI Studio «думают» перед ответом и могут истратить на это все токены (ответ пустой) —
      // по умолчанию размышления выключены (проверено: 20–25 с, валидный JSON). AI_REASONING_EFFORT=low|medium|high — включить.
      ...(/deepseek|qwen/i.test(model) ? { reasoning_effort: o.reasoning || process.env.AI_REASONING_EFFORT || "none" } : {}),
    }),
  }, o.timeoutMs ?? 150000);
  return { text: stripThink(j.choices?.[0]?.message?.content ?? ""), model: spec, tokensIn: j.usage?.prompt_tokens ?? 0,
    tokensOut: j.usage?.completion_tokens ?? 0, incomplete: completionIssue(j.choices?.[0]?.finish_reason, ["stop"], ["length"]) };
}

export async function chat(q: ChatReq): Promise<ChatRes> {
  const p = provider();
  if (p === "yandex") return yandexChat(q);
  if (p === "gigachat") return gigaChat(q);
  if (p === "anthropic_gateway") return anthropicChat(q);
  throw new Error("mock provider has no chat");
}

// ───────── Речь и распознавание (Yandex SpeechKit, Vision OCR) ─────────

/** Распознавание речи. На входе — WAV 16 кГц моно (браузер готовит его сам). SpeechKit v1 берёт до 30 с за раз — режем на куски. */
export async function yandexStt(pcm: Buffer, lang: string, teacherDictation = false) {
  const ordinaryChunk = DICTATION_CHUNK_SAMPLES * 2;
  const chunk = teacherDictation && pcm.length <= DICTATION_MAX_SAMPLES * 2 ? DICTATION_MAX_SAMPLES * 2 : ordinaryChunk;
  const parts: string[] = [];
  for (let i = 0; i < pcm.length; i += chunk) {
    const j = await fetchJson(`https://stt.api.cloud.yandex.net/speech/v1/stt:recognize?folderId=${Y().folder}&lang=${lang}&format=lpcm&sampleRateHertz=16000`, {
      method: "POST", headers: { Authorization: `Api-Key ${Y().key}` }, body: new Uint8Array(pcm.subarray(i, i + chunk)),
    });
    if (j.result) parts.push(j.result);
  }
  return parts.join(" ");
}

// Only operation handles, never audio. A retry in this process resumes polling after a timeout.
const pendingHomework = new Map<string, { id: string; until: number }>();

/** Recognize an entire Placement recording with English locked and word order preserved. */
export async function yandexPlacementStt(pcm: Buffer, homeworkKey?: string) {
  const end = Date.now() + 180_000;
  const wait = (ms: number) => homeworkKey ? Math.max(1, Math.min(ms, end - Date.now())) : ms;
  const pending = homeworkKey ? pendingHomework.get(homeworkKey) : undefined;
  const base = "https://stt.api.cloud.yandex.net/stt/v3";
  const headers = yHeaders();
  const run = pending && pending.until > Date.now() ? pending : await fetchJson(`${base}/recognizeFileAsync`, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      content: pcm.toString("base64"),
      recognitionModel: {
        model: "general",
        audioFormat: { rawAudio: { audioEncoding: "LINEAR16_PCM", sampleRateHertz: "16000", audioChannelCount: "1" } },
        languageRestriction: { restrictionType: "WHITELIST", languageCode: ["en-US"] },
        textNormalization: { textNormalization: "TEXT_NORMALIZATION_DISABLED" },
      },
    }),
  }, wait(15000));
  if (typeof run.id !== "string" || !run.id) throw new Error("SpeechKit returned no operation ID");
  const operation = encodeURIComponent(run.id);
  if (homeworkKey) {
    for (const [k,v] of pendingHomework) if (v.until <= Date.now()) pendingHomework.delete(k);
    pendingHomework.set(homeworkKey, { id: run.id, until: Date.now() + 30 * 60_000 });
  }
  const deadline = homeworkKey ? end : Date.now() + 65000;
  while (Date.now() < deadline) {
    const info = await fetchJson(`https://operation.api.cloud.yandex.net/operations/${operation}`, { method: "GET", headers }, wait(8000));
    if (info.done) {
      if (info.error) {
        if (homeworkKey) pendingHomework.delete(homeworkKey);
        throw new Error("SpeechKit recognition operation failed");
      }
      const result = await fetch(`${base}/getRecognition?operation_id=${operation}`, { headers, signal: AbortSignal.timeout(wait(12000)) });
      if (!result.ok) throw new Error(`SpeechKit result HTTP ${result.status}`);
      const recognized = speechKitRecognition(await result.text());
      if (homeworkKey) {
        pendingHomework.delete(homeworkKey);
        if (recognized.words.some((w,i,a) => w.toMs > pcm.length / 32 + 100 || (i && w.fromMs < a[i-1].fromMs)))
          recognized.words = [];
      }
      return recognized;
    }
    await new Promise((resolve) => setTimeout(resolve, wait(1000)));
  }
  throw new Error("SpeechKit recognition timed out");
}

export async function yandexTts(text: string, lang: string) {
  const r = await fetch("https://tts.api.cloud.yandex.net/speech/v1/tts:synthesize", {
    method: "POST",
    headers: { Authorization: `Api-Key ${Y().key}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ text: text.slice(0, 4900), lang, voice: lang.startsWith("ru") ? "alena" : process.env.YANDEX_TTS_VOICE || "john", format: "mp3", folderId: Y().folder }),
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok) throw new Error(`TTS HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

export async function yandexOcr(buf: Buffer, mime: string) {
  const mimeType = mime.includes("png") ? "PNG" : mime.includes("pdf") ? "PDF" : "JPEG";
  const j = await fetchJson("https://ocr.api.cloud.yandex.net/ocr/v1/recognizeText", {
    method: "POST",
    headers: { ...yHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ mimeType, languageCodes: ["en", "ru"], model: "page", content: buf.toString("base64") }),
  });
  return (j.result?.textAnnotation?.fullText as string) ?? "";
}

// ───────── Картинки (Alice AI ART, синхронный OpenAI-совместимый адрес) ─────────
// Проверено: модель aliceai-image-art-3.0/latest, URI art://<каталог>/…, ~3 с на картинку 1024×1024.

export async function studioImage(model: string, prompt: string): Promise<Buffer> {
  const uri = model.includes("://") ? model : `art://${Y().folder}/${model}`;
  const j = await fetchJson("https://llm.api.cloud.yandex.net/v1/images/generations", {
    method: "POST",
    headers: { Authorization: `Api-Key ${Y().key}`, "OpenAI-Project": Y().folder, "Content-Type": "application/json" },
    body: JSON.stringify({ model: uri, prompt: prompt.slice(0, 500), n: 1, size: "1024x1024", response_format: "b64_json" }),
  }, 120000);
  const d = j.data?.[0];
  if (d?.b64_json) return Buffer.from(d.b64_json, "base64");
  if (d?.url) return Buffer.from(await (await fetch(d.url, { signal: AbortSignal.timeout(60000) })).arrayBuffer());
  throw new Error("image: empty response");
}

// ───────── Озвучка фразы (SpeechKit v3: голос, скорость, высота тона) — для скриптов аудирования ─────────

export async function speechkitV3(text: string, o: { voice: string; speed?: number; pitchShift?: number }): Promise<Buffer> {
  const hints: Record<string, unknown>[] = [{ voice: o.voice }];
  if (o.speed && o.speed !== 1) hints.push({ speed: String(o.speed) });
  if (o.pitchShift) hints.push({ pitchShift: String(o.pitchShift) });
  const r = await fetch("https://tts.api.cloud.yandex.net/tts/v3/utteranceSynthesis", {
    method: "POST", signal: AbortSignal.timeout(60000),
    headers: { Authorization: `Api-Key ${Y().key}`, "x-folder-id": Y().folder, "Content-Type": "application/json" },
    body: JSON.stringify({ text, hints, outputAudioSpec: { containerAudio: { containerAudioType: "MP3" } }, loudnessNormalizationType: "LUFS" }),
  });
  const body = await r.text();
  if (!r.ok) throw new Error(`TTS v3 HTTP ${r.status}: ${body.slice(0, 200)}`);
  const parts: Buffer[] = [];
  for (const line of body.split("\n")) { if (!line.trim()) continue; try { const d = JSON.parse(line).result?.audioChunk?.data; if (d) parts.push(Buffer.from(d, "base64")); } catch { /* служебная строка */ } }
  if (!parts.length) throw new Error("TTS v3: no audio");
  return Buffer.concat(parts);
}

// Translate v2 authenticates the service account with the existing API key.
// Neither a user folder ID nor the response body of a failed request is needed.
export async function yandexTranslate(text: string) {
  if (provider() !== "yandex" || !Y().key) throw new AiHttpError();
  const response = await fetch("https://translate.api.cloud.yandex.net/translate/v2/translate", {
    method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(4500),
    headers: { Authorization: `Api-Key ${Y().key}`, "Content-Type": "application/json", "x-data-logging-enabled": "false" },
    body: JSON.stringify({ sourceLanguageCode: "en", targetLanguageCode: "ru", format: "PLAIN_TEXT", texts: [text] }),
  });
  if (!response.ok) throw new AiHttpError(response.status === 429 ? "limit" : "unavailable");
  const data: unknown = await response.json();
  const items = (data as { translations?: { text?: unknown }[] } | null)?.translations;
  const value = Array.isArray(items) && items.length === 1 ? items[0]?.text : null;
  if (typeof value !== "string" || !value.trim() || value.length > 3000 ||
      !/[а-яё]/i.test(value) || /[\x00-\x1f<>]/.test(value)) throw new AiHttpError();
  return value.trim();
}
