"use client";

import { useT } from "@/lib/i18n/client";
import styles from "./ClassRoom.module.css";

export function HomeworkProgressLine({ done, total, remaining, label }: {
  done: number; total: number; remaining: number; label: string;
}) {
  const { t } = useT();
  const complete = total > 0 && remaining <= 0;
  const width = complete ? 100 : total > 0 ? Math.max(0, Math.min(100, done / total * 100)) : 0;
  return <div className={styles.homeworkProgressLine}>
    <span className="hwbar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={complete ? total : done}>
      <i style={{ width: `${width}%` }} />
    </span>
    <span>{t("cls.hwLeft", { n: remaining })}</span>
  </div>;
}
