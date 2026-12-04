"use client";
import { useT } from "@/lib/i18n/client";

export function ChatHistoryControls({ before, loading, loadError, loadOlder }: {
  before: string | null; loading: boolean; loadError: boolean; loadOlder: () => Promise<void>;
}) {
  const { t } = useT();
  return before ? (
    <div className="self-center text-center my-1">
      <button type="button" className="btn secondary sm" disabled={loading} onClick={() => void loadOlder()}>
        {t(loading ? "msg.loadingOlder" : "msg.loadOlder")}
      </button>
      {loadError && <p className="small text-bad" role="alert">{t("msg.loadErr")}</p>}
    </div>
  ) : null;
}
