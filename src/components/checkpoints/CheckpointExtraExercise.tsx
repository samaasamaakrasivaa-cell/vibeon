"use client";

import { useRef, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { crosswordCells, type CrosswordPosition, type PublicMarkToken } from "@/lib/checkpoints/extra";
import { sentenceOrder } from "@/lib/checkpoints/sentence";
import { Icon } from "@/components/Icon";
import { AnswerInput } from "@/components/tasks/AnswerText";
import { GrowLine, Inl } from "@/components/tasks/TaskView";

export function CheckpointTextOrder({ tokens, fixed, value, set }: {
  tokens: string[]; fixed: number[]; value: string; set: (value: string) => void;
}) {
  const { t, lang } = useT();
  const order = sentenceOrder(value, tokens.length);
  const rows = order?.length === tokens.length ? order : tokens.map((_, index) => index);
  const free = rows.flatMap((_, index) => fixed.includes(index) ? [] : [index]);
  const drag = useRef<number | null>(null);
  function move(from: number, to: number) {
    const source = free.indexOf(from), destination = free.indexOf(to);
    if (source < 0 || destination < 0 || source === destination) return;
    const reordered = free.map(index => rows[index]);
    const [chosen] = reordered.splice(source, 1);
    reordered.splice(destination, 0, chosen);
    const next = [...rows];
    free.forEach((index, i) => { next[index] = reordered[i]; });
    set(JSON.stringify(next));
  }
  return <div className="flex flex-col gap-2">
    {rows.map((token, position) => {
      const index = free.indexOf(position);
      return <div key={token} className={`tk-row ${index < 0 ? "pinned" : ""}`} draggable={index >= 0}
        onDragStart={event => { drag.current = position; event.dataTransfer.setData("text/plain", String(position)); }}
        onDragEnd={() => { drag.current = null; }}
        onDragOver={event => { if (index >= 0 && drag.current !== null) event.preventDefault(); }}
        onDrop={event => { event.preventDefault(); if (drag.current !== null) move(drag.current, position); drag.current = null; }}>
        <Icon name={index < 0 ? "pin" : "move"} size="sm" />
        <span className="grow">{tokens[token]}</span>
        {index < 0 ? <span className="small">{t("tk.fixedRow")}</span> : <>
          <button type="button" className="iconbtn" aria-label={lang === "ru" ? "Вверх" : "Move up"}
            disabled={index === 0} onClick={() => move(position, free[index - 1])}>↑</button>
          <button type="button" className="iconbtn" aria-label={lang === "ru" ? "Вниз" : "Move down"}
            disabled={index === free.length - 1} onClick={() => move(position, free[index + 1])}>↓</button>
        </>}
      </div>;
    })}
    <p className="hint m-0">{t("tk.orderHint")}</p>
    {!value && <button className="btn secondary self-start" type="button" onClick={() => set(JSON.stringify(rows))}>
      {lang === "ru" ? "Подтвердить этот порядок" : "Keep this order"}
    </button>}
  </div>;
}

export function CheckpointMark({ lines, value, set }: {
  lines: PublicMarkToken[][]; value: string; set: (value: string) => void;
}) {
  const count = lines.flat().filter(token => token.t === "w").length;
  const picked = new Set(sentenceOrder(value, count) ?? []);
  return <div className="flex flex-col gap-2">{lines.map((line, index) => <p key={index} className="m-0">
    {line.map((token, i) => token.t === "x" ? token.v : <button key={i} type="button"
      className={`tk-word ${picked.has(token.i) ? "on" : ""}`} aria-pressed={picked.has(token.i)}
      onClick={() => {
        if (picked.has(token.i)) picked.delete(token.i);
        else picked.add(token.i);
        set(JSON.stringify([...picked].sort((a,b) => a-b)));
      }}>{token.v}</button>)}
  </p>)}</div>;
}

type CrosswordItem = { id: string; question: string; crossword: CrosswordPosition };
export function CheckpointCrossword({ items, values, set }: {
  items: CrosswordItem[]; values: Record<string, string>; set: (id: string, value: string) => void;
}) {
  const { lang, t } = useT();
  const refs = useRef<Record<string, HTMLInputElement | null>>({});
  const words = items.map(item => ({ ...item, cells: crosswordCells(item.crossword) }));
  const cells = new Map<string, string>();
  for (const word of words) word.cells.forEach((pos, index) => {
    const letter = values[word.id]?.[index];
    if (!cells.has(pos) || (letter && letter !== ".")) cells.set(pos, letter === "." ? "" : letter ?? "");
  });
  const starts = new Map(words.map(word => [word.cells[0], word.crossword.number]));
  const rows = Math.max(...words.map(({ crossword: c }) => c.row + (c.across ? 1 : c.length)));
  const cols = Math.max(...words.map(({ crossword: c }) => c.col + (c.across ? c.length : 1)));
  function change(cell: string, text: string) {
    const next = new Map(cells).set(cell, text.toUpperCase().replace(/[^A-Z]/g, "").slice(-1));
    for (const word of words.filter(item => item.cells.includes(cell))) {
      const wordValue = word.cells.map(pos => next.get(pos) || ".").join("");
      set(word.id, /[A-Z]/.test(wordValue) ? wordValue : "");
    }
  }
  return <div className="flex flex-col gap-3">
    <div className="max-w-full overflow-x-auto">
      <div className="tk-cw" style={{ gridTemplateColumns: `repeat(${cols}, 34px)` }}>
        {Array.from({ length: rows * cols }, (_, index) => {
          const row = Math.floor(index / cols), col = index % cols, pos = `${row},${col}`;
          if (!cells.has(pos)) return <div key={pos} />;
          const adjacent = { ArrowRight: `${row},${col+1}`, ArrowLeft: `${row},${col-1}`,
            ArrowDown: `${row+1},${col}`, ArrowUp: `${row-1},${col}` };
          return <div key={pos} className="tk-cell">
            {starts.has(pos) && <span className="tk-cn">{starts.get(pos)}</span>}
            <AnswerInput ref={el => { refs.current[pos] = el; }} value={cells.get(pos) ?? ""} maxLength={1}
              aria-label={`${lang === "ru" ? "Клетка" : "Cell"} ${row+1}–${col+1}`} autoComplete="off" spellCheck={false}
              onAnswer={value => change(pos, value)} onKeyDown={event => {
                const next = adjacent[event.key as keyof typeof adjacent];
                if (next && refs.current[next]) { event.preventDefault(); refs.current[next]?.focus(); }
              }} />
          </div>;
        })}
      </div>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">{[true, false].map(across => <div key={String(across)}>
      <b className="small">{t(across ? "tk.across" : "tk.down")}</b>
      {words.filter(word => word.crossword.across === across).sort((a,b) => a.crossword.number - b.crossword.number).map(word =>
        <button type="button" className="tk-clue small" key={word.id}
          onClick={() => refs.current[word.cells.find(pos => !cells.get(pos)) ?? word.cells[0]]?.focus()}>
          {word.question} ({word.crossword.length})
        </button>)}
    </div>)}</div>
  </div>;
}

