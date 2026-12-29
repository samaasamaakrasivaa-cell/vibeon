"use client";

import { useEffect, useId, useRef, useState, type ClipboardEvent } from "react";
import { Icon } from "@/components/Icon";
import {
  fileSourceId, lessonSourceId, manualSourceId, parseSourceId, previewSourceFile, readSourcePages,
  type SourceCard, type SourcePage, type SourceUpload,
} from "@/lib/ege-source";
import styles from "./EgeSourcePicker.module.css";

type Props = {
  linked?: string;
  cards: SourceCard[];
  value: string;
  busy: boolean;
  speaking: boolean;
  endpoint: string;
  en: boolean;
  onPick: (sourceId: string, upload?: SourceUpload) => Promise<boolean>;
};

type Mode = "lesson" | "file";
type Item = { key: string; title: string; context: string; image?: string; text?: string; recommended?: boolean };
type Page = { key: string; source: SourcePage };
const maxSelected = 6;
const maxFiles = 6;
const maxFileSize = 10 * 1024 * 1024;
const fileTypes = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
const accepts = ".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf";
const lessonKey = ({ taskId, slide }: { taskId: string; slide: number }) => JSON.stringify([taskId, slide]);

export function EgeSourcePicker({ linked, cards, value, busy, speaking, endpoint, en, onPick }: Props) {
  const opened = useRef("");
  useEffect(() => {
    if (!linked || busy || value || opened.current === linked) return;
    opened.current = linked;
    void onPick(linked);
  }, [linked, busy, value, onPick]);
  const t = (ru: string, enText: string) => en ? enText : ru;
  const [mode, setMode] = useState<Mode>();
  const [selected, setSelected] = useState<string[]>([]);
  const [suggestedSelection, setSuggestedSelection] = useState(false);
  const [focused, setFocused] = useState<string>();
  const [zoom, setZoom] = useState(false);
  const [pages, setPages] = useState<Page[]>([]);
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const [progress, setProgress] = useState<"preview" | "apply">();
  const running = useRef(false);
  const nextKey = useRef(0);
  const lastRead = useRef<{ endpoint: string; keys: string; upload: SourceUpload } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const preview = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const dialogId = useId();
  const titleId = useId();
  const previewId = useId();
  const parsed = parseSourceId(value);
  const currentMode = parsed?.mode ?? (value ? "lesson" : undefined);
  const locked = busy || !!progress;
  const pickedTitle = t("Не удалось выбрать источник. Повторите попытку.", "Could not use this source. Please try again.");

  const modalOpen = !!mode;
  useEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    if (modalOpen && !modal.open) {
      modal.showModal();
      title.current?.focus();
    }
    if (!modalOpen && modal.open) modal.close();
  }, [modalOpen]);

  function open(next: Mode) {
    lastRead.current = null;
    setError(undefined);
    setNotice(undefined);
    setPages([]);
    setZoom(false);
    const fromValue = parsed?.mode === "lesson" ? parsed.items.map(lessonKey) :
      !parsed && value ? cards.filter((card) => card.taskId === value).slice(0, 1).map(lessonKey) : [];
    const available = fromValue.filter((key) => cards.some((card) => lessonKey(card) === key));
    const recommended = cards.filter((card) => card.recommended).map(lessonKey);
    const initial = available.length ? available : recommended.length <= maxSelected ? recommended : [];
    setSelected(next === "lesson" ? initial.slice(0, maxSelected) : []);
    setSuggestedSelection(next === "lesson" && !available.length && !!initial.length);
    setFocused(next === "lesson" ? initial[0] ?? (cards[0] && lessonKey(cards[0])) : undefined);
    setMode(next);
  }

  function close() {
    lastRead.current = null;
    setMode(undefined);
    setPages([]);
    setSelected([]);
    setFocused(undefined);
    setZoom(false);
    setError(undefined);
    setNotice(undefined);
  }

  const items: Item[] = mode === "lesson" ? cards.map((card) => ({
    key: lessonKey(card), title: card.title || t("Упражнение", "Exercise"), image: card.image, text: card.text,
    recommended: card.recommended,
    context: [card.section === "homework" ? t("Домашняя работа", "Homework") : card.section === "lesson" ? t("Урок", "Lesson") : card.section,
      card.number > 0 ? `№${card.number}` : "", card.slide >= 0 ? `${t("Слайд", "Slide")} ${card.slide + 1}` : t("Текст", "Text"),
    ].filter(Boolean).join(" · "),
  })) : pages.map(({ key, source }) => ({
    key, title: source.file.name, image: source.image, context: `${t("Страница", "Page")} ${source.page}`,
  }));
  const byKey = new Map(items.map((item) => [item.key, item]));
  const chosen = selected.filter((key) => byKey.has(key));
  const shown = (focused && byKey.get(focused)) || items[0];

  async function addFiles(files: File[]) {
    if (!files.length || running.current || busy) return;
    if (files.length + new Set(pages.map(({ source }) => source.file)).size > maxFiles) {
      setError(t("Можно открыть до 6 файлов за раз. Выберите меньше файлов или очистите список.",
        "Open up to 6 files at a time. Choose fewer files or clear the list."));
      return;
    }
    running.current = true;
    setProgress("preview");
    setError(undefined);
    setNotice(undefined);
    const problems: string[] = [];
    const added: Page[] = [];
    const defaults: string[] = [];
    try {
      for (const file of files) {
        if ((!fileTypes.has(file.type) && !/\.(?:jpe?g|png|webp|pdf)$/i.test(file.name)) || file.size > maxFileSize) {
          problems.push(`${file.name}: ${t("нужен JPG, PNG, WebP или PDF до 10 МиБ", "choose JPG, PNG, WebP or PDF up to 10 MiB")}`);
          continue;
        }
        try {
          const previews = await previewSourceFile(endpoint, file, en);
          if (!previews.length) throw new Error();
          const batch = previews.map((source) => ({ key: `file-${nextKey.current++}`, source }));
          added.push(...batch);
          if (batch.length === 1) defaults.push(batch[0].key);
        } catch (reason) {
          const description = reason instanceof Error && reason.message.trim() ? reason.message :
            t("не удалось открыть файл", "could not open the file");
          problems.push(`${file.name}: ${description}`);
        }
      }
      setPages((current) => [...current, ...added]);
      setSelected((current) => [...current, ...defaults].slice(0, maxSelected));
      if (defaults.length + chosen.length > maxSelected) setNotice(t("В список попали все страницы, но отмечено не больше шести. Проверьте выбор.",
        "All pages are shown. Up to six are selected. Check your selection."));
      if (added.length) { setFocused(added[0].key); setZoom(false); }
      if (problems.length) setError(problems.join("\n"));
    } finally {
      running.current = false;
      setProgress(undefined);
    }
  }

  function paste(event: ClipboardEvent<HTMLElement>) {
    const files = Array.from(event.clipboardData.files);
    if (mode !== "file" || locked || !files.length) return;
    event.preventDefault();
    void addFiles(files);
  }

  function toggle(key: string) {
    setNotice(undefined);
    if (suggestedSelection) {
      setSuggestedSelection(false);
      setSelected(selected.includes(key) ? selected.filter((id) => id !== key) : [key]);
      return;
    }
    if (selected.includes(key)) setSelected(selected.filter((id) => id !== key));
    else if (chosen.length < maxSelected) setSelected([...chosen, key]);
    else setNotice(t("Можно выбрать до 6 материалов. Снимите отметку с одного, чтобы добавить новый.",
      "Select up to 6 items. Deselect one before adding another."));
  }

  function move(index: number, step: number) {
    const order = [...chosen];
    const target = index + step;
    if (target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target], order[index]];
    setSuggestedSelection(false);
    setSelected(order);
  }

  async function apply(target: Mode | "manual") {
    if (running.current || busy || (target !== "manual" && !chosen.length)) return;
    running.current = true;
    setProgress("apply");
    setError(undefined);
    setNotice(undefined);
    try {
      let ok: boolean;
      if (target === "manual") ok = await onPick(manualSourceId);
      else if (target === "lesson") {
        const candidates = new Map(cards.map((card) => [lessonKey(card), card]));
        const selection = chosen.map((key) => candidates.get(key)!);
        ok = await onPick(lessonSourceId(selection.map(({ taskId, slide }) => ({ taskId, slide }))));
      } else {
        const candidates = new Map(pages.map((page) => [page.key, page.source]));
        const keys = chosen.join("|");
        const cached = lastRead.current;
        const upload = cached?.keys === keys && cached.endpoint === endpoint ? cached.upload :
          await readSourcePages(endpoint, chosen.map((key) => candidates.get(key)!), en);
        lastRead.current = { endpoint, keys, upload };
        ok = await onPick(fileSourceId(upload.hash), upload);
      }
      if (ok) close();
      else setError(pickedTitle);
    } catch (reason) {
      setError(reason instanceof Error && reason.message.trim() ? reason.message : pickedTitle);
    } finally {
      running.current = false;
      setProgress(undefined);
    }
  }

  function show(item: Item) {
    setFocused(item.key);
    if (window.matchMedia("(max-width: 620px)").matches) preview.current?.scrollIntoView({ block: "nearest" });
  }

  const lessonLabel = t("Из урока", "From lesson");
  const fileLabel = t("Загрузить файл", "Upload file");
  const manualLabel = t("Ввести вручную", "Enter manually");
  const previewLabel = t("Предпросмотр", "Preview");
  const closeLabel = t("Закрыть", "Close");

  return <div className={styles.picker}>
    <div role="group" aria-label={t("Источник условия задания", "Task prompt source")} className={styles.actions}>
      <button type="button" className={`btn sm ${currentMode === "lesson" ? "tinted" : "secondary"}`} disabled={locked}
        aria-haspopup="dialog" aria-controls={dialogId} aria-pressed={currentMode === "lesson"} onClick={() => open("lesson")}>
        <Icon name="book" />{lessonLabel}
      </button>
      <button type="button" className={`btn sm ${currentMode === "file" ? "tinted" : "secondary"}`} disabled={locked}
        aria-haspopup="dialog" aria-controls={dialogId} aria-pressed={currentMode === "file"} onClick={() => open("file")}>
        <span aria-hidden="true">📎︎</span>{fileLabel}
      </button>
      <button type="button" className={`btn sm ${currentMode === "manual" ? "tinted" : "secondary"}`} disabled={locked}
        aria-pressed={currentMode === "manual"} onClick={() => void apply("manual")}>
        <Icon name="pencil" />{manualLabel}
      </button>
    </div>
    {!mode && error && <p className={styles.error} role="alert">{error}</p>}
    <dialog ref={dialog} id={dialogId} className={styles.dialog} aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); if (zoom) setZoom(false); else if (!locked) close(); }} onPaste={paste}>
      {mode && <>
        <header className={styles.header}>
          <h2 id={titleId} ref={title} tabIndex={-1}>{mode === "lesson" ? t("Выбрать материалы урока", "Choose lesson materials") : fileLabel}</h2>
          <button type="button" className="btn plain sm" disabled={locked} aria-label={closeLabel} onClick={close}><Icon name="close" /></button>
        </header>
        <div className={styles.body}>
          {mode === "file" && <div className={styles.upload}>
            <input ref={input} hidden type="file" multiple accept={accepts} onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = "";
              void addFiles(files);
            }} />
            <button type="button" className="btn secondary sm" disabled={locked} onClick={() => input.current?.click()}>
              {t("Выбрать файлы", "Choose files")}
            </button>
            {!!pages.length && <button type="button" className="btn plain sm" disabled={locked} onClick={() => {
              setPages([]); setFocused(undefined); setSelected([]); setZoom(false); setError(undefined); setNotice(undefined); lastRead.current = null;
            }}>{t("Очистить список", "Clear files")}</button>}
            <p>{t("До 6 файлов JPG, PNG, WebP или PDF. До 10 МиБ на файл, до 10 страниц в PDF. Изображение можно вставить через Ctrl/Cmd+V.",
              "Up to 6 JPG, PNG, WebP or PDF files. Up to 10 MiB per file and 10 pages per PDF. Paste an image with Ctrl/Cmd+V.")}</p>
            <p>{t("Используйте файлы с условием без данных ученика. Они обрабатываются внутри VibeOn.",
              "Use prompt files without student data. VibeOn processes them privately.")}</p>
          </div>}
          {progress === "preview" && <p role="status">{t("Готовим страницы для предпросмотра…", "Preparing pages for preview…")}</p>}
          {mode === "lesson" && !items.length && <p>{t("В уроке нет доступных материалов. Можно загрузить файл или ввести условие вручную.",
            "There are no available lesson materials. Upload a file or enter the prompt manually.")}</p>}
          {!!items.length && <div className={`${styles.browser} ${zoom ? styles.zoom : ""}`}>
            <div className={styles.cards} hidden={zoom} role="group" aria-label={t("Доступные материалы", "Available materials")}>
              {items.map((item) => {
                const order = chosen.indexOf(item.key) + 1;
                return <div className={styles.card} key={item.key} data-picked={order > 0}>
                  <button type="button" className={styles.cardPreview} aria-controls={previewId} aria-current={shown?.key === item.key ? "true" : undefined}
                    aria-label={`${previewLabel}: ${item.title}, ${item.context}`} onClick={() => show(item)}>
                    {item.image && <img className={styles.thumb} src={item.image} alt="" loading="lazy"/>}
                    <span><strong>{item.title}</strong><small>{item.context}</small>
                      {item.text && <small className={styles.excerpt}>{item.text}</small>}
                      {item.recommended && <small className={styles.recommended}>{t("Рекомендуем", "Recommended")}</small>}
                    </span>
                  </button>
                  <label className={styles.select}>
                    <input type="checkbox" checked={order > 0} disabled={locked} onChange={() => toggle(item.key)}
                      aria-label={`${t("Выбрать", "Select")} ${item.title}, ${item.context}`} />
                  </label>
                </div>;
              })}
            </div>
            {shown && <section ref={preview} id={previewId} className={styles.preview} aria-label={previewLabel}>
              <div aria-live="polite"><strong>{shown.title}</strong><p>{shown.context}</p></div>
              {shown.image && <button type="button" className="btn secondary sm" aria-expanded={zoom} onClick={() => setZoom(!zoom)}>
                {zoom ? t("Вернуться к списку", "Back to list") : t("Увеличить изображение", "Enlarge image")}
              </button>}
              {shown.image && <div className={styles.imageViewport} tabIndex={zoom ? 0 : undefined}>
                <img src={shown.image} alt={`${previewLabel}: ${shown.title}`} />
              </div>}
              {shown.text && <div className={styles.previewText}>{shown.text}</div>}
            </section>}
          </div>}
          {!!chosen.length && <section className={styles.order} aria-label={t("Порядок материалов", "Material order")}>
            <strong>{t("Порядок материалов", "Material order")} · {chosen.length}/{maxSelected}</strong>
            <ol>{chosen.map((key, index) => {
              const item = byKey.get(key)!;
              return <li key={key}>
                <span>{item.title} <small>{item.context}</small></span>
                <button type="button" className="btn secondary sm" disabled={locked || index === 0}
                  aria-label={`${t("Поднять", "Move up")}: ${item.title}, ${item.context}`} onClick={() => move(index, -1)}><span aria-hidden="true">↑</span></button>
                <button type="button" className="btn secondary sm" disabled={locked || index === chosen.length - 1}
                  aria-label={`${t("Опустить", "Move down")}: ${item.title}, ${item.context}`} onClick={() => move(index, 1)}><span aria-hidden="true">↓</span></button>
              </li>;
            })}</ol>
          </section>}
          {notice && <p role="status" className={styles.notice}>{notice}</p>}
          {error && <p role="alert" className={styles.error}>{error}</p>}
        </div>
        <footer className={styles.footer}>
          {speaking && <p>{t("Можно выбрать одно изображение с двумя фото или два отдельных изображения в порядке задания.",
            "Select one image containing both photos or two separate images in task order.")}</p>}
          <div className={styles.actions}>
            <button type="button" className="btn secondary sm" disabled={locked} onClick={close}>{t("Отмена", "Cancel")}</button>
            <button type="button" className="btn primary sm" disabled={locked || !chosen.length} onClick={() => void apply(mode)}>
              {progress === "apply" ? t("Читаем материалы…", "Reading materials…") : t("Использовать выбранное", "Use selected")}
            </button>
          </div>
        </footer>
      </>}
    </dialog>
  </div>;
}
