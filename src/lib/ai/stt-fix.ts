import "server-only";
import { llmFor, type Ctx } from "./gateway";
import { modelsFor } from "./models";
import { prompt } from "./prompts";
import { preservesSpeech } from "./stt-punctuation";

export async function sttFix(text: string, ctx: Ctx) {
  if (text.length < 6 || !/[а-яё]/i.test(text)) return text;
  try {
    const r = await llmFor("route", ctx)(modelsFor("route")[0], [{ role: "system", content: prompt("stt-fix") }, { role: "user", content: text }], { temperature: 0, maxTokens: Math.min(4000, text.length * 2 + 200), timeoutMs: 20000 });
    const out = r.text.trim();
    return out && out.length < text.length * 1.5 && preservesSpeech(text.trim(), out) ? out : text;
  } catch { return text; }
}
