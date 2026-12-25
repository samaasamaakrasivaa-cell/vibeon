/** A homework assignment can outlive the lesson material currently selected.
 * The labels must be based on the actual assigned tasks, not the live template. */
export function homeworkMaterialTitle(
  tasks: readonly { sourceTitle?: string | null }[], fallback: string,
) {
  const titles = [...new Set(tasks.flatMap(task => task.sourceTitle?.trim() ? [task.sourceTitle] : []))];
  return titles.length ? titles.join(" · ") : fallback;
}
