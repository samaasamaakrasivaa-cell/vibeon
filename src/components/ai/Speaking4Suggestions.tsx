"use client";

import { useEffect, useRef, useState } from "react";
import { comparisonHintLimit } from "@/lib/ege-speaking-4";
import styles from "./Speaking4Condition.module.css";
import type { ComparisonOption } from "@/lib/speaking4-options";

const failures: Record<number, string> = {
  402: "Для подсказок нужен тариф с проверкой ИИ.",
  409: "Условие изменилось или недоступно. Откройте проверку заново.",
  422: "Не удалось подобрать сопоставимые варианты. Сверьте пункты 2 и 3 плана и действия на фото.",
  423: "Автоматический запрос уже выполнялся. Если варианты не появились, повторите запрос кнопкой.",
  429: "Достигнут лимит запросов. Попробуйте позже.",
};

export function ComparisonExamples({ pros, cons }: { pros: string[]; cons: string[] }) {
  return <div className={styles.examples} aria-live="polite">
    <b>Возможные аргументы</b>
    {pros.map((pro, i) => <div key={i}>
      <strong>Фото {i + 1}</strong>
      <span><b>Плюс</b> · {pro}</span>
      <span><b>Минус</b> · {cons[i]}</span>
    </div>)}
  </div>;
}

type Proposal = { subject: string; option: ComparisonOption };
export function Speaking4Suggestions({ endpoint, command, manual, auto, hint, onResult, onApply }: {
  endpoint: string;
  command: string;
  manual: string;
  auto: boolean;
  hint: string;
  onApply: (value: Proposal) => void;
  onResult: (value: { subject: string; options: ComparisonOption[] }) => void;
}) {
  const [idea, setIdea] = useState("");
  const [proposal, setProposal] = useState<Proposal>();
  const custom = idea.trim();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const started = useRef(false);
  const mounted = useRef(false);
  // Parent keys this component by the complete request context. Ignore responses
  // after changing a source, editing facts or confirming a different revision.
  async function generate(body: string, teacherHint?: string) {
    setPending(true);
    setError("");
    setProposal(undefined);
    try {
      const result = await fetch(endpoint + "/suggestions", {
        method: "POST", headers: { "Content-Type": "application/json" }, body, cache: "no-store",
        signal: AbortSignal.timeout(40000),
      });
      if (!result.ok) throw new Error(String(result.status));
      const data = await result.json();
      if (!mounted.current) return;
      if (teacherHint) setProposal({ subject: data.subject, option: data.options[0] });
      else onResult(data);
    } catch (e) {
      const status = Number(e instanceof Error && e.message);
      if (mounted.current) setError(teacherHint && status === 422
        ? "Не удалось связать идею с обеими фотографиями. Уточните, какие два способа сравнить."
        : failures[status] ??
        "Не удалось получить варианты. Повторите запрос или заполните поля вручную.");
    } finally {
      if (mounted.current) setPending(false);
    }
  }
  useEffect(() => {
    mounted.current = true;
    if (auto && !started.current && !hint) {
      started.current = true;
      void generate(command);
    }
    return () => { mounted.current = false; };
  }, [auto, command, hint]);
  const option = proposal?.option;
  const guided = option && /teacher|instructor|tutor/iu.test([option.first, option.second, option.statement].join(" "));
  return <>
    <label className={styles.idea}>Своя идея для сравнения · необязательно
      <input className="input" type="text" autoComplete="off" maxLength={comparisonHintLimit}
        value={idea} disabled={pending} placeholder="Например, independent vs teacher-guided"
        onChange={event => {
          setIdea(event.target.value);
          setProposal(undefined);
          setError("");
        }} />
    </label>
    <p className="small muted">Напишите по-русски или по-английски, без имён и контактов. Идея уйдёт в ИИ только по кнопке вместе с темой, планом и описаниями фото.</p>
    <div className={styles.bar}>
      <button className="btn tinted sm" type="button" disabled={pending || !!hint}
        onClick={() => custom ? void generate(JSON.stringify({ ...JSON.parse(manual), hint: custom }), custom) : void generate(manual)}>
        {custom ? "Предложить сравнение по моей идее" : "Предложить варианты сравнения с ИИ"}
      </button>
      {idea && <button className="btn secondary sm" type="button" disabled={pending}
        onClick={() => { setIdea(""); setProposal(undefined); setError(""); }}>Очистить идею</button>}
    </div>
    <p className="small muted" role="status">{pending ? "Подбираем сравнение и аргументы для обеих фотографий…" :
      hint || error || (proposal ? "Вариант готов. Сверьте его с фотографиями перед применением." :
        "Ответ ученика и сами фото не отправляются.")}</p>
    {proposal && option && <div role="region" aria-label="Вариант по вашей идее" className={styles.proposal}>
      <strong>Вариант по вашей идее</strong>
      <dl>
        <dt>Предмет сравнения</dt><dd>{proposal.subject}</dd>
        <dt>Основание сравнения</dt><dd>{option.axis}</dd>
        <dt>Сопоставляемые категории</dt><dd>{option.first} vs {option.second}</dd>
        <dt>Формулировка различия</dt><dd>{option.statement}</dd>
      </dl>
      <ComparisonExamples {...option} />
      {guided && <p className={styles.warning}>Сверьте по фото, действительно ли преподаватель направляет работу. Присутствия группы учеников для такого вывода недостаточно.</p>}
      <div className={styles.bar}>
        <button type="button" className="btn primary sm" onClick={() => {
          onApply(proposal);
          setProposal(undefined);
        }}>{guided ? "Сверено с фото · применить" : "Применить вариант"}</button>
        <button type="button" className="btn secondary sm" onClick={() => setProposal(undefined)}>Оставить текущий</button>
      </div>
    </div>}
  </>;
}
