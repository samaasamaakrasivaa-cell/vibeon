export function printPart(el: HTMLElement | null, isolate = false) {
  if (!el) return;
  const target = isolate ? el.cloneNode(true) as HTMLElement : el;
  if (isolate) document.body.appendChild(target);
  target.setAttribute("data-print-on", "");
  document.body.classList.add("print-one");
  const done = () => {
    target.removeAttribute("data-print-on");
    if (isolate) target.remove();
    document.body.classList.remove("print-one");
    window.removeEventListener("afterprint", done);
  };
  window.addEventListener("afterprint", done);
  window.print();
  setTimeout(done, 1500);
}
/** Имя файла латиницей: браузеры не везде сохраняют файлы с кириллицей в названии, созданные на странице. */
const TR: Record<string, string> = { а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya" };
const fileName = (s: string) => s.split("").map((c) => { const l = c.toLowerCase(), r = TR[l]; return r === undefined ? c : c === l ? r : r.charAt(0).toUpperCase() + r.slice(1); }).join("").replace(/[^A-Za-z0-9 _-]+/g, " ").trim().replace(/\s+/g, "_");

/** Разбор блока — в Word: тот же текст (задание, ответ ученика, правильный ответ, пояснение) в простом документе. */
export function toWord(el: HTMLElement | null, name: string) {
  if (!el) return;
  const c = el.cloneNode(true) as HTMLElement;
  c.querySelectorAll("button, audio, input, textarea, .noprint").forEach((x) => x.remove());
  c.querySelectorAll("details").forEach((x) => x.setAttribute("open", ""));
  const css = "body{font-family:Calibri,Arial,sans-serif;font-size:11pt} .plans{border-left:3px solid #ccc;padding:4px 8px;margin:6px 0} .checkpoint-answer-text{white-space:pre-wrap} .plans.ok{border-color:#34C759} .plans.bad{border-color:#FF3B30} s{color:#C0392B} b{color:#111} .muted,.small{color:#666;font-size:9.5pt} .plab{font-weight:bold;margin-top:10px} .plnum{font-weight:bold;margin-right:6px}";
  const title = document.createElement("span");
  title.textContent = name;
  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8"><title>${title.innerHTML}</title><style>${css}</style></head><body><h2>${title.innerHTML}</h2>${c.innerHTML}</body></html>`;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\ufeff", html], { type: "application/msword" }));
  a.download = `${fileName(name) || "report"}.doc`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

