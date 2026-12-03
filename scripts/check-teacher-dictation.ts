import assert from "node:assert/strict";
import { appendDictation, formatTeacherDictation } from "../src/lib/ai/teacher-dictation";
import { preservesSpeech } from "../src/lib/ai/stt-punctuation";
import { hasDictationSignal, DICTATION_CHUNK_SAMPLES, DICTATION_MIN_SAMPLES, DICTATION_MAX_SAMPLES } from "../src/lib/ai/teacher-dictation-audio";

const examples: [string[], string][] = [
  [["пока не различает презент симпл и презент пёрфект"], "Пока не различает Present Simple и Present Perfect."],
  [["в презент симпл забывает ду и даз"], "В Present Simple забывает do и does."],
  [["на следующем уроке повторим фрейзал вёрбс"], "На следующем уроке повторим phrasal verbs."],
  [["вопросы в Present Simple уже получаются."], "Вопросы в Present Simple уже получаются."],
  [["ни разу не забыл глагол би"], "Ни разу не забыл глагол be."],
  [["тест, сертификат и эссе готовы"], "Тест, сертификат и эссе готовы."],
  [["она дарит презент и делает всё просто"], "Она дарит презент и делает всё просто."],
  [["ду, би и неизвестный термин обсудим позже"], "Ду, би и неизвестный термин обсудим позже."],
  [["раньше не различал презент", "перфект, а сейчас делает 7 из 10"], "Раньше не различал Present Perfect, а сейчас делает 7 из 10."],
];
for (const [parts, expected] of examples) assert.equal(formatTeacherDictation(parts), expected);
assert.equal(formatTeacherDictation(["да", null, "ещё раз"]), "Да.\nЕщё раз.");
assert.equal(formatTeacherDictation(["тема презент", null, "перфект"]), "Тема презент.\nПерфект.");
assert.equal(formatTeacherDictation([null]), "");
assert.equal(formatTeacherDictation(["мВт 5"]), "мВт 5.");

const safe = [
  ["утверждения получаются а вопросы пока нет", "Утверждения получаются, а вопросы пока нет."],
  ["не ставит do или does и говорит I don't know", "Не ставит do или does и говорит I don't know."],
  ["в 10:30 проверили 1 000 записей а потом дали 3,5 балла", "В 10:30 проверили 1 000 записей, а потом дали 3,5 балла."],
  ["я не знаю почему он так ответил", "Я не знаю, почему он так ответил."],
  ["в этом случае не помогло", "В этом случае не помогло."],
];
for (const [source, candidate] of safe) assert.equal(preservesSpeech(source, candidate), true, candidate);

const unsafe = [
  ["пока не различает эти времена", "Пока различает эти времена."],
  ["пока не различает эти времена", "Пока хорошо различает эти времена."],
  ["сделал 7 из 10", "Сделал 10 из 10."],
  ["повторить 3 500", "Повторить 3, 500."],
  ["переделать к 10:30", "Переделать к 10.30."],
  ["температура −2", "Температура 2."],
  ["запомнил don’t", "Запомнил don't."],
  ["забыл a cat и the dog", "Забыл cat и the dog."],
  ["не не получилось", "Не получилось."],
  ["ответил «нет», дальше пошёл", "Ответил нет, дальше пошёл."],
  ["в презент перфект путается", "В презент, перфект путается."],
  ["слово без дефиса", "Слово без-дефиса."],
  ["всё понял", "Все понял."],
  ["мощность 5 mW", "Мощность 5 MW."],
  ["мощность 5 мВт", "Мощность 5 МВт."],
  ["мВт: 5", "МВт: 5."],
  ["задал 3a", "Задал 3A."],
];
for (const [source, candidate] of unsafe) assert.equal(preservesSpeech(source, candidate), false, candidate);

assert.deepEqual(appendDictation("Черновик", "Текст.", 15), { text: "Черновик Текст.", truncated: false });
assert.deepEqual(appendDictation("Черновик", "Тест снова.", 14), { text: "Черновик Тест", truncated: true });
assert.deepEqual(appendDictation("Край", "длинное и.", 8), { text: "Край", truncated: true });
assert.deepEqual(appendDictation("Край ", "🙂.", 7), { text: "Край ", truncated: true });
assert.deepEqual(appendDictation("x".repeat(599), "Т.", 600), { text: "x".repeat(599), truncated: true });
assert.deepEqual(appendDictation("x".repeat(590), "по-русски.", 600), { text: "x".repeat(590), truncated: true });
assert.deepEqual(appendDictation("x".repeat(597), "1 000 учеников.", 600), { text: "x".repeat(597), truncated: true });
assert.deepEqual(appendDictation("x".repeat(595), "«−1 000» учеников.", 600), { text: "x".repeat(595), truncated: true });
assert.deepEqual(appendDictation("x".repeat(597), "₽1 000.", 600), { text: "x".repeat(597), truncated: true });
assert.deepEqual(appendDictation("x".repeat(595), "USD1 000.", 600), { text: "x".repeat(595), truncated: true });
assert.deepEqual(appendDictation("x".repeat(594), "1 000 учеников.", 600), { text: "x".repeat(594) + " 1 000", truncated: true });
assert.equal(hasDictationSignal([0, 0.3, ...new Array(6400).fill(0)]), false);
assert.equal(hasDictationSignal(new Array(6400).fill(0.01)), true);
assert.equal(DICTATION_MAX_SAMPLES, DICTATION_CHUNK_SAMPLES + DICTATION_MIN_SAMPLES);
console.log("Teacher dictation terms, gap handling, punctuation safety, and word-safe length checks passed.");
