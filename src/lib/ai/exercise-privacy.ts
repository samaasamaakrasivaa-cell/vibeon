import "server-only";
import { EXERCISE_TEXT_LIMIT } from "../tasks/exercise-attachment";

type StudentIdentity = { name: string; lastName: string | null; email: string | null; telegram: string | null };
const contact = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+|(?:\+\d{1,3}|\b8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}|(?:^|\s)@[a-z\d_]{4,}|(?:^|[^\p{L}\p{N}])\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}(?!\d)/imu;
const recordLabel = /(?:^|\s)(?:(?:student|pupil|learner)(?:\s+(?:name|id|record|results?))?|full\s+name|фио|(?:имя|фамилия)\s+ученика|ученик|успеваемость|табель)(?:\s*[:=|–—-]|\s*$)/imu;
const gradeLabel = /(?:^|[\s|;])(?:grade|score|mark|оценка|балл(?:ы)?)\s*[:=]\s*(?:\d|[A-F][+-]?(?:\s|$))/imu;
const gradeRow = /^\s*(?:\d+[.)]\s*)?(?:[\p{L}][\p{L}\p{N}’'‐-]*\s+){0,3}[\p{L}][\p{L}\p{N}’'‐-]+(?:\s*\([ABC][12]\))?\s*(?:[|,;:–—-]\s*(?:[^|;\n]{1,60}[|;]\s*)*|\t+| {2,})(?:(?:grade|score|mark|оценка|балл(?:ы)?)\s*[:=]?\s*)?(?:\d{1,3}(?:[.,]\d+)?(?:\s*[%/](?:\s*\d{1,3})?)?|[A-F][+-]?)\s*(?:балл\p{L}*)?(?:\s*\([^\n)]{1,100}\))?\s*$/imu;
const gradeFraction = /(?:^|[\s|:–—-])(?:\d{1,3}\s*\/\s*100|\d{1,3}\s*%)\s*(?:$|\()/m;
const recordText = /(?:^|\s)(?:gradebook|class roster|student roster|report card|журнал успеваемости|список учеников)(?:\s*[:=|–—-]|\s*$)/imu;

export function safeExerciseSource(raw: unknown, identities: StudentIdentity[]) {
  if (typeof raw !== "string" || raw.length > EXERCISE_TEXT_LIMIT) return null;
  const text = raw.normalize("NFKC").replace(/[\p{Cf}\u0000-\u0008\u000B\u000C\u000E-\u001F]/gu, "").trim();
  // Published worksheet headings use an exercise number in the same position as a grade.
  const textWithoutWorksheetHeading = text.replace(/^[ \t]*(?:(?:pre[- ]intermediate|upper[- ]intermediate|intermediate|elementary|beginner|advanced)[ \t]+)?(?:test|quiz|worksheet)[ \t]*[-–—][ \t]*\d{1,3}[ \t]*$/gimu, "");
  if (!text || text.length > EXERCISE_TEXT_LIMIT || contact.test(text) || recordLabel.test(text) || recordText.test(text) || gradeLabel.test(text) || gradeRow.test(textWithoutWorksheetHeading) || text.split(/\n/).some((line) => !/^\s*(?:[a-h][.)]|\d+[.)])\s/i.test(line) && gradeFraction.test(line))) return null;
  const flattened = text.toLowerCase().replace(/\s+/g, " ");
  for (const { name, lastName, email, telegram } of identities) {
    const first = name.trim().toLowerCase(), last = lastName?.trim().toLowerCase();
    if (last && (flattened.includes(`${first} ${last}`) || flattened.includes(`${last} ${first}`))) return null;
    if ([email, telegram].some((value) => value && value.length > 4 && flattened.includes(value.toLowerCase()))) return null;
  }
  return text;
}
