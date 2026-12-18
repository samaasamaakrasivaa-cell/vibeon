import { ege38Communication, writingAspects, type WritingDecision, type WritingEvidence } from "@/lib/ege-writing-38";

const labels = { full: "+ Раскрыт", partial: "± Частично", missing: "− Отсутствует" };
export function WritingContentReview({ evidence, decision, change, disabled }: {
  evidence: WritingEvidence; decision: WritingDecision; disabled: boolean; change: (next: WritingDecision) => void;
}) {
  const { statuses, styleTypes } = decision;
  const score = ege38Communication(statuses, styleTypes);
  return <fieldset disabled={disabled} style={{ minWidth:0, border:"1px solid var(--border, #d5dae4)", borderRadius:14, padding:14 }}>
    <legend><strong>К1 · Сверка аспектов</strong></legend>
    {evidence.dataWarning && <label><input type="checkbox" checked={decision.checkedData}
      onChange={e => change({...decision, checkedData:e.target.checked})} /> {evidence.dataWarning} Данные проверены.</label>}
    {evidence.aspects.map((a,i) => {
      const alternative = a.alternative;
      const proposal = (status: typeof a.status) => ege38Communication(statuses.map((s,j) => i === j ? status : s),styleTypes);
      return <div key={i} style={{marginBlock:"0.8rem",overflowWrap:"anywhere"}}>
        <label style={{display:"flex", gap:8, alignItems:"center", flexWrap:"wrap", justifyContent:"space-between"}}>
          <strong>А{i+1} · {writingAspects[i]}</strong>
          <select className="input" style={{width:"auto",maxWidth:"100%"}} value={statuses[i]}
            onChange={e => change({...decision, checkedReadings:false, statuses: statuses.map((s,j) => i===j ? e.target.value as typeof s : s)})}>
            {Object.entries(labels).map(([v,label]) => <option value={v} key={v}>{label}</option>)}
          </select>
        </label>
        <details>
          <summary>{alternative ? "ⓘ Неоднозначная трактовка · Узнать больше" : "На чём основан вывод"}</summary>
          {a.quote && <p>«{a.quote}»</p>}
          <p>Предложение ИИ · {labels[a.status]} · К1 {proposal(a.status)}/3. {a.note}</p>
          {alternative && <p>Другая трактовка · {labels[alternative.status]} · К1 {proposal(alternative.status)}/3. {alternative.reason}</p>}
        </details>
      </div>;
    })}
    <label>А6 · Число разных типов нарушений стиля
      <select className="input" value={styleTypes} onChange={e => change({...decision,styleTypes:Number(e.target.value), checkedReadings:false})}>
        {[0,1,2,3,4].map(n => <option value={n} key={n}>{n}</option>)}
      </select>
    </label>
    <p aria-live="polite">По содержанию · {ege38Communication(statuses,0)}/3. Предел по стилю · {ege38Communication([],styleTypes)}/3.
      Рекомендация К1 · {score}/3. Неполных аспектов · {statuses.filter(s => s==="partial").length}. Пропущено · {statuses.filter(s => s==="missing").length}.</p>
    {evidence.aspects.some(a=>a.alternative) && <label><input type="checkbox" checked={decision.checkedReadings}
      onChange={e=>change({...decision,checkedReadings:e.target.checked})}/> Я сверил спорные трактовки и выбрал статусы выше.</label>}
  </fieldset>;
}
