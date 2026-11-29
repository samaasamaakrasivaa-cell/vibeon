type Alternative = { text?: string };
type SpeechEvent = {
  final?: { alternatives?: Alternative[] };
};

export function speechKitTranscript(body: string): string {
  const input = body.trim();
  if (!input) return "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    // The REST response streams one JSON message per line.
    parsed = input.split(/\r?\n(?=\{)/).map((line) => JSON.parse(line));
  }
  const events = Array.isArray(parsed) ? parsed : [parsed];
  return events.map((event: { result?: SpeechEvent }) => {
    const result = event.result;
    const text = result?.final?.alternatives?.[0]?.text;
    if (typeof text !== "string" || !text.trim()) return "";
    const phrase = text.trim().replace(/\p{L}/u, (letter) => letter.toUpperCase());
    return /[.!?…]["'”’)]?$/.test(phrase) ? phrase : `${phrase}.`;
  }).filter(Boolean).join("\n");
}
