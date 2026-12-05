"use client";

import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { Icon } from "../Icon";
import styles from "./HomeworkWriting.module.css";

export function WritingAnnotationDialog({ anchor, title, onClose, children }: {
  anchor: DOMRect | undefined;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useLayoutEffect(() => {
    const dialog = panel.current;
    if (!dialog) return;
    dialog.showModal();
    const viewport = window.visualViewport;
    function place() {
      if (!dialog) return;
      const edge = 12;
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      const left = viewport?.offsetLeft ?? 0;
      const top = viewport?.offsetTop ?? 0;
      dialog.style.maxHeight = `${height - edge * 2}px`;
      const box = dialog.getBoundingClientRect();
      const lastX = left + width - edge - box.width;
      const lastY = top + height - edge - box.height;
      const preferredX = anchor?.left ?? left + (width - box.width) / 2;
      const below = (anchor?.bottom ?? top + (height - box.height) / 2) + 10;
      const above = (anchor?.top ?? below) - box.height - 10;
      dialog.style.left = `${Math.max(left + edge, Math.min(preferredX, lastX))}px`;
      dialog.style.top = `${Math.max(top + edge, Math.min(below <= lastY ? below : above >= top + edge ? above : below, lastY))}px`;
    }
    place();
    window.addEventListener("resize", place);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      window.removeEventListener("resize", place);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
    };
  }, [anchor]);

  return <dialog ref={panel} aria-labelledby={titleId} className={`dlg ${styles.annotation}`}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className={styles.annotationInner}>
      <div className={styles.heading}>
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="iconbtn" aria-label="Закрыть" onClick={onClose}><Icon name="close" /></button>
      </div>
      {children}
    </div>
  </dialog>;
}
