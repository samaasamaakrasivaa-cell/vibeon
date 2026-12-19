// A revision aid for older exercises without an authored explanation.
// Match the full topic and the form in the answer key, never the learner's guess.
const participle = /\bhave\s+(?:[a-z]{2,}ed|been|had|done|made|gone|come|left|seen|found|lost|written|read|taken|given|sent|won|sold|built|met|broken|begun|become|bought|brought|grown|known|told|spoken|spent|fallen|risen|run|got|gotten|caught|chosen|forgotten|flown|heard|held|kept|paid|put|said|shown|stolen|taught|thought|understood)\s*[.!?]?$/i;

export function checkpointTopicHint(topic: string | null, expected: string | undefined, lang: string) {
  if (!expected || !topic) return;
  const name = topic.trim().toLowerCase().replace(/\s*·\s*/g, " · ");
  const ru = lang === "ru";
  if (/^(subject raising|subject phrases) · perfect infinitive$|^reporting passive · earlier action$/.test(name) &&
      participle.test(expected)) {
    if (name === "reporting passive · earlier action") return ru
      ? "После is reported или is said форма to have + третья форма глагола показывает, что событие произошло до сообщения о нём. Например, She is reported to have left — сообщают, что она уже уехала."
      : "After is reported or is said, use to have + past participle for an event that happened before the report. For example, She is reported to have left.";
    if (name === "subject phrases · perfect infinitive") return ru
      ? "Если сейчас оценивают вероятность уже произошедшего события, после is likely нужна форма to have + третья форма глагола. Сравните He is likely to leave (вероятно, уедет) и He is likely to have left (вероятно, уже уехал)."
      : "Use to have + past participle to assess the likelihood of an earlier event. Compare He is likely to leave (later) with He is likely to have left (already).";
    return ru
      ? "Если действие произошло раньше, чем о нём говорят или делают вывод, используйте перфектный инфинитив (to have + третья форма глагола). Например, She seems to have left — похоже, она уже ушла."
      : "Use the perfect infinitive (to have + past participle) for an earlier action. In “She seems to have left”, she left before we drew that conclusion.";
  }
  if (name === "infinitive phrases · acknowledging the other side") {
    return ru
      ? "Чтобы признать довод другой стороны, начните с вводной фразы, затем добавьте свою оговорку. Например, To be fair, the idea is good, but it costs too much."
      : "Acknowledge the other side with an introductory phrase before adding your reservation. For example, To be fair, the idea is good, but it costs too much.";
  }
}
