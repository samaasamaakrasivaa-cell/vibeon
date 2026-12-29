import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";

// Separate from source confirmations and model result keys. No user or work IDs.
const key = "platform:linked-source:v1";
const format = z.object({ enabled: z.boolean(), version: z.string().uuid() }).strict();
type Client = Pick<Prisma.TransactionClient, "aiCache">;
export type LinkedPolicy = { enabled: boolean; perSlide: boolean; version: string };

export async function linkedPolicy(client: Client): Promise<LinkedPolicy> {
  const legacy = process.env.EGE_LINKED_SOURCE;
  if (legacy === "1") return { enabled: true, perSlide: true, version: "legacy" };
  if (legacy && legacy !== "0") return { enabled: false, perSlide: false, version: "invalid" };
  const row = await client.aiCache.findUnique({ where: { key }, select: { value: true } });
  if (!row) return { enabled: false, perSlide: false, version: "initial" };
  const state = format.safeParse(row.value);
  // Once activated, a rollback must never reinterpret slide B as slide A.
  return state.success ? { ...state.data, perSlide: true }
    : { enabled: false, perSlide: true, version: "invalid" };
}

// Internal helper. The only public action checks owner access on every POST.
export async function changeLinkedPolicy(client: Client, version: string, enabled: boolean) {
  const current = await linkedPolicy(client);
  if (current.version !== version || current.enabled === enabled ||
      version === "legacy" || version === "invalid") return false;
  const value = { enabled, version: randomUUID() };
  const result = version === "initial"
    ? await client.aiCache.createMany({ data: [{ key, value }], skipDuplicates: true })
    : await client.aiCache.updateMany({
        where: { key, value: { equals: { version, enabled: current.enabled } } },
        data: { value },
      });
  return result.count === 1;
}
