function elementOf(node: Node | null): Element | null {
  if (!node) return null;
  return node instanceof Element ? node : node.parentElement;
}

function readingRoot(node: Node | null): HTMLElement | null {
  return elementOf(node)?.closest<HTMLElement>(".tk-read") ?? null;
}

const DIRTY = "button, textarea, input, select, .tk-actions, .tk-footer, .bplus, .tasktime, .hwgrip";

/** Оба края в тексте одной карточки, и в диапазон не попала кнопка или поле ввода. */
export function rangeStaysInReadingText(range: Range): boolean {
  const startRoot = readingRoot(range.startContainer);
  const endRoot = readingRoot(range.endContainer);
  if (!startRoot || startRoot !== endRoot) return false;
  try {
    if (range.cloneContents().querySelector(DIRTY)) return false;
  } catch {
    // копия не собралась — само выделение не трогаем
  }
  return true;
}

function pointInSelection(x: number, y: number): boolean {
  const selected = document.getSelection();
  if (!selected || selected.isCollapsed || selected.rangeCount !== 1) return false;
  const pad = 1;
  for (const rect of selected.getRangeAt(0).getClientRects()) {
    if (x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad) return true;
  }
  return false;
}

function lineOf(node: Node | null): Element | null {
  return elementOf(node)?.closest(".tk-line, li, p, h3") ?? elementOf(node)?.closest(".tk-read") ?? null;
}

function nativeText(node: Node | null): boolean {
  return !!elementOf(node)?.closest("[data-native-select]");
}

function interactive(el: Element | null): boolean {
  return !!el?.closest("button, input, textarea, select");
}

/** Каретка в той же строке, куда попал клик. Чужая строка не подходит: из-за неё фраза прыгала. */
function caretIn(x: number, y: number, line: Element): Range | null {
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  let best: { node: Text; offset: number; dist: number } | null = null;
  let current = walker.nextNode() as Text | null;
  while (current) {
    const probe = document.createRange();
    const stride = current.length > 120 ? Math.ceil(current.length / 120) : 1;
    for (let i = 0; i <= current.length; i += stride) {
      probe.setStart(current, Math.min(i, current.length));
      probe.collapse(true);
      const rect = probe.getClientRects()[0];
      if (!rect) continue;
      const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
      const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
      const dist = dx * dx + dy * dy;
      if (!best || dist < best.dist) best = { node: current, offset: Math.min(i, current.length), dist };
    }
    current = walker.nextNode() as Text | null;
  }
  if (!best || best.dist > 40 * 40) return null;
  const range = document.createRange();
  range.setStart(best.node, best.offset);
  range.collapse(true);
  return range;
}

/**
 * Жест ведёт браузер, в том числе с абзаца на абзац.
 * Откатывать такое выделение нельзя: после первого отката следующий жест тоже сбрасывался.
 * Фразу возвращаем только если браузер стёр её или затянул на кнопку либо поле.
 * Повторный жест внутри уже выделенного ставит каретку в ту же строку и не оставляет пустоту.
 */
export function installLessonSelection(options: {
  inPopup: (node: Node | null) => boolean;
  onOutside: () => void;
  onSettle: () => void;
}): () => void {
  let armed = false;
  let snap: Range | null = null;

  const remember = () => {
    if (!armed) return;
    const selected = document.getSelection();
    if (!selected || selected.isCollapsed || selected.rangeCount !== 1) return;
    const range = selected.getRangeAt(0);
    if (!rangeStaysInReadingText(range)) return;
    snap = range.cloneRange();
  };

  const down = (event: PointerEvent) => {
    const target = event.target as Node | null;
    if (options.inPopup(target)) return;
    const el = elementOf(target);
    // Заметка: словарь не открываем. Запоминаем фразу только чтобы вернуть её, если браузер сотрёт.
    if (nativeText(target)) { armed = true; snap = null; options.onOutside(); return; }
    if (interactive(el)) { armed = false; snap = null; return; }
    if (el?.closest(".tk-read, article.tk")) { armed = true; snap = null; return; }
    armed = false;
    snap = null;
    document.getSelection()?.removeAllRanges();
    options.onOutside();
  };

  const reselect = (event: MouseEvent) => {
    if (event.button !== 0 || event.shiftKey || event.detail > 1) return;
    const el = elementOf(event.target as Node);
    if (!el?.closest(".tk-read") || interactive(el)) return;
    if (!pointInSelection(event.clientX, event.clientY)) return;
    const line = lineOf(event.target as Node);
    const caret = line ? caretIn(event.clientX, event.clientY, line) : null;
    if (!caret) return;
    const selected = document.getSelection();
    if (!selected) return;
    selected.removeAllRanges();
    try { selected.addRange(caret); } catch { /* жест остаётся у браузера */ }
  };

  const finish = (event: PointerEvent) => {
    const wasArmed = armed;
    const inNote = nativeText(event.target as Node);
    const saved = snap?.cloneRange() ?? null;
    armed = false;
    snap = null;
    requestAnimationFrame(() => {
      const selected = document.getSelection();
      const live = selected && !selected.isCollapsed && selected.rangeCount === 1 ? selected.getRangeAt(0) : null;
      if (inNote) {
        if (wasArmed && saved && !live) {
          selected?.removeAllRanges();
          try { selected?.addRange(saved); } catch { /* узел уже размонтирован */ }
        }
        return;
      }
      if (wasArmed && saved && (!live || !rangeStaysInReadingText(live))) {
        selected?.removeAllRanges();
        try { selected?.addRange(saved); } catch { /* узел уже размонтирован */ }
      }
      if (wasArmed) options.onSettle();
    });
  };

  const dragStart = (event: DragEvent) => {
    const el = elementOf(event.target as Node);
    if (!el?.closest(".tk-read") || el.closest("[draggable='true']")) return;
    event.preventDefault();
  };

  document.addEventListener("pointerdown", down);
  document.addEventListener("mousedown", reselect, true);
  document.addEventListener("selectionchange", remember);
  document.addEventListener("pointerup", finish);
  document.addEventListener("dragstart", dragStart, true);
  return () => {
    document.removeEventListener("pointerdown", down);
    document.removeEventListener("mousedown", reselect, true);
    document.removeEventListener("selectionchange", remember);
    document.removeEventListener("pointerup", finish);
    document.removeEventListener("dragstart", dragStart, true);
  };
}
