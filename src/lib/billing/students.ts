import type { Prisma, StudentStatus } from "@prisma/client";

/** An issued invitation starts the teacher's records. Its expiry only affects sign-in. */
export function financeStudentScope(teacherId: string): Prisma.StudentWhereInput {
  return {
    teacherId,
    OR: [
      { status: "ACTIVE" },
      { status: "INVITED", invites: { some: { teacherId } } },
    ],
  };
}

export function isFinanceStudent(status: StudentStatus, hasInvitation: boolean) {
  return status === "ACTIVE" || (status === "INVITED" && hasInvitation);
}
