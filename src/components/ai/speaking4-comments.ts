import type { Speaking4Draft } from "@/lib/speaking4-review";

// The persisted K1 comment is one string. Only split the known generated layout.
// Custom and older comments remain editable verbatim in a single field.
export function aspectSections(comment: string) {
  const sections = comment.split(/\n\n(?=Аспект [1-4]\. )/u);
  if (sections.length !== 4) return null;
  const parts = sections.map((section) => section.split("\n"));
  if (!parts.every(([title, ...lines], index) => lines.length && title.startsWith(`Аспект ${index + 1}. `) && / · (?:[+±−]|unknown)$/u.test(title))) return null;
  const bodies = parts.map(([, ...lines]) => lines.join("\n"));
  const tail = bodies[3].split("\n\n");
  if (tail.length !== 2) return null;
  return { titles: parts.map(([title]) => title), bodies: [...bodies.slice(0, 3), ...tail] };
}

export function joinAspectSections(titles: string[], notes: string[], marks: Speaking4Draft["input"]["aspects"]) {
  return titles.map((title, i) =>
      title.replace(/ · (?:[+±−]|unknown)$/u, " · " + marks[i]) + "\n" + notes[i]
    ).join("\n\n") + "\n\n" + notes[4];
}
