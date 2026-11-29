"use client";
import { Fragment, useState } from "react";
import { applyEdits } from "@/lib/ai/check-core";
import type { EditCategory, ResponseEdit } from "@/lib/placement/ai-feedback";
import { useT } from "@/lib/i18n/client";
import type { Rubric } from "@/lib/placement/rubric";

export function AnnotatedResponse({ text, edits, criteria }: { text: string; edits: ResponseEdit[]; criteria: Rubric[] }) {
  const { t, lang } = useT();
  const [selected, select] = useState<number | null>(null);
  const active = edits.find((e) => e.start === selected);
  const name = (id: string) => {
    const c = criteria.find((x) => x.id === id);
    return lang === "en" ? c?.en || c?.name_ru : c?.name_ru;
  };
  const labels = {
    grammar: ["Грамматика", "Grammar"], vocabulary: ["Лексика", "Vocabulary"], punctuation: ["Пунктуация", "Punctuation"],
    spelling: ["Орфография", "Spelling"], register: ["Регистр", "Register"], cohesion: ["Связность", "Cohesion"],
  } as const;
  const legacyCategories: Partial<Record<string, EditCategory>> = {
    achievement: "register", organisation: "cohesion", discourse: "cohesion", vocabulary: "vocabulary", language: "grammar", grammar: "grammar",
  };
  const category = (e: ResponseEdit) => e.category ?? legacyCategories[e.criterion] ?? "grammar";
  const label = (e: ResponseEdit) => labels[category(e)]?.[lang === "en" ? 1 : 0] ?? name(e.criterion);
  const categories = [...new Set(edits.map(category))].filter(Boolean);
  let end = 0;
  return <div className="pl-annotated">
    {!!categories.length && <div className="pl-edit-legend">{categories.map((key) => <span key={key} data-category={key}>{labels[key][lang === "en" ? 1 : 0]}</span>)}</div>}
    <div className="tpassage plpassage">{edits.map((e) => {
      const preceding = text.slice(end, e.start);
      end = e.end;
      return <Fragment key={e.start}>{preceding}<span role="button" tabIndex={0} className="pl-error-mark" data-category={category(e)}
        aria-pressed={selected === e.start} onPointerEnter={() => select(e.start)} onFocus={() => select(e.start)}
        onClick={() => select(e.start)} onKeyDown={(event) => { if (event.key === "Escape") select(null); if (event.key === "Enter" || event.key === " ") { event.preventDefault(); select(e.start); } }}
        title={`${e.corrected || t("pl.removeFragment")} · ${label(e)} · ${e.explanation}`}>{e.original}</span></Fragment>;
    })}{text.slice(end)}</div>
    {active && <div className="pl-correction" data-category={category(active)} aria-live="polite"><strong>{label(active)}</strong>
      <span><del>{active.original}</del> → <b>{active.corrected || t("pl.removeFragment")}</b></span>
      <span>{active.explanation}</span></div>}
    {!!edits.length && <details><summary className="small">{t("pl.correctedText")}</summary><div className="tpassage plpassage">{applyEdits(text, edits)}</div></details>}
  </div>;
}
