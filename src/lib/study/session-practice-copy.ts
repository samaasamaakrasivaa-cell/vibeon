import { pluralForm, type LangCode } from "../i18n/dict";

type Moment = "resume" | "checkpoint" | "waiting" | "ready" | "sent" | "minimum" | "sessionEnded" | "help";
export type PracticeCopy = {
  timeZone?:string; issuedAt?:number; variant?:number; count?:number; filled?:number; completesHomework?:boolean;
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
    return lang === "en" ? `Lesson in ${minutes} ${unit}` : `До урока ещё ${minutes % 10 === 1 && minutes !== 11 ? "целая" : "целых"} ${minutes} ${unit}`;
  }
  return (lang === "en" ? {
    resume:"Great work today!", checkpoint:"Checkpoint", ready:"Homework complete!", sent:"Sent for review", minimum:"Required work is complete",
    sessionEnded:"Thanks for the lesson!", help:"Review it together?",
  } : {
    resume:"Отлично позанимались!", checkpoint:"Контрольный срез", ready:"Домашка готова!", sent:"Работа отправлена на проверку", minimum:"Обязательная часть готова",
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
  if (input.moment === "checkpoint") return {
    title, motivation:input.filled ? en ? "Pick up where you left off?" : "Продолжим с того места, где остановились?" :
      en ? "Ready to see what you’ve learned?" : "Проверим, что уже получается?",
    detail:topic.length<=80 ? topic : en ? "Your checkpoint is in My tests." : "Срез ждёт тебя в разделе «Мои тесты».",
    primary:input.filled ? en ? "Continue" : "Продолжить" : en ? "Open" : "Открыть",
    secondary:"",later:en?"Later":"Сделаю позже",
  };
  const date = input.issuedAt && Number.isFinite(input.issuedAt) ? new Intl.DateTimeFormat(en ? "en-GB" : "ru-RU", {
    timeZone: input.timeZone, day:"numeric", month:"long",
  }).format(input.issuedAt).replace(" ", "\u00a0") : "";
  const when = date ? (en ? " from " : " за ") + date : "";
  const rest = exerciseLine(lang,input);
  const detail = [shortTopic + when, rest, optional].filter(Boolean).join(" · ");
  const variant = input.variant ?? 0;
  if (input.moment === "help") return {
    title, detail, motivation:en ? "Ask your teacher about this exercise" : "Можно спросить преподавателя", primary:en ? "Review together" : "К разбору",
    secondary:en ? "Try on my own" : "Самостоятельно", later:en ? "Later" : "Позже",
  };
  const labels = en
    ? { fill:"Let’s go", check:"Check answers", submit:"Go to draft", revise:"See feedback" }
    : { fill:"Давай", check:"К проверке", submit:"К черновику", revise:"К замечаниям" };
  const buttons = {primary:labels[input.action], secondary:en ? "Another exercise" : "Другое задание", later:en ? "I’ll do it later" : "Сделаю позже"};
  if (input.moment === "resume") {
    const articles = /^(articles|артикли)$/i.test(topic) && ["gap","dropdown","translate","transform"].includes(input.type);
    const n = input.missing;
    const precise = !en && articles && date && input.action === "fill" && !optional && n === input.selected && n >= 1 && n <= 4;
    const amount = ["","осталась всего одна фраза","осталось всего две фразы","осталось всего три фразы","осталось всего четыре фразы"][n];
    return { title, motivation:en ? "Pick up the exercise you started before class?" : "Вернёмся к заданию, которое начали до урока?",
      detail:precise ? "В домашке" + when + " " + amount + " с артиклями. Закончим?" : detail,
      primary:input.action === "fill" ? en ? "Continue" : "Продолжить" : labels[input.action],
      secondary:"",later:buttons.later };
  }
  const motivation = en ? {
    check:"Check your answers while they’re fresh?", submit:"Ready to send your draft for review?",
    revise:"Let’s use your teacher’s feedback", fill:"A little practice now saves time later",
  } : {
    check:"Осталось проверить ответы. Сверимся?", submit:"Отправим готовый черновик на проверку?",
    revise:"Посмотрим, что можно улучшить?", fill:"Сделаем немного сейчас, чтобы на потом осталось меньше?",
  };
  if (input.action !== "fill" || input.optional || input.missing > input.selected)
    return { title, detail, motivation:motivation[input.action], ...buttons };
  const test = input.type === "test" || input.type === "tf";
  const waiting = input.moment === "waiting";
  const articles = /^(articles|артикли)$/i.test(topic) && ["gap","dropdown","translate","transform"].includes(input.type);
  const progress = !!input.filled && input.count === input.missing+input.filled;
  const n = input.selected;
  if (en) {
    const lead = waiting ? test ? "Finish a quiz from your last assignment?" :
      ["There’s time for a little homework", "A quick exercise now, more free time later", "Pick up where you left off?"][variant] :
      input.moment === "sessionEnded" ? "One more small step before you go?" : "Keep the momentum going?";
    const text = variant === 2 && progress ? shortTopic + when + " · " + input.filled + " of " + input.count + " done. " + rest + "." : detail;
    return {title, ...buttons, motivation:lead, detail:text};
  }
  let lead = waiting ? [
    "Как раз есть время на упражнение из прошлой домашки",
    "Сделаем сейчас, чтобы потом осталось больше свободного времени?",
    articles ? "Возьмём упражнение на артикли?" : progress ? "Продолжим с того места, где остановились?" : "Разомнёмся перед уроком?",
  ][variant] : input.moment === "sessionEnded" ? "Сделаем ещё один шаг, пока есть время?" :
    "Есть силы ещё на одно упражнение?";
  if (test) lead = variant === 1 && n > 1 ? "Ответим на последние вопросы?" : "Закончим тест из прошлой домашки?";
  if (input.completesHomework && variant === 1) lead = "Закончим домашку" + when + " и освободим вечер?";
  let text = detail + ". Успеем?";
  if (articles && date && n <= 4) {
    const amount = ["","одна фраза","две фразы","три фразы","четыре фразы"][n];
    text = "В работе" + when + " у тебя " + (n === 1 ? "осталась" : "осталось") + " всего " + amount + " с артиклями. Успеем закончить?";
  }
  if (test) {
    const count = pluralForm("ru",n,["вопрос","вопроса","вопросов"]);
    text = shortTopic + when + ". " + (n === 1 ? "Остался всего один вопрос" : "Осталось " + n + " " + count) + ". Справимся?";
  }
  if (variant === 2 && progress && articles)
    text = "В домашке" + when + " уже готово " + input.filled + " из " + input.count + ". " + rest + ". Успеем закончить?";
  if (input.completesHomework && variant === 1) text = shortTopic + ". " + rest + ". Справимся?";
  return { title, motivation:lead, detail:text, ...buttons };
}
