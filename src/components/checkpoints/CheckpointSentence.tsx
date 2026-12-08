"use client";

import { useState } from "react";
import { sentenceOrder } from "@/lib/checkpoints/sentence";
import { useT } from "@/lib/i18n/client";

export function CheckpointSentence({ tokens, value, onChange }: { tokens: string[]; value: string; onChange: (value: string) => void }) {
  const { t } = useT();
  const [picked, setPicked] = useState<number>();
  const [dragged, setDragged] = useState<number>();
  const order = sentenceOrder(value, tokens.length) ?? [];
  function update(next: number[]) {
    onChange(next.length ? JSON.stringify(next) : "");
    setPicked(undefined);
    setDragged(undefined);
  }
  function move(token: number, before?: number) {
    const next = order.filter(current => current !== token);
    const at = before === undefined ? -1 : next.indexOf(before);
    next.splice(at < 0 ? next.length : at, 0, token);
    update(next);
  }
  return <div className="min-w-0 flex flex-col gap-2">
    <div className="tk-build">
      {!order.length && <span className="hint">{t("tk.tapWords")}</span>}
      {order.map(token => <button key={token} type="button" className={`tk-chip ${picked === token ? "sel" : ""}`}
        draggable aria-pressed={picked === token}
        onDragStart={event => { event.dataTransfer.setData("text/plain", String(token)); setDragged(token); setPicked(undefined); }}
        onDragEnd={() => setDragged(undefined)}
        onDragOver={event => { if (dragged !== undefined) event.preventDefault(); }}
        onDrop={event => { event.preventDefault(); if (dragged !== undefined && token !== dragged) move(dragged, token); }}
        onClick={() => {
          if (picked === undefined) setPicked(token);
          else if (picked === token) update(order.filter(current => current !== token));
          else move(picked, token);
        }}>{tokens[token]}</button>)}
      {(picked !== undefined || dragged !== undefined) && <button type="button" className="tk-chip tk-end"
        onClick={() => { if (picked !== undefined) move(picked); }}
        onDragOver={event => { if (dragged !== undefined) event.preventDefault(); }}
        onDrop={event => { event.preventDefault(); if (dragged !== undefined) move(dragged); }}>{t("tk.toEnd")}</button>}
    </div>
    {picked !== undefined && <span className="small muted">{t("tk.moveHint")}</span>}
    <div className="tk-bank">
      {tokens.map((token, index) => <button key={index} type="button" className="tk-chip" disabled={order.includes(index)}
        onClick={() => move(index, picked)}>{token}</button>)}
    </div>
  </div>;
}
