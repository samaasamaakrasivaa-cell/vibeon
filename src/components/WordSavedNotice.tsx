"use client";

import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { Icon } from "./Icon";
import styles from "./WordSavedNotice.module.css";

type Notice = { word: string; translation: string | null; kind: "added" | "updated" };

export function useWordSavedNotice() {
  const [notice, showWordSaved] = useState<Notice | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => showWordSaved(null), 3200);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  return { notice, showWordSaved };
}

export function WordSavedNotice({ notice }: { notice: Notice | null }) {
  const { t } = useT();
  const translation = notice?.translation?.trim();
  return (
    <div className={styles.position} role="status" aria-atomic="true">
      {notice && (
        <div className={styles.card}>
          <div className={styles.caption}>
            <Icon name="check" size="sm" />
            <span>{t(notice.kind === "added" ? "wd.wordAddedToast" : "wd.translationUpdated")}</span>
          </div>
          <div className={styles.entry}>
            <strong lang="en">{notice.word}</strong>
            {translation && <span className={styles.translation}>{translation}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
