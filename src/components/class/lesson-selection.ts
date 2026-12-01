function elementOf(node: Node | null): Element | null {
  if (!node) return null;
  return node instanceof Element ? node : node.parentElement;
}

function readingRoot(node: Node | null): HTMLElement | null {
  return elementOf(node)?.closest<HTMLElement>(".tk-read") ?? null;
}

/** Выделение годится, только если оба края внутри текста карточки и в него не попала кнопка. */
export function rangeStaysInReadingText(range: Range): boolean {
  const startRoot = readingRoot(range.startContainer);
  const endRoot = readingRoot(range.endContainer);
  if (!startRoot || startRoot !== endRoot) return false;
  if (!startRoot.contains(range.startContainer) || !startRoot.contains(range.endContainer)) return false;
  try {
    return !range.cloneContents().querySelector("button, .tk-actions, .bplus, .tasktime, .hwgrip");
  } catch {
    return false;
  }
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

function blockOf(node: Node | null): Element | null {
  return elementOf(node)?.closest(".tk-line, h3, p, li") ?? null;
}

function pointerBlock(x: number, y: number): Element | null {
  const hit = document.elementFromPoint(x, y);
  return hit?.closest(".tk-line, h3, p, li") ?? null;
}

function interactive(el: Element | null): boolean {
  return !!el?.closest("button, input, textarea, select");
}

/** Фокус выделения уехал на другую строку, хотя курсор ещё на своей. Так браузер захватывает соседей. */
function jumpedAway(x: number, y: number): boolean {
  const selected = document.getSelection();
  if (!selected || selected.isCollapsed) return false;
  const under = pointerBlock(x, y);
  const focus = blockOf(selected.focusNode);
  if (!under || !focus || !under.closest(".tk-read")) return false;
  return under !== focus;
}

/**
 * Браузер сам ведёт жест. Мы не переписываем диапазон по координатам:
 * такая подмена захватывала строку выше и ниже.
 * Если отпустить мышь на кнопке, браузер либо растягивает фразу до кнопки, либо стирает её.
 * Тогда возвращаем последний диапазон, который целиком лежал в тексте.
 * Повторный жест внутри уже выделенного снимает старое выделение и отдаёт новое браузеру.
 */
export function installLessonSelection(options: {
  inPopup: (node: Node | null) => boolean;
  onOutside: () => void;
  onSettle: () => void;
}): () => void {
  let armed = false;
  let snap: Range | null = null;
  let x = 0;
  let y = 0;

  const track = (event: MouseEvent) => { x = event.clientX; y = event.clientY; };

  const remember = () => {
    if (!armed) return;
    const selected = document.getSelection();
    if (!selected || selected.isCollapsed || selected.rangeCount !== 1) return;
    if (jumpedAway(x, y)) return;
    const range = selected.getRangeAt(0);
    if (!rangeStaysInReadingText(range)) return;
    snap = range.cloneRange();
  };

  const down = (event: PointerEvent) => {
    const target = event.target as Node | null;
    if (options.inPopup(target)) return;
    const el = elementOf(target);
    if (interactive(el)) { armed = false; snap = null; return; }
    if (el?.closest(".tk-read, article.tk")) { armed = true; snap = null; x = event.clientX; y = event.clientY; return; }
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
    document.getSelection()?.removeAllRanges();
  };

  const finish = (event: PointerEvent) => {
    x = event.clientX;
    y = event.clientY;
    const wasArmed = armed;
    const saved = snap?.cloneRange() ?? null;
    armed = false;
    requestAnimationFrame(() => {
      const selected = document.getSelection();
      const live = selected && !selected.isCollapsed && selected.rangeCount === 1 ? selected.getRangeAt(0) : null;
      const jumped = jumpedAway(x, y);
      if (wasArmed && saved && (!live || !rangeStaysInReadingText(live) || jumped)) {
        selected?.removeAllRanges();
        try { selected?.addRange(saved); } catch { /* узел уже размонтирован */ }
      }
      if (wasArmed) options.onSettle();
    });
  };

  document.addEventListener("pointerdown", down);
  document.addEventListener("mousedown", reselect, true);
  document.addEventListener("pointermove", track);
  document.addEventListener("selectionchange", remember);
  document.addEventListener("pointerup", finish);
  return () => {
    document.removeEventListener("pointerdown", down);
    document.removeEventListener("mousedown", reselect, true);
    document.removeEventListener("pointermove", track);
    document.removeEventListener("selectionchange", remember);
    document.removeEventListener("pointerup", finish);
  };
}
