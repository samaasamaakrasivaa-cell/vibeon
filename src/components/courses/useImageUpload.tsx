"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { useT } from "@/lib/i18n/client";
import type { DictKey } from "@/lib/i18n/dict";
import { upload } from "./CourseView";

function uploadError(error: unknown): DictKey {
  switch (error instanceof Error ? error.message : "") {
    case "size": return "imageUpload.size";
    case "type": return "imageUpload.type";
    case "rate": return "imageUpload.rate";
    default: return "imageUpload.error";
  }
}

export function useImageUpload(apply: (url: string) => void | Promise<void>) {
  const { t } = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ file: File; url?: string; message: DictKey } | null>(null);

  async function send(file: File, uploadedUrl?: string) {
    setBusy(true);
    setFailure(null);
    let url = uploadedUrl;
    try {
      url ??= (await upload(file)).url;
      if (!url) throw new Error("upload");
      await apply(url);
    } catch (error) {
      const message = url ? "imageUpload.save" : uploadError(error);
      setFailure({ file, url, message });
    } finally {
      setBusy(false);
    }
  }

  function onChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file) void send(file);
  }

  return {
    inputRef, onChange, busy, clearError: () => setFailure(null),
    feedback: (
      <>
        {busy && <p className="small muted m-0 mt-2" role="status">{t("imageUpload.busy")}</p>}
        {failure && (
          <div className="mt-2">
            <p className="small m-0" style={{ color: "var(--bad-text)" }} role="alert">{t(failure.message)}</p>
            <button type="button" className="btn secondary sm mt-1" onClick={() => void send(failure.file, failure.url)}>{t("imageUpload.retry")}</button>
          </div>
        )}
      </>
    ),
  };
}
