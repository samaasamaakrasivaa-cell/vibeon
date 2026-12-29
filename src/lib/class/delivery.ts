import type { ClassLocation } from "./navigation";

export type Receipt = { at: number; total: number; delivered: number; waiting: number; applied: number };
export type Invitation = ClassLocation & {
  id: string;
  lesson: string;
  at: number;
  templateId: string | null;
  pinnedAt: number;
  taskId?: string;
  elsewhere: boolean;
  sameRoom: boolean;
  remaining: number;
};
