"use client";
import { useRef, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { importPrompt } from "@/lib/tasks/import-json";
import { Icon } from "../Icon";

export function JsonImportInstructions({ scope = "lesson" }: { scope?: "lesson" | "section" | "exercise" | "exercises" }) {
  const { t, lang } = useT();
  const details = useRef<HTMLDetailsElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState(false);
  const prompt = importPrompt(scope);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
    } catch {
      if (details.current) details.current.open = true;
      field.current?.focus();
      field.current?.select();
    }
  };

  return (
    <div className="mb-3">
      <div className="impjson">
        <span className="small grow">{scope === "section" ? (lang === "en" ? "JSON for a new section" : "JSON для новой секции") : scope === "exercises" ? (lang === "en" ? "JSON for one or more exercises" : "JSON для одного или нескольких упражнений") : t(scope === "exercise" ? "bld.jsonPromptLead" : "ai.jsonLead")}</span>
        <button type="button" className="btn secondary sm" onClick={copy}>
          <Icon name="copy" size="sm" />{t(copied ? "ai.promptCopied" : "ai.promptCopy")}
        </button>
      </div>
      <details ref={details} className="small mt-2">
        <summary className="cursor-pointer">{t("ai.promptView")}</summary>
        <textarea ref={field} className="textarea mt-2 w-full" aria-label={t("ai.promptView")}
          rows={8} readOnly value={prompt} spellCheck={false} />
      </details>
    </div>
  );
}
