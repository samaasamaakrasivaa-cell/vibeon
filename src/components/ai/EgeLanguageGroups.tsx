"use client";

import { ege38Language } from "@/lib/ege-writing-38";
import { penaltyCap } from "@/lib/speaking4-score";
import { decisionIssue, mixedGroups, groupCounts, movePosition, type LanguageChoices, type LanguageReview } from "@/lib/ege-language-groups";
import styles from "./EgeLanguageGroups.module.css";

const categories = { pronunciation: "Произношение", grammar: "Грамматика", vocabulary: "Лексика", spelling: "Орфография", punctuation: "Пунктуация" };

export function EgeLanguageGroups({ review, choices, change, speaking, disabled }: {
  review: LanguageReview; choices: LanguageChoices; change: (next: LanguageChoices) => void; speaking?: boolean; disabled?: boolean;
}) {
  const counts = groupCounts(review, choices);
  if (!counts || !choices.length) return null;
  const separated = choices.map((entry, i) => entry.group < 0 ? entry : { ...entry, group: i });
  function limits(data: LanguageChoices) {
    const c = groupCounts(review, data)!;
    if (review.sound) return "предел К3 по фонетике " + penaltyCap(c) + "/3";
    if (speaking) return "предел К3 по лексике и грамматике " + penaltyCap(c) + "/3";
    const score = ege38Language(c.grammar, c.vocabulary, c.spelling, c.punctuation, review.ranges);
    return "К3 " + score.k3 + "/3 · К4 " + score.k4 + "/3 · К5 " + score.k5 + "/2";
  }
  const issue = decisionIssue(review,choices,!!speaking);
  const mixed = mixedGroups(choices);
  const doubtful = choices.some(c => c.group >= 0 && c.severity === "?");
  const alternate = choices.map(c => c.severity === "?" ? { ...c, gross: true } : c);
  function update(index: number, patch: Partial<LanguageChoices[number]>) {
    change(choices.map((c,i) => i === index ? { ...c, ...patch } :
      c.group === choices[index].group && patch.severity ? { ...c, mixed: false } : c));
  }
  const n = choices.filter(c => c.group >= 0).length;
  const roots = new Map<number, Set<number>>();
  for (const [i, { group }] of choices.entries()) {
    if (!roots.has(group)) roots.set(group, new Set());
    roots.get(group)!.add(review.entries[i].start);
  }
  return <details className={styles.panel} open={issue ? true : undefined}>
    <summary>{review.sound ? "Фонетические ошибки" : "Языковые ошибки"} · мест {review.entries.length} · в зачёт {counts.total}
      {speaking && " · грубых " + counts.gross}</summary>
    <p>Проверьте, где нарушено одно и то же правило в одинаковых условиях. Каждая группа учитывается один раз.
      Все пометки останутся в тексте. Здесь меняется только расчёт по критериям.</p>
    {speaking && <p>Грубой считается элементарная ошибка или та, которая исказила смысл. Оговорку, исправленную учеником, исключите из зачёта.</p>}
    <p>Сейчас · {limits(choices)}. {n > counts.total && <>Если считать раздельно · {limits(separated)}.</>}</p>
    {review.version && <small>{review.version} · {speaking ? "У27, с. 9–10 · У26, с. 49–50, 110" : "П27, с. 33 · П26, с. 35, 69–73, 164"}. Объединение повторов — предложение для сверки.</small>}
    {speaking && <p>Для 3 баллов допустимо до 3 групп без грубых, для 2 — до 5, из них до 2 грубых, для 1 — до 7, из них до 3 грубых. Для каждого канала действует свой предел.</p>}
    {doubtful && <p>Пока спорные места считаются негрубыми. Если подтвердить все как грубые · {limits(alternate)}.</p>}
    {issue && <p role="alert">{issue}</p>}
    <fieldset disabled={disabled}>
      {review.entries.map(({ quote, correction, kind, start, rule, basis, severity }, index) => {
        const choice = choices[index];
        const { group, gross } = choice;
        const label = (review.sound ? "Ф" : "") + "№" + (index + 1);
        const severityValue = choice.severity ?? (gross ? "E" : "N");
        const repeats = group >= 0 && roots.get(group)!.size > 1;
        return <div key={index} className={styles.row}>
          <div>
            <strong>№{index + 1} · {categories[kind]}</strong>
            <p>«{quote}»{correction !== undefined && <> → <em>{correction || "удалить"}</em></>}</p>
            {rule && <small>{rule}</small>}
            {speaking && basis && <p className={styles.basis}>Предложение · {severity === "?" ? "сверить" : severity === "E" ? "элементарная" : "негрубая"}. {basis}</p>}
            {repeats && <p>Мест в группе · {roots.get(group)!.size}. Для снятия всей ошибки исправьте каждое вхождение.</p>}
            {group === index && <small>Без этой группы · {limits(choices.map(c => c.group === index ? { ...c, group: -1 } : c))}.</small>}
          </div>
          <div>
            <label>Как учесть {label}
              <select className="input" value={group} onChange={(event) => change(movePosition(choices, index, Number(event.target.value)))}>
                <option value={index}>{group === index && repeats ? "Начало группы" : "Отдельная ошибка"}</option>
                {choices.slice(0, index).map((other, i) => other.group === i && review.entries[i].kind === kind &&
                  (!review.sound || review.entries[i].quote.trim().toLowerCase() === quote.trim().toLowerCase()) &&
                  (i === group || !roots.get(i)?.has(start)) &&
                  <option key={i} value={i}>Повтор №{i + 1} · {review.entries[i].quote.slice(0, 40)}</option>)}
                <option value={-1}>Не учитывать</option>
              </select>
            </label>
            {group < 0 && <label>Причина исключения {label}
              <select className="input" value={choice.excluded ?? "teacher"}
                onChange={e => update(index,{ excluded: e.target.value as typeof choice.excluded })}>
                <option value="teacher">Решение учителя</option>
                <option value="valid">Допустимый вариант</option>
                <option value="advice">Рекомендация</option>
                <option value="duplicate">Дубль</option>
                {speaking && <option value="repair">Самокоррекция</option>}
                {speaking && <option value="asr">Ошибка распознавания</option>}
              </select>
            </label>}
            {speaking && group >= 0 && <>
              <label>Тяжесть ошибки {label}
                <select className="input" value={severityValue} onChange={e => {
                  const next = e.target.value as NonNullable<typeof choice.severity>;
                  update(index,{ severity: next, gross: next !== "N" && next !== "?", reason: undefined, mixed: false });
                }}>
                  <option value="N">Негрубая</option>
                  <option value="E">Грубая · элементарное правило</option>
                  <option value="C">Грубая · потеря смысла</option>
                  <option value="EC">Грубая · оба основания</option>
                  <option value="?">Требуется сверка</option>
                </select>
              </label>
              {gross && <label>{severityValue === "E" ? "Какое правило нарушено" : "Какой смысл потерян"} {label}
                <textarea className="input" rows={2} maxLength={300} value={choice.reason ?? ""}
                  placeholder={severityValue === "E" && severity === "E" && rule ? rule : "Укажите конкретное основание"}
                  onChange={e => update(index,{ reason: e.target.value })}/>
              </label>}
              {group === index && mixed.has(group) && <label className={styles.check}>
                <input type="checkbox" checked={!!choice.mixed} onChange={e => update(index,{ mixed: e.target.checked })}/>
                Подтверждаю одну причину при разной тяжести. Учесть как одну грубую.
              </label>}
            </>}
          </div>
        </div>;
      })}
      <div className={styles.actions}>
        <button className="btn secondary sm" type="button" onClick={() => change(review.suggested)}>Вернуть предложение</button>
        {n > counts.total && <button className="btn secondary sm" type="button"
          onClick={() => change(separated.map(c => ({ ...c, mixed: undefined })))}>Считать повторы отдельно</button>}
      </div>
    </fieldset>
    <small>Без объединения · {n}. После объединения · {counts.total}. {speaking && "Грубых групп · " + counts.gross + "."} Сверьте комментарии перед утверждением.</small>
  </details>;
}
