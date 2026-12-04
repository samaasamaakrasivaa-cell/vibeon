"use client";

import { useEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { Icon } from "../Icon";

export function PlacementCopy({ text, link = false }: { text: string; link?: boolean }) {
  const { t } = useT();
  const [state, setState] = useState<"idle" | "copying" | "copied" | "manual">("idle");
  const linkField = useRef<HTMLInputElement>(null);
  const textField = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (state === "manual") {
      const field = link ? linkField.current : textField.current;
      field?.focus();
      field?.select();
    }
    if (state === "copied") {
      const timer = window.setTimeout(() => setState("idle"), 1800);
      return () => window.clearTimeout(timer);
    }
  }, [link, state]);

  async function copy() {
    setState("copying");
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("manual");
    }
  }

  const button = (
    <button type="button" className={link ? "btn primary" : "btn plain sm"} onClick={copy} disabled={state === "copying"}>
      <Icon name={state === "copied" ? "check" : "copy"} size="sm" />
      {state === "copied" ? t("pl.copied") : t("pl.copy")}
    </button>
  );
  const status = (
    <div role="status" className={state === "manual" ? "small muted" : "sr-only"}>
      {state === "copied" ? t("pl.copied") : state === "manual" ? t("pl.copyManual") : ""}
    </div>
  );

  if (link) {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-2">
          <input ref={linkField} className="input min-w-0 grow basis-36" readOnly value={text} onFocus={(e) => e.currentTarget.select()} aria-label={t("pl.linkNew")} />
          {button}
        </div>
        {status}
      </div>
    );
  }

  return (
    <>
      {button}
      <div className={state === "manual" ? "w-full min-w-0" : "contents"}>
        {status}
        {state === "manual" && <textarea ref={textField} className="textarea mt-1" rows={4} readOnly value={text} onFocus={(e) => e.currentTarget.select()} aria-label={t("pl.lessonT")} />}
      </div>
    </>
  );
}
