/** A removed Builder card retains its primary key and original prompt.  Its
 * section is outside the three editable parts; existing assignments may still
 * resolve that same task ID. No new schema or answer migration is needed. */
export const activeMaterialSections = ["lesson", "homework", "words"] as const;
export const archivedMaterialSections = activeMaterialSections.map(section => `archived:${section}`);
export function isArchivedMaterial(section: string) {
  return archivedMaterialSections.includes(section);
}

export function originalMaterialSection(section: string) {
  return isArchivedMaterial(section) ? section.slice("archived:".length) : section;
}
