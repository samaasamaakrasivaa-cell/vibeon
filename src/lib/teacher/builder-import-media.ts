import "server-only";
import type { Prisma } from "@prisma/client";
import type { TaskOptions, TaskType } from "../tasks/catalog";
import { importMediaRefs, localImportKey, validImportMediaUrl } from "../tasks/builder-import-validation";

/** File URLs are bearer references on shared lessons, so an imported local file must belong to this teacher. */
export async function validateImportedMediaOwnership(tx: Pick<Prisma.TransactionClient,"upload">, teacherId: string, options: TaskOptions, type?: TaskType) {
  const refs = importMediaRefs(options, type);
  if (refs.some(ref => !validImportMediaUrl(ref.value))) return false;
  const local = refs.flatMap(ref => { const key = localImportKey(ref.value); return key ? [{ key, prefix: ref.prefix }] : []; });
  if (!local.length) return true;
  const uploads = await tx.upload.findMany({ where: { ownerId: teacherId, path: { in: [...new Set(local.map(ref => ref.key))] } }, select: { path: true, mime: true } });
  return local.every(ref => uploads.some(upload => upload.path === ref.key && (!ref.prefix || upload.mime.startsWith(ref.prefix))));
}
