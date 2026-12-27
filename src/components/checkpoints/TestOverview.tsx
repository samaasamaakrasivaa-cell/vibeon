import Link from "next/link";
import type { ReactNode } from "react";
import { checkpointPercent } from "@/lib/checkpoints/report";
import { formatCheckpointDueDate } from "@/lib/checkpoints/settings";
import type { TestOverview } from "@/lib/checkpoints/test-overview";
import { translate, type LangCode } from "@/lib/i18n/dict";
import { R_SKILL_NAME, R_TITLES } from "@/lib/placement/report";

const status = {
  assigned: ["blue", "stl.assigned"],
  active: ["blue", "stl.inProgress"],
  submitted: ["orange", "stl.checking"],
  reviewed: ["green", "stl.reviewed"],
} as const;

export function TestOverviewSection({ category, lang, children, actions }: {
  category: TestOverview["category"]; lang: LangCode; children: ReactNode; actions?: ReactNode;
}) {
  return <section className="test-overview-section">
    <header className="test-overview-section-head">
      <h2 className="m-0">{category === "placement" ? "Placement Test" : translate(lang, "stl.checkpoints")}</h2>
      {actions}
    </header>
    {children}
  </section>;
}

export function TestOverviewCards({ tests, lang, timezone, empty, teacher = false }: {
  tests: TestOverview[]; lang: LangCode; timezone: string; empty: string; teacher?: boolean;
}) {
  const locale = lang === "ru" ? "ru-RU" : "en-GB";
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: timezone });
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  if (!tests.length) return <p className="muted small m-0">{empty}</p>;

  return <ul className="test-overview-list m-0 p-0">
    {tests.map(test => {
      const { score, level, outcome, percent } = test;
      const result = score ? checkpointPercent(score.points, score.total, number, score.threshold, score.split)
        : percent !== undefined ? `${number.format(percent)}%` : level;
      const isScore = score || percent !== undefined;
      const [color, label] = status[test.state];
      const waiting = test.revision === "open";
      const resultText = waiting ? "prof.open" : (test.revision === "submitted" || test.state === "submitted") && teacher ? "stl.reviewTest" : "stl.openResult";
      const stateLabel = waiting ? "cls.hwHistoryRevision" : test.revision ? "stl.checking" :
        outcome === "passed" ? "stl.testPassed" : outcome === "retake" ? "stl.testRetake" : label;
      return <li className={`test-overview-card ${test.category}`} key={test.id}>
        <div className="test-overview-info">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className={`pill ${waiting ? "grey" : test.revision || outcome === "retake" ? "orange" : color}`}>{translate(lang, stateLabel)}</span>
            <span className="small muted">
              {translate(lang, test.submitted ? "stl.testTaken" : "stl.testAssignedOn")} <time dateTime={test.at.toISOString()}>{date.format(test.at)}</time>
            </span>
          </div>
          <h3 className="m-0">{test.name ?? translate(lang, test.title)}</h3>
          {test.subtitle && <p className="small muted m-0">{test.subtitle}</p>}
          {(test.state === "assigned" || test.state === "active") && test.dueDate && <p className="small m-0">
            {translate(lang, "st.checkpointDueOn", { date: formatCheckpointDueDate(test.dueDate, lang) })}
          </p>}
          {!!test.skills?.length && <dl className="test-overview-skills m-0">
            {test.skills.map(({ skill, value }) => <div key={skill}>
              <dt>{R_SKILL_NAME[lang][skill]}</dt><dd className="m-0">{value}</dd>
            </div>)}
          </dl>}
        </div>
        {(result || test.start || test.result || test.interim) && <div className="test-overview-result">
          {result && <div className="test-overview-metric">
            <span>{isScore ? translate(lang, "stl.testScore") : R_TITLES[lang].level}</span>
            <strong>{result}</strong>
            {score && <span>{number.format(score.points)} / {number.format(score.total)}</span>}
            {isScore && level && <span>{R_TITLES[lang].level} · {level}</span>}
          </div>}
          {test.start && <Link href={test.start} className="btn primary sm">
            {translate(lang, test.state === "active" ? "pl.continue" : "pl.start")}
          </Link>}
          {test.interim && <Link href={test.interim} prefetch={false} className="btn secondary sm whitespace-normal">
            {lang === "ru" ? "Промежуточные результаты" : "Interim results"}
          </Link>}
          {test.result && <Link href={test.result} prefetch={false} className="btn secondary sm">{translate(lang, resultText)}</Link>}
        </div>}
      </li>;
    })}
  </ul>;
}
