import type { CheckResult, Edit } from "./check-core";
import { locateSpeechQuote } from "./speech-review";

// Legacy gray suggestions lived outside the editable list. Normalize at the
// teacher boundary so deletion, revision checks and reopening use one list.
export function editableSpeech(result: CheckResult): CheckResult {
  const speech = result.speech;
  if (speech?.mode !== "grammar" || (speech.workflow && !speech.uncertain.length)) return result;
  const edits = [...result.edits];
  for (const remark of speech.uncertain) {
    if (edits.some(e => e.start < remark.end && e.end > remark.start)) continue;
    edits.push({ ...remark, id: 0, category: "transcription", severity: "low", type: "error", by: "ai" });
  }
  return { ...result, speech: { ...speech, workflow: true, uncertain: [] },
    edits: edits.sort((a,b) => a.start-b.start).map((edit,i) => ({...edit,id:i+1})) };
}

export function moveRemarks(from: string, to: string, items: Edit[]) {
  const placed: Edit[] = [], unplaced: Edit[] = [];
  for (const edit of items) {
    const { original, start, end } = edit;
    let at = from === to ? start : locateSpeechQuote(to, original);
    if (at < 0 && from !== to) {
      // Repeated fragment: require a unique match including its surroundings.
      const left = Math.max(0, start - 24);
      const context = from.slice(left,end + 24);
      const index = to.indexOf(context);
      if (index >= 0 && index === to.lastIndexOf(context)) at = index + start - left;
    }
    const until = at + original.length;
    if (at < 0 || !original || to.slice(at, until) !== original ||
        placed.some(e => at < e.end && until > e.start)) unplaced.push(edit);
    else placed.push({ ...edit, start:at, end:until });
  }
  return { placed, unplaced };
}
