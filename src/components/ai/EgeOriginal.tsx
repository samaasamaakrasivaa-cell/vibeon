"use client";
import { useRef, useState } from "react";
import styles from "./EgeOriginal.module.css";

export function EgeOriginal({ text, images }: { text: string; images: string[] }) {
  const modal = useRef<HTMLDialogElement>(null);
  const [active, setActive] = useState(0);
  const [zoom, setZoom] = useState(false);
  const safe = images.filter((url) => /^\/api\/files\/[\w./-]+$/u.test(url) || url.startsWith("data:image/jpeg;base64,"));
  if (!text && !safe.length) return null;
  return (
    <details className={styles.original} open>
      <summary>Оригинал упражнения</summary>
      {text && (
        <pre tabIndex={0} aria-label="Текст упражнения">
          {text}
        </pre>
      )}
      {safe.map((image, index) => (
        <button
          type="button"
          className={styles.image}
          key={index}
          onClick={() => {
            setActive(index);
            setZoom(false);
            modal.current?.showModal();
          }}
        >
          <img src={image} alt={`Изображение упражнения ${index + 1}`} />
          <span>Увеличить{safe.length > 1 ? ` · ${index + 1} / ${safe.length}` : ""}</span>
        </button>
      ))}
      <dialog className={styles.modal} ref={modal} aria-label="Просмотр оригинала">
        <header>
          <button type="button" className="btn secondary sm" onClick={() => setZoom(!zoom)}>
            {zoom ? "По ширине" : "Увеличить"}
          </button>
          <button type="button" className="btn secondary sm" onClick={() => modal.current?.close()}>
            Закрыть
          </button>
        </header>
        <div>
          <img src={safe[active]} alt="Оригинал задания" style={{ width: zoom ? "200%" : "100%" }} />
        </div>
      </dialog>
    </details>
  );
}
