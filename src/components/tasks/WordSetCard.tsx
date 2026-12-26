"use client";

import { createContext, useContext, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { wordTranslations } from "@/lib/student/word-translations";
import type { WordConfirmation } from "@/lib/student/save-personal-word";
import { readWordExample, wordExampleKey, type LessonEntry, type WordExample } from "@/lib/tasks/word-example";
import type { SavedWord } from "../class/ClassDictionary";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { ExampleCheck } from "../student/ExampleCheck";
import { FittingTextarea } from "./AnswerText";
import { useSlot, useTaskRole } from "./store";

type PersonalEntry = { definition?: string | null; example?: string | null; word: string; translation: string | null; hasOwnExample?: boolean };

type WordSetActions = {
  lessonId: string;
  alreadySaved?: Record<string,{hasOwnExample:boolean}>;
  recipient?: string;
  words: PersonalEntry[];
  save: (entry: LessonEntry, taskId: string, index: number, confirmation?: WordConfirmation) => Promise<SavedWord>;
};

export const WordSetEditorContext = createContext<((index: number) => React.ReactNode) | null>(null);
export const WordSetContext = createContext<WordSetActions | null>(null);
import { savedEntry } from "@/lib/tasks/saved-entry";
export { savedEntry };

export function WordSetCard({ entry, taskId, index, speak, children }: {
  entry: LessonEntry; taskId: string; index: number; speak: (word: string) => void; children?: React.ReactNode;
}) {
  const { t } = useT();
  const editor = useContext(WordSetEditorContext);
  const actions = useContext(WordSetContext);
  const teacher = useTaskRole() === "teacher";
  const [answer, setAnswer] = useSlot<WordExample | null>(taskId, wordExampleKey(index), null);
  const [confirmation, setConfirmation] = useState<Extract<SavedWord, { status: "confirm" }> | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { word, tr, ex } = entry;
  const example = readWordExample(answer, entry) ?? "";
  const inDictionary = actions && (savedEntry(actions.words, entry) || actions.alreadySaved?.[taskId + ":" + index]);
  const phrase = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = word && ex ? new RegExp(`\\b${phrase}`, "i").exec(ex) : null;
  const addLabel = t("cls.wordToDict", { w: word }) + (actions?.recipient ? ` · ${actions.recipient}` : "");

  async function add(expected?: WordConfirmation) {
    if (!actions || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const result = await actions.save(entry, taskId, index, expected);
      setConfirmation(result.ok && result.status === "confirm" ? result : null);
      if (!result.ok) setFailed(true);
    } catch {
      setConfirmation(null);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="tk-wcard">
      <div className="tk-whead">
        <b className="tk-wterm">{word}</b>
        <div className="flex shrink-0 gap-1">
          <button type="button" className="iconbtn tk-wsound" onClick={() => speak(word)}
            aria-label={`${t("tk.listen")}: ${word}`}><Icon name="sound" /></button>
          {actions && (inDictionary
            ? <span className="iconbtn wsaved" role="img" aria-label={t("cls.wordInDict")} title={t("cls.wordInDict")}><Icon name="check" /></span>
            : <button type="button" className="iconbtn wplus" disabled={busy} onClick={() => void add()}
                aria-label={addLabel} title={addLabel}><Icon name="plus" /></button>)}
        </div>
      </div>
      {entry.definition && <p className="tk-wdefinition" lang="en" style={{overflowWrap:"anywhere"}}>{entry.definition}</p>}
      {tr && <p className="tk-wtranslation">{tr}</p>}
      {editor && tr ? editor(index) : entry.definition!==undefined ? ex.split("\n").filter(Boolean).map((line,i)=><p key={i} className="tk-wexample" lang="en">{line}</p>) : ex && <p className="tk-wexample">{match
        ? <>{ex.slice(0, match.index)}<b>{match[0]}</b>{ex.slice(match.index + match[0].length)}</> : ex}</p>}
      {editor ? null : actions ? (
        <FittingTextarea className="input tk-winput" lang="en" maxLength={400} value={example} readOnly={teacher}
          placeholder={t(teacher ? "tk.studentExample" : "tk.ownExample")}
          aria-label={`${t(teacher ? "tk.studentExample" : "tk.ownExample")}: ${word}`}
          onChange={event => setAnswer({ word, tr, text: event.target.value })} />
      ) : <FittingTextarea className="input tk-winput" placeholder={t("tk.ownExample")} aria-label={`${t("tk.ownExample")}: ${word}`} />}
      {actions && !editor && !teacher && (
        <ExampleCheck source={{ lessonId: actions.lessonId, taskId, index }} word={word} text={example}
          apply={text => setAnswer({ word, tr, text })} />
      )}
      {inDictionary && !inDictionary.hasOwnExample && example.trim() && (
        <button type="button" className="btn secondary sm" disabled={busy} onClick={() => void add()}>
          {t("tk.transferExample")}
        </button>
      )}
      {children}
      {failed && <p role="alert" className="text-bad">{t("cls.dictSaveFailed")}</p>}
      {confirmation && <Dialog open title={t("wd.updateTranslation")} onClose={() => { if (!busy) setConfirmation(null); }}>
        {actions?.recipient && <b>{actions.recipient}</b>}
        <p>{t("wd.addTranslation", { word, value: confirmation.value })}</p>
        {confirmation.existing.translation && <p>{t("wd.currentTranslation", { value: wordTranslations(confirmation.existing.translation).join("; ") })}</p>}
        <div className="actions">
          <button type="button" className="btn secondary" disabled={busy} onClick={() => setConfirmation(null)}>{t("common.cancel")}</button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void add(confirmation.existing)}>{t("wd.updateTranslation")}</button>
        </div>
      </Dialog>}
    </li>
  );
}