export function CheckpointDictation({ attempt, id, question, previewText, audioUrl, value, set }: {
  attempt?: string; id: string; question: string; previewText?: string; audioUrl?: string; value: string; set: (value: string) => void;
}) {
  const { t, lang } = useT();
  const [unavailable, setUnavailable] = useState(false);
  const source = audioUrl ?? (attempt ? `/api/checkpoints/${attempt}/dictation/${encodeURIComponent(id)}` : undefined);
  return <div className="flex flex-col gap-2 min-w-0">
    {source ? <audio controls preload="none" className="w-full" aria-label={`${t("tk.listen")} ${question}`}
      src={source} onError={() => setUnavailable(true)} /> :
      <button type="button" className="btn secondary self-start" disabled={!previewText} onClick={() => {
        if (!previewText || !("speechSynthesis" in window)) { setUnavailable(true); return; }
        const speech = new SpeechSynthesisUtterance(previewText);
        speech.lang = "en-US";
        window.speechSynthesis.speak(speech);
      }}><Icon name="sound" />{t("tk.listen")}</button>}
    {unavailable && <span role="alert" className="small">{lang === "ru" ? "Не удалось воспроизвести диктант." : "Could not play the dictation."}</span>}
    <GrowLine className="input tk-line" label={`${lang === "ru" ? "Диктант" : "Dictation"} ${question}`}
      value={value} maxLength={8000} onChange={set} />
  </div>;
}

export function CheckpointDrag({ lines, bank, values, set }: {
  lines: { text: string }[][] | ({ text: string } | { id: string; hint?: string })[][];
  bank: string[]; values: Record<string, string>; set: (id: string, word: string) => void;
}) {
  const { lang, t } = useT();
  const [target, setTarget] = useState<string>();
  const slots = lines.flat().flatMap(part => "id" in part ? [part.id] : []);
  return <div className="flex flex-col gap-3">
    <ol className="tk-lines">{lines.map((line, number) => <li key={number}><span>{line.map((part, index) => {
      if ("text" in part) return <Inl key={index} text={part.text} />;
      return <button type="button" className={`tk-chip ${target === part.id ? "sel" : ""}`} key={part.id}
        aria-label={`${lang === "ru" ? "Пропуск" : "Gap"} ${slots.indexOf(part.id) + 1}: ${values[part.id] || "—"}`}
        aria-pressed={target === part.id} onClick={() => { if (target === part.id) { set(part.id, ""); setTarget(undefined); } else setTarget(part.id); }}
        onDragOver={event => event.preventDefault()} onDrop={event => {
          event.preventDefault();
          const word = event.dataTransfer.getData("text/plain");
          if (bank.includes(word)) { set(part.id, word); setTarget(undefined); }
        }}>{values[part.id] || "___"}</button>;
    })}</span></li>)}</ol>
    <div className="tk-bank">{bank.map(word => <button key={word} type="button" draggable className="tk-chip"
      onDragStart={event => event.dataTransfer.setData("text/plain", word)} onClick={() => {
        const slot = target ?? slots.find(id => !values[id]);
        if (slot) { set(slot, word); setTarget(undefined); }
      }}>{word}</button>)}</div>
    <p className="hint m-0">{t("tk.tapWords")}</p>
  </div>;
}
