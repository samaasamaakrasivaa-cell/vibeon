"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import { checkWordExample, type ExampleSource } from "@/lib/student/check-word-example";
import { Icon } from "../Icon";

type Props = { source: ExampleSource; word: string; text: string; apply: (text: string) => void };
type Feedback = Awaited<ReturnType<typeof checkWordExample>>;

export function ExampleCheck(props: Props) {
  // A late response belongs only to the exact draft and card that requested it.
  return <DraftCheck key={JSON.stringify([props.source, props.word, props.text])} {...props} />;
}

function DraftCheck({ source, word, text, apply }: Props) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Feedback | null>(null);

  async function check() {
    if (!text.trim() || busy) return;
    setBusy(true);
    setResult(null);
    try {
      setResult(await checkWordExample(source, word, text));
    } catch {
      setResult({ status: "unavailable" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-w-0 text-[13px] [overflow-wrap:anywhere]">
      <div className="flex items-center justify-end gap-2">
        {result?.status === "ok" && <span className="text-ok" role="status">{t("wd.exampleOk")}</span>}
        <button type="button" className="btn plain sm" disabled={busy || !text.trim()} onClick={() => void check()}>
          <Icon name="spark" size="sm" />{t(busy ? "ai.checking" : "ai.check")}
        </button>
      </div>
      {result && result.status !== "ok" && (
        <div className="mt-1 rounded-xl bg-[var(--accent-bg)] p-3" role="status">
          {result.status === "fix" && <div lang="en" className="mb-1 text-[15px] font-semibold">{result.corrected}</div>}
          {"explanation" in result ? result.explanation :
            t(result.status === "input" ? "wd.exampleInput" : result.status === "limit" ? "wd.cardLimit" : "ai.err.fail")}
          {(result.status === "fix" || result.status === "hint") && (
            <div className="mt-2 flex flex-wrap gap-2">
              {result.status === "fix" && <button type="button" className="btn primary sm"
                onClick={() => apply(result.corrected)}>{t("wd.applyExample")}</button>}
              <button type="button" className="btn plain sm" onClick={() => setResult(null)}>{t("wd.keepExample")}</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
