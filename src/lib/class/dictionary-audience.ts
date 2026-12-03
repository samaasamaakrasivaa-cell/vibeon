// Словарь в групповом уроке: одно слово можно записать каждому ученику занятия.
// Подтверждение нового перевода относится только к тому ученику, чья карточка его попросила.

export type DictionaryTarget = { studentId: string; lessonId: string };
export type DictionaryConfirmation = { studentId: string; id: string; translation: string | null };
export type DictionaryCard = { id: string; word: string; translation: string | null; example: string | null; level: number };
export type DictionarySaveResult =
  | { status: "added" | "updated"; saved: DictionaryCard; savedTranslation: string | null }
  | { status: "existing"; saved: DictionaryCard }
  | { status: "confirm"; existing: { id: string; word: string; translation: string | null }; value: string }
  | { status: "changed" | "empty" };

export type DictionaryPending = {
  studentId: string;
  existing: { id: string; word: string; translation: string | null };
  value: string;
};

export type DictionaryFanout =
  | { ok: true; status: "added" | "updated" | "existing"; translation: string | null; savedTranslation?: string | null; everyone: true }
  | { ok: true; status: "confirm"; everyone: true; value: string; savedCount: number; savedChange?: "added" | "updated"; savedTranslation?: string | null; pending: DictionaryPending[] }
  | { ok: false };

export async function saveDictionaryForStudents(
  targets: DictionaryTarget[],
  input: { word: string; translation: string; example: string; confirmations: DictionaryConfirmation[] },
  save: (studentId: string, input: {
    word: string; translation: string; example: string; sourceLessonId?: string;
    confirmation?: { id: string; translation: string | null };
  }) => Promise<DictionarySaveResult>,
  onSaved: (studentId: string, saved: DictionaryCard) => void | Promise<void>,
): Promise<DictionaryFanout> {
  const word = input.word.trim();
  const translation = input.translation.trim();
  if (!targets.length || !word || !translation) return { ok: false };
  let added = false;
  let updated = false;
  let savedCount = 0;
  let savedTranslation: string | null | undefined;
  const pending: DictionaryPending[] = [];
  for (const target of targets) {
    const confirmation = input.confirmations.find((item) => item.studentId === target.studentId);
    const result = await save(target.studentId, {
      word, translation, example: input.example, sourceLessonId: target.lessonId,
      ...(confirmation ? { confirmation: { id: confirmation.id, translation: confirmation.translation } } : {}),
    });
    if (result.status === "confirm") {
      pending.push({ studentId: target.studentId, existing: result.existing, value: result.value });
      continue;
    }
    if (result.status !== "added" && result.status !== "updated" && result.status !== "existing") continue;
    savedCount += 1;
    if (result.status === "added") added = true;
    else if (result.status === "updated") updated = true;
    if ("savedTranslation" in result) savedTranslation = result.savedTranslation;
    await onSaved(target.studentId, result.saved);
  }
  if (pending.length) {
    const savedChange = added ? "added" : updated ? "updated" : undefined;
    return { ok: true, status: "confirm", everyone: true, value: translation, savedCount, savedChange, savedTranslation, pending };
  }
  if (!savedCount) return { ok: false };
  return { ok: true, status: added ? "added" : updated ? "updated" : "existing", translation, savedTranslation, everyone: true };
}
