"use client";

import { useId, useState } from "react";
import { Icon } from "../Icon";
import styles from "./EgeReportText.module.css";

// Presentation only. Never round-trip rendered markup into a teacher's saved text.
const label = /(?:^|(?<=\s))(Что проверялось|Проверялось|Что выполнено хорошо|Удалось|Что упущено|Упущено|Важно|Что доработать|Как доработать|Как улучшить|Исправление|Пример исправления|Пример улучшения|Общее основание|Категории|Сопоставимость|Связь с различием|Наблюдение|Смысловое различие|Совет без снижения балла|Как углубить сравнение|Почему сравнение удачно|Пример более глубокого сравнения|Фото [12]|Рекомендация|Individual feedback)(?:[ \t]*[:·—]|(?=[ \t]*$))/gu;
function reportLine(line: string) {
  if (line.startsWith("Можно усилить · на балл не влияет")) return <em>{line}</em>;
  if (/^Аспект [1-6](?:\. | · )/u.test(line)) return <strong className={styles.title}>{line}</strong>;
  const labels = Array.from(line.matchAll(label));
  if (!labels.length) {
    const arrow = line.indexOf("» → ");
    return arrow < 0 ? line : <>{line.slice(0, arrow + 4)}<em>{line.slice(arrow + 4)}</em></>;
  }
  return <>{line.slice(0, labels[0].index)}{labels.map((part, i) => {
    const content = line.slice(part.index + part[0].length, labels[i + 1]?.index);
    const example = /^(Пример|Исправление|Как доработать)/u.test(part[1]);
    return <span className={styles.item} key={part.index}><strong>{part[0]}</strong>{" "}
      {example ? <em>{content.trimStart()}</em> : content.trimStart()}</span>;
  })}</>;
}

export function EgeReportText({ text }: { text: string }) {
  return <span className={styles.text}>{text.split(/\r?\n/u).map((line, i) =>
    <span key={i} className={styles.line}>{line ? reportLine(line) : <br />}</span>)}</span>;
}

export function EgeComment({ label, value, change, rows = 3, maxLength = 6000, disabled, required }: {
  label: string; value: string; change: (text: string) => void; rows?: number;
  maxLength?: number; disabled?: boolean; required?: boolean;
}) {
  const id = useId();
  const [editing, setEditing] = useState(!value.trim());
  const editor = editing || !value.trim();
  return <div className={styles.field}>
    <div className={styles.heading}>
      {editor ? <label htmlFor={id}>{label}</label> : <span>{label}</span>}
      {value.trim() && <button type="button" disabled={disabled} aria-controls={id}
        aria-label={(editor ? "Просмотр · " : "Изменить · ") + label}
        onClick={() => setEditing(!editor)}>
        {!editor && <Icon name="pencil" size="sm" />}{editor ? "Просмотр" : "Изменить"}
      </button>}
    </div>
    {editor ? <textarea id={id} className="textarea" rows={rows} value={value}
      required={required} disabled={disabled} maxLength={maxLength}
      placeholder="Добавьте комментарий для ученика" onChange={(event) => change(event.target.value)} />
      : <div id={id} className={styles.preview}><EgeReportText text={value} /></div>}
  </div>;
}
