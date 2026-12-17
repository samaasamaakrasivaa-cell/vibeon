"use client";

import { ege38Language } from "@/lib/ege-writing-38";
import { penaltyCap } from "@/lib/speaking4-score";
import { groupCounts, movePosition, type LanguageChoices, type LanguageReview } from "@/lib/ege-language-groups";
import styles from "./EgeLanguageGroups.module.css";

const categories = { grammar: "Грамматика", vocabulary: "Лексика", spelling: "Орфография", punctuation: "Пунктуация" };

export function EgeLanguageGroups({ review, choices, change, speaking, disabled }: {
  review: LanguageReview; choices: LanguageChoices; change: (next: LanguageChoices) => void; speaking?: boolean; disabled?: boolean;
}) {
  const counts = groupCounts(review, choices);
  if (!counts || !choices.length) return null;
  const separated = choices.map((entry, i) => entry.group < 0 ? entry : { ...entry, group: i });
  function limits(data: LanguageChoices) {
    const c = groupCounts(review, data)!;
    if (speaking) return "предел К3 по лексике и грамматике " + penaltyCap(c) + "/3";
    const score = ege38Language(c.grammar, c.vocabulary, c.spelling, c.punctuation, review.ranges);
    return "К3 " + score.k3 + "/3 · К4 " + score.k4 + "/3 · К5 " + score.k5 + "/2";
  }
  const n = choices.filter(c => c.group >= 0).length;
  const roots = new Map<number, Set<number>>();
  for (const [i, { group }] of choices.entries()) {
    if (!roots.has(group)) roots.set(group, new Set());
    roots.get(group)!.add(review.entries[i].start);
  }
  return <details className={styles.panel}>
    <summary>Языковые ошибки · мест {review.entries.length} · в зачёт {counts.total}
      {speaking && " · грубых " + counts.gross}</summary>
    <p>Проверьте, где нарушено одно и то же правило в одинаковых условиях. Каждая группа учитывается один раз.
      Все пометки останутся в тексте. Здесь меняется только расчёт по критериям.</p>
    {speaking && <p>Грубой считается элементарная ошибка или та, которая исказила смысл. Оговорку, исправленную учеником, исключите из зачёта.</p>}
    <p>Сейчас · {limits(choices)}. {n > counts.total && <>Если считать раздельно · {limits(separated)}.</>}</p>
    <fieldset disabled={disabled}>
      {review.entries.map(({ quote, correction, kind, start, rule }, index) => {
        const { group, gross } = choices[index];
        const repeats = group >= 0 && roots.get(group)!.size > 1;
        return <div key={index} className={styles.row}>
          <div>
            <strong>№{index + 1} · {categories[kind]}</strong>
            <p>«{quote}»{correction !== undefined && <> → <em>{correction || "удалить"}</em></>}</p>
            {rule && <small>{rule}</small>}
          </div>
          <div>
            <label>Как учесть №{index + 1}
              <select className="input" value={group} onChange={(event) => change(movePosition(choices, index, Number(event.target.value)))}>
                <option value={index}>{group === index && repeats ? "Начало группы" : "Отдельная ошибка"}</option>
                {choices.slice(0, index).map((other, i) => other.group === i && review.entries[i].kind === kind &&
                  (i === group || !roots.get(i)?.has(start)) &&
                  <option key={i} value={i}>Повтор №{i + 1} · {review.entries[i].quote.slice(0, 40)}</option>)}
                <option value={-1}>Не учитывать</option>
              </select>
            </label>
            {speaking && group >= 0 && <label className={styles.check}><input type="checkbox" checked={gross}
              onChange={() => change(choices.map((c, i) => i === index ? { ...c, gross: !gross } : c))} />Грубая ошибка №{index + 1}</label>}
          </div>
        </div>;
      })}
      <div className={styles.actions}>
        <button className="btn secondary sm" type="button" onClick={() => change(review.suggested)}>Вернуть предложение</button>
        {n > counts.total && <button className="btn secondary sm" type="button"
          onClick={() => change(separated)}>Считать повторы отдельно</button>}
      </div>
    </fieldset>
    <small>Без объединения · {n}. После объединения · {counts.total}. {speaking && "Грубых групп · " + counts.gross + "."} Сверьте комментарии перед утверждением.</small>
  </details>;
}
