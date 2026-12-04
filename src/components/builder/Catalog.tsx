"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { GROUPS, TYPES, type TaskType } from "@/lib/tasks/catalog";
import { thumbSvg } from "@/lib/tasks/thumbs";
import { getBuilderPrefs, setFavourites } from "@/lib/teacher/courses";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";

// избранное общее для всех мест, где открывают каталог (конструктор, урок, «Сменить тип»): помним последнее состояние
let FAV: string[] | null = null;

/** Каталог типов заданий с картинками-превью: добавление задания и «Сменить тип задания» (mark — подходит без потери содержания, current — текущий тип). */
export function Catalog({ fav: initialFav, onPick, onClose, onImport, onImportJson, title, mark, current, hint }: {
  fav: string[]; onPick: (t: TaskType) => void; onClose: () => void; onImport?: () => void; onImportJson?: () => void;
  title?: string; mark?: (t: TaskType) => boolean; current?: TaskType; hint?: string;
}) {
  const { t, lang } = useT();
  const sectionId = useId();
  const search = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  const [fav, setFav] = useState<string[]>(FAV ?? initialFav);
  const touched = useRef(false); // успели нажать сердечко до ответа сервера — не перетираем
  useEffect(() => { let on = true; getBuilderPrefs().then((p) => { if (on && p && !touched.current) { FAV = p.fav; setFav(p.fav); } }).catch(() => {}); return () => { on = false; }; }, []);
  const name = (k: TaskType) => (lang === "en" ? TYPES[k].en : TYPES[k].ru);
  const all = (Object.keys(TYPES) as TaskType[]).filter((k) => TYPES[k].g !== "tech" || k === "divider");
  const match = useMemo(() => all.filter((k) => !q || name(k).toLowerCase().includes(q.toLowerCase()) || TYPES[k].en.toLowerCase().includes(q.toLowerCase())), [q, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (k: string) => { const n = fav.includes(k) ? fav.filter((x) => x !== k) : [...fav, k]; touched.current = true; FAV = n; setFav(n); void setFavourites(n); };
  const card = (k: TaskType, inFavourites: boolean) => {
    const label = name(k);
    const isFavourite = fav.includes(k);
    const fits = mark?.(k);
    return (
      <div key={k} className="taskcatalog-item">
        <button type="button" className={`catcard ${k === current ? "cur" : ""} ${fits ? "fit" : ""}`}
          onClick={() => onPick(k)} aria-current={k === current || undefined}>
          {fits && <span className="catfit" title={t("bld.retypeFit")}>✓</span>}
          <span className="thumbw" aria-hidden="true" dangerouslySetInnerHTML={{ __html: thumbSvg(k === "vocab" ? "info" : k) }} />
          <b>{label}</b>
        </button>
        <button type="button" className="heart" aria-label={`${t("bld.fav")}: ${label}`} aria-pressed={isFavourite}
          title={t("bld.fav")} onClick={(event) => {
            if (inFavourites && isFavourite && event.detail === 0) search.current?.focus();
            toggle(k);
          }}>{isFavourite ? "♥" : "♡"}</button>
      </div>
    );
  };
  const group = (id: string, label: string, items: TaskType[]) => items.length ? (
    <section key={id} className="catgroup" aria-labelledby={`${sectionId}-${id}`}>
      <h3 id={`${sectionId}-${id}`} className="cardtitle">{label}</h3>
      <div className="catgrid">{items.map((k) => card(k, id === "favourites"))}</div>
    </section>
  ) : null;
  const favourites = !q ? fav.filter((k): k is TaskType => Object.hasOwn(TYPES, k)) : [];
  return (
    <Dialog open onClose={onClose} title={title ?? t("bld.createTask")} wide>
      <div className="taskcatalog">
        <div className="catcontrols">
          {hint && <p className="small muted m-0">{hint}</p>}
          {(onImportJson || onImport) && <div className="catimports">
            {onImportJson && <button type="button" className="aiattach jsonattach" onClick={onImportJson}>
              <Icon name="clip" /><span><b>{t("bld.importExerciseJson")}</b><small>{t("bld.importExerciseJsonSub")}</small></span>
            </button>}
            {onImport && <button type="button" className="aiattach" onClick={onImport}>
              <Icon name="spark" /><span><b>{t(onImportJson ? "bld.attachSource" : "bld.attach")}</b><small>{t("bld.attachSub")}</small></span>
            </button>}
          </div>}
          <label className="searchbox catsearch">
            <Icon name="search" size="sm" />
            <input ref={search} className="input w-full" aria-label={t("bld.searchTasks")} placeholder={t("bld.searchTasks")}
              value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          </label>
        </div>
        <div className="catscroll">
          {group("favourites", t("bld.favourites"), favourites)}
          {GROUPS.map(([id, en, ru]) => group(id, lang === "en" ? en : ru, match.filter((k) => TYPES[k].g === id)))}
          {group("other", t("bld.other"), match.includes("divider") ? ["divider"] : [])}
          {!match.length && <p className="catempty" role="status">{t("bld.noTaskResults")}</p>}
        </div>
      </div>
    </Dialog>
  );
}
