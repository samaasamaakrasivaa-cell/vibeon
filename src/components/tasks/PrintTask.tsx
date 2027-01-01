// Задание для печати (PDF): без интерактива; с ключами — ответы под заданием.
import { materialAnswerOn } from "@/lib/tasks/image-answer";
import { isFreeSort, rankItems, freeColumns } from "@/lib/tasks/free-columns";
import React from "react";
import { buildCrossword, fmtTime, parse, shuffle } from "@/lib/tasks/parse";
import type { TaskData } from "./TaskView";
import { safeRichHtml } from "@/lib/tasks/rich-html";

const line = (n = 12) => "_".repeat(n);

function PrintImages({ images, answer }: { images: NonNullable<TaskData["options"]["images"]>; answer?: boolean }) {
  return <div className="pimgs">{images.map((im, i) => <figure key={i} className={im.size === "s" ? "pimg-small" : undefined}>
    <img src={im.src} alt={im.caption ?? ""} />
    {im.caption && <figcaption>{im.caption}</figcaption>}
    {answer && Array.from({ length: 6 }, (_, index) => <div key={index}>{line(60)}</div>)}
  </figure>)}</div>;
}

export function PrintTask({ task, n, keys }: { task: TaskData; n: number; keys: boolean }) {
  const o = task.options ?? {};
  // The route already excludes hidden notes; never emit them even if the component is reused directly.
  if (o.teacherOnly || o.hidden) return null;
  const p = parse(task.type === "text" && o.markable ? "mark" : task.type, task.content);
  const listClass = o.nonum ? "p-nonum" : undefined;
  const answers: string[] = [];
  let body: React.ReactNode = null;
  switch (p.kind) {
    case "gaps": {
      const bank = task.type === "drag" || o.mode === "drag" ? shuffle(p.bank, task.id) : null;
      body = (
        <>
          {bank && <div className="pbox">{bank.join("   ·   ")}</div>}
          <ol className={listClass}>{p.lines.map((l, i) => <li key={i}>{l.map((s, k) => {
            if (s.t === "text") return <span key={k}>{s.v}</span>;
            answers.push(`${i + 1}. ${s.answers.join(" / ")}`);
            if (task.type === "dropdown") return <span key={k}> ({s.options!.join(" / ")}) </span>;
            if (task.type === "errors") return <u key={k}>{s.options!.find((x) => !s.answers.includes(x)) ?? s.options![0]}</u>;
            return <span key={k}>{line(Math.max(8, (s.answers[0]?.length ?? 0) + 4))}{s.hint ? ` (${s.hint})` : ""}</span>;
          })}</li>)}</ol>
        </>
      );
      break;
    }
    case "test":
      body = <>{p.context && <div className="pcontext" dangerouslySetInnerHTML={{ __html: safeRichHtml(p.context) }} />}<ol className={listClass}>{p.qs.map((q, i) => { answers.push(`${i + 1}. ${q.correct.map((c) => String.fromCharCode(97 + c)).join(", ")}`); return <li key={i}>{q.q}<div className="popts">{q.options.map((op, k) => <span key={k}>{String.fromCharCode(97 + k)}) {op}</span>)}</div></li>; })}</ol></>;
      break;
    case "tf":
      body = <ol className={listClass}>{p.items.map((it, i) => { answers.push(`${i + 1}. ${it.a}`); return <li key={i}>{it.s} &nbsp; T / F{p.ns || o.ns ? " / NS" : ""}</li>; })}</ol>;
      break;
    case "pairs": {
      const right = shuffle(p.pairs.map((_, i) => i), task.id);
      right.forEach((ri, k) => (answers[ri] = `${ri + 1} — ${String.fromCharCode(97 + k)}`));
      body = <div className="pcols"><ol>{p.pairs.map((x, i) => <li key={i}>{x[0]}</li>)}</ol><ol type="a">{right.map((ri) => <li key={ri}>{p.pairs[ri][1]}</li>)}</ol></div>;
      break;
    }
    case "mark": {
      // печать: текст без скобок; в ключах — слова, которые нужно было найти
      const tg = p.lines.flat().filter((x) => x.t === "w" && x.target).map((x) => x.v);
      if (tg.length) answers.push(tg.join(", "));
      body = <div>{p.lines.map((l, i) => <p key={i} className="m-0">{l.map((x) => x.v).join("") || "\u00a0"}</p>)}</div>;
      break;
    }
    case "columns": {
      const words = shuffle(p.cols.flatMap((c) => c.words), task.id);
      p.cols.forEach((c) => answers.push(`${c.name}: ${c.words.join(", ")}`));
      body = <><div className="pbox">{words.join("   ·   ")}</div><div className="pcols">{p.cols.map((c) => <div key={c.name}><b>{c.name}</b><br />{line(20)}<br />{line(20)}</div>)}</div></>;
      break;
    }
    case "sentences":
      body = <ol className={listClass}>{p.items.map((toks, i) => { answers.push(`${i + 1}. ${toks.join(" ")}`); return <li key={i}>{shuffle(toks, task.id + i).join(" / ")}<br />{line(40)}</li>; })}</ol>;
      break;
    case "words":
      if (task.type === "picture") {
        // Paper retains the same image positions and shuffled word bank as the interactive card.
        p.items.forEach((it, i) => answers.push(`${i + 1}. ${it.word}`));
        body = <><div className="pbox">{shuffle(p.items.map(it => it.word), task.id).join("   ·   ")}</div>
          <div className="ppics">{p.items.map((it, i) => <figure key={i}>
            {o.pics?.[i] && <img src={o.pics[i]} alt="" />}
            <figcaption>{i + 1}. {line(16)}</figcaption>
          </figure>)}</div></>;
      } else if (task.type === "crossword" && p.items.length) {
        const cw = buildCrossword(p.items);
        const nums = new Map(cw.words.map((w) => [`${w.row},${w.col}`, w.n]));
        cw.words.forEach((w) => answers.push(`${w.n}${w.across ? "→" : "↓"} ${w.word}`));
        body = (
          <>
            <table className="pcw"><tbody>{cw.grid.map((r, i) => <tr key={i}>{r.map((ch, j) => <td key={j} className={ch ? "c" : ""}>{nums.get(`${i},${j}`) ?? ""}{keys && ch ? <b>{ch}</b> : null}</td>)}</tr>)}</tbody></table>
            <div className="pcols"><div><b>Across</b>{cw.words.filter((w) => w.across).map((w) => <div key={w.n}>{w.n}. {w.clue}</div>)}</div><div><b>Down</b>{cw.words.filter((w) => !w.across).map((w) => <div key={w.n}>{w.n}. {w.clue}</div>)}</div></div>
          </>
        );
      } else {
        body = <ol className={listClass}>{p.items.map((it, i) => { answers.push(`${i + 1}. ${it.word}`); return <li key={i}>{task.type === "letters" ? shuffle(it.word.split(""), task.id + i).join(" ") : ""} {it.hint && `(${it.hint})`} {line(16)}</li>; })}</ol>;
      }
      break;
    case "lines":
      if (task.type === "textorder") {
        // закреплённые строки стоят на своих местах, остальные перемешаны
        const fx = new Set(o.fixed ?? []);
        const free = shuffle(p.items.map((_, i) => i).filter((i) => !fx.has(i)), task.id);
        let j = 0;
        const ord = p.items.map((_, i) => (fx.has(i) ? i : free[j++]));
        ord.forEach((v, k) => (answers[v] = `${String.fromCharCode(97 + k)}`));
        body = <ol type="a">{ord.map((v, k) => <li key={v}>{p.items[v]} &nbsp; {fx.has(k) ? <b>({k + 1})</b> : "___"}</li>)}</ol>;
      } else if (task.type === "dictation") {
        p.items.forEach((s, i) => answers.push(`${i + 1}. ${s}`));
        body = <ol className={listClass}>{p.items.map((_, i) => <li key={i}>{line(50)}</li>)}</ol>;
      } else body = <ol className={listClass}>{p.items.map((q, i) => <li key={i}>{q}{task.type === "open" && <><br />{line(50)}</>}</li>)}</ol>;
      break;
    case "pairsArrow":
      body = <ol className={listClass}>{p.items.map((it, i) => { answers.push(`${i + 1}. ${it.answers.join(" / ")}`); return <li key={i}>{it.q} {it.key && <b>{it.key}</b>}<br />{line(50)}</li>; })}</ol>;
      break;
    case "wordset":
      body = <table className="pwords"><tbody>{p.items.map((w, i) => <tr key={i}><td><b>{w.word}</b></td><td>{w.definition && <div>{w.definition}</div>}<div>{w.tr}</div></td><td>{w.ex.split("\n").map((x,j)=><div key={j}><i>{x}</i></div>)}</td></tr>)}</tbody></table>;
      break;
    default:
      if (task.type === "freerank") body = <div>{rankItems(task.content).map((item, i) => <p key={i}>{line(4)} {item}</p>)}</div>;
      else if (task.type === "freecolumns") {
        const layout = freeColumns(task.content);
        body = layout && <><div className="pbox">{layout.items.join(" · ")}</div>
          {layout.names.map(name => <p key={name}><b>{name}</b> {line(32)}</p>)}</>;
      } else if (task.type === "image") body = <PrintImages images={o.images ?? []} answer={o.answer} />;
      else if (task.type === "video" || task.type === "audio") body = <>
        <p className="pmedia-source">{o.src}</p>
        {task.type === "video" && (o.clipStart !== undefined || o.clipEnd !== undefined) && <p>{fmtTime(o.clipStart ?? 0)}{o.clipEnd !== undefined && ` – ${fmtTime(o.clipEnd)}`}</p>}
        {o.script && (keys || o.showScript === true) && <div className="ptranscript" dangerouslySetInnerHTML={{ __html: safeRichHtml(o.script) }} />}
      </>;
      else if (task.type === "link") body = <p>{o.label} {o.url}</p>;
      else if (task.type === "essay" || task.type === "record") body = <><div className="ptext" dangerouslySetInnerHTML={{ __html: safeRichHtml(task.content) }} />{task.type === "essay" && Array.from({ length: 8 }, (_, i) => <div key={i}>{line(60)}</div>)}</>;
      else if (task.type === "divider") return <hr />;
      else body = <div className="ptext" dangerouslySetInnerHTML={{ __html: safeRichHtml(task.content) }} />;
  }
  return (
    <section className="ptask">
      <h3 style={{ whiteSpace: "pre-line" }}>{n ? `${n}. ` : ""}{task.title.replace(/\*\*|__|==|\{\/?\w*\}/g, "")}</h3>
      {!o.help?.hidden && (o.help?.vocab || o.help?.grammar) && <p className="small"><b>Useful phrases:</b> {[o.help.vocab, o.help.grammar].filter(Boolean).join("\n").split("\n").filter((x) => x.trim()).join(" · ")}</p>}
      {(task.type === "text" || task.type === "textorder") && !!o.images?.length && <PrintImages images={task.type === "text" ? o.images.slice(0, 1) : o.images} />}
      {(materialAnswerOn(task) || task.type === "essay" || (task.type === "image" && o.answer)) && !!o.limitWords && <p className="small">Word limit: {o.limitWords}</p>}
      {body}
      {materialAnswerOn(task) && Array.from({ length: 6 }, (_, i) => <div key={i}>{line(60)}</div>)}
      {keys && answers.filter(Boolean).length > 0 && <div className="pkey"><b>Key:</b> {answers.filter(Boolean).join("; ")}</div>}
      {keys && !isFreeSort(task.type) && o.teacherKey && <div className="pkey" style={{ whiteSpace: "pre-line" }}><b>Key:</b> {o.teacherKey}</div>}
    </section>
  );
}
