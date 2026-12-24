/** Server-issued identity of a changed exercise. Untouched cards created
 * before this safeguard have no identity and keep their old save contract. */
export function builderRevision(options: unknown): string | undefined {
  const value = options && typeof options === "object" ? (options as { builderRevision?: unknown }).builderRevision : undefined;
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : undefined;
}

export function acceptsBuilderRevision(options: unknown, revision: unknown): boolean {
  const current = builderRevision(options);
  return current === undefined || current === revision;
}
