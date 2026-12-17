/** Строчное оформление: **жирный**, *курсив*, __подчёркнутый__, ==маркер==, {blue}цвет{/}. */
import { parse, type MarkTok } from "./parse";

const COLORS = ["blue", "red", "green", "purple", "orange"];

export function inlineHtml(text: string) {
  return applyInlineMarkup(text);
}

function applyInlineMarkup(text: string) {
  return text
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/(^|[^*])\*(?!\s)(.+?)\*/g, "$1<i>$2</i>").replace(/__(.+?)__/g, "<u>$1</u>")
    .replace(/==(.+?)==/g, '<mark class="tk-mark">$1</mark>')
    .replace(/\{(\w+)\}([\s\S]+?)\{\/\w*\}/g, (m, c: string, x: string) => (COLORS.includes(c) ? `<span class="tk-c-${c}">${x}</span>` : m));
}

function tagNameOf(tag: string) {
  return tag.match(/^<(\w+)/)?.[1] ?? "span";
}

/** Перенос внутри метки не рвёт разметку: метка закрывается на строке и открывается на следующей. */
function splitHtmlLines(html: string) {
  const open: string[] = [];
  const lines: string[] = [];
  let buf = "";
  const token = /<\/?(?:span|b|i|u|mark)\b[^>]*>|\n/gi;
  let i = 0;
  for (const m of html.matchAll(token)) {
    const at = m.index ?? 0;
    buf += html.slice(i, at);
    i = at + m[0].length;
    if (m[0] === "\n") {
      for (let k = open.length - 1; k >= 0; k--) buf += `</${tagNameOf(open[k])}>`;
      lines.push(buf);
      buf = open.join("");
    } else {
      buf += m[0];
      if (m[0].startsWith("</")) open.pop();
      else open.push(m[0]);
    }
  }
  lines.push(buf + html.slice(i));
  return lines;
}

const escapedChars: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
const decodedChars: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">" };
const escapeText = (text: string) => text.replace(/[&<>]/g, char => escapedChars[char]);

function inlineRuns(line: string) {
  const tags: string[] = [];
  let text = "";
  const runs: { start: number; end: number; open: string; close: string }[] = [];
  for (const [part] of line.matchAll(/<\/?(?:span|b|i|u|mark)\b[^>]*>|[^<]+/g)) {
    if (part.startsWith("</")) tags.pop();
    else if (part.startsWith("<")) tags.push(part);
    else {
      const start = text.length;
      text += part.replace(/&(amp|lt|gt);/g, entity => decodedChars[entity]);
      runs.push({
        start, end: text.length,
        open: tags.join(""), close: [...tags].reverse().map(tag => `</${tagNameOf(tag)}>`).join(""),
      });
    }
  }
  return { text, runs };
}

type FormattedMark = MarkTok & { html?: string };

/** Reuse the text formatting while keeping the word IDs used by saved highlights. */
export function formattedMarkLines(content: string): FormattedMark[][] {
  const original = parse("mark", content);
  if (original.kind !== "mark") return [];
  const escaped = escapeText(content.replace(/\r\n/g, "\n"));
  const html = applyInlineMarkup(escaped);
  if (html === escaped) return original.lines;
  const lines = splitHtmlLines(html).map(inlineRuns);
  const formatted = parse("mark", lines.map(line => line.text).join("\n"));
  if (formatted.kind !== "mark") return original.lines;

  return original.lines.map((line, index) => {
    const { text, runs } = lines[index];
    const tokens = formatted.lines[index];
    const words = line.filter(token => token.t === "w");
    const formattedWords = tokens.filter(token => token.t === "w");
    if (words.length !== formattedWords.length || words.some((word, i) => {
      const shown = formattedWords[i];
      return word.i !== shown.i || word.target !== shown.target || (!word.target && word.v !== shown.v);
    }))
      return line;

    let offset = 0;
    let runIndex = 0;
    const result: FormattedMark[] = [];
    for (const token of tokens) {
      const start = text.indexOf(token.v, offset);
      if (start < 0) return line;
      offset = start + token.v.length;
      let html = "";
      let styled = false;
      while (runIndex < runs.length && runs[runIndex].start < offset) {
        const run = runs[runIndex];
        if (run.end > start) {
          const part = escapeText(text.slice(Math.max(start, run.start), Math.min(offset, run.end)));
          html += run.open + part + run.close;
          styled ||= Boolean(run.open);
        }
        if (run.end > offset) break;
        runIndex++;
      }
      result.push(styled ? { ...token, html } : token);
    }
    return result;
  });
}

/** Каждая жёсткая строка — отдельный блок. Один абзац с <br> захватывал соседние строки. */
export function richHtml(text: string, flow = false) {
  return inlineHtml(text.replace(/\r\n/g, "\n")).split(/\n\s*\n/).map((para) => {
    const lines = splitHtmlLines(para);
    if (flow) return `<p>${lines.join("<br>") || "<br>"}</p>`;
    return `<div class="tk-para">${lines.map((line) => `<div class="tk-line">${line || "<br>"}</div>`).join("")}</div>`;
  }).join("");
}

export function safeRichHtml(text: string) {
  return richHtml(escapeText(text), true);
}

export function plainTaskText(text: string) {
  return inlineRuns(inlineHtml(escapeText(text))).text;
}
