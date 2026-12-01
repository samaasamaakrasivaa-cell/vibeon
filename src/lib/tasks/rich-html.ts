/** Строчное оформление: **жирный**, *курсив*, __подчёркнутый__, ==маркер==, {blue}цвет{/}. */
const COLORS = ["blue", "red", "green", "purple", "orange"];

export function inlineHtml(text: string) {
  return text
    .replace(/&/g, "&").replace(/</g, "<").replace(/>/g, ">")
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

/** Каждая жёсткая строка — отдельный блок. Один абзац с <br> захватывал соседние строки. */
export function richHtml(text: string, flow = false) {
  return inlineHtml(text.replace(/\r\n/g, "\n")).split(/\n\s*\n/).map((para) => {
    const lines = splitHtmlLines(para);
    if (flow) return `<p>${lines.join("<br>") || "<br>"}</p>`;
    return `<div class="tk-para">${lines.map((line) => `<div class="tk-line">${line || "<br>"}</div>`).join("")}</div>`;
  }).join("");
}
