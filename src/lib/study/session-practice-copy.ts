import { pluralForm, type LangCode } from "../i18n/dict";

type Moment = "waiting" | "ready" | "sent" | "minimum" | "sessionEnded" | "help";
type PracticeCopy = {
  moment: Moment;
  minutes?: number;
  topic: string;
  type: string;
  action: "fill" | "check" | "submit" | "revise";
  selected: number;
  missing: number;
  optional: boolean;
};

export function practiceTitle(moment: Moment, lang: LangCode, minutes: number) {
  if (moment === "waiting") {
    const unit = pluralForm(lang, minutes, lang === "en" ? ["minute", "minutes"] : ["минута", "минуты", "минут"]);
    return lang === "en" ? `Lesson in ${minutes} ${unit}` : `До урока ${minutes} ${unit}`;
  }
  return (lang === "en" ? {
    ready:"Homework complete!", sent:"Sent for review", minimum:"Required work is complete",
    sessionEnded:"Thanks for the lesson!", help:"Review it together?",
  } : {
    ready:"Домашка готова!", sent:"Работа отправлена на проверку", minimum:"Обязательная часть готова",
    sessionEnded:"Спасибо за занятие!", help:"Разберём на уроке?",
  })[moment];
}

function exerciseLine(lang: LangCode, { type, selected, missing, action }: PracticeCopy) {
  if (action === "check") return lang === "en" ? "Answers ready to check" : "Ответы готовы к проверке";
  if (action === "submit") return lang === "en" ? "Draft ready to submit" : "Черновик готов к отправке";
  if (action === "revise") return lang === "en" ? "Your teacher’s feedback is ready" : "Есть замечания преподавателя";
  const phrases = type === "translate" || type === "transform";
  const noun = pluralForm(lang, selected, lang === "en"
    ? phrases ? ["phrase", "phrases"] : ["item", "items"]
    : phrases ? ["фраза", "фразы", "фраз"] : ["пункт", "пункта", "пунктов"]);
  if (lang === "en") return missing === selected ? `${selected} ${noun} left` : `Try ${selected} ${noun}`;
  if (missing === selected) {
    const verb = pluralForm(lang, selected, [phrases ? "Осталась" : "Остался", "Осталось", "Осталось"]);
    return `${verb} ${selected} ${noun}`;
  }
  // The only singular form that changes here is «фраза» in the accusative.
  const object = noun === "фраза" ? "фразу" : noun;
  return `Для начала — ${selected} ${object}`;
}

export function sessionPracticeCopy(lang: LangCode, input: PracticeCopy) {
  const en = lang === "en";
  const title = practiceTitle(input.moment, lang, input.minutes ?? 0);
  const optional = input.optional ? en ? "Optional" : "По желанию" : null;
  const topic = input.topic.trim().replace(/\s+/g," ");
  const shortTopic = topic.length <= 42 && topic.split(" ").length <= 5 ? topic : en ? "Exercise" : "Упражнение";
  const detail = [shortTopic, exerciseLine(lang, input), optional].filter(Boolean).join(" · ");
  if (input.moment === "help") return {
    title, detail, primary:en ? "Review together" : "К разбору",
    secondary:en ? "Try on my own" : "Самостоятельно", later:en ? "Later" : "Позже",
  };
  const labels = en
    ? { fill:"Open", check:"Check answers", submit:"Go to draft", revise:"See feedback" }
    : { fill:"Открыть", check:"К проверке", submit:"К черновику", revise:"К замечаниям" };
  return { title, detail, primary:labels[input.action], secondary:en ? "Another" : "Другое", later:en ? "Later" : "Позже" };
}
