// Заглушка моделей для разработки и автотестов (AI_PROVIDER=mock): без сети, ответы по образцу настоящих.
import type { ChatRes, LlmMsg } from "./providers";
import { readableSpeechText } from "./speech-review";

const FIXES: [RegExp, string, string, string][] = [
  [/\bwe was\b/i, "we were", "grammar", "После we — were (Past Simple от be во множественном числе)."],
  [/\bI go to\b/, "I went to", "grammar", "Прошлое (last year) — Past Simple: go → went."],
  [/\bexited\b/i, "excited", "spelling", "excited — взволнованный; exited — «вышел»."],
  [/\bbecouse\b/i, "because", "spelling", "Правильно: because."],
  [/\brealy\b/i, "really", "spelling", "Правильно: really (две l)."],
  [/\bmany museum\b/i, "many museums", "grammar", "После many — множественное число: museums."],
  [/\bweather were\b/i, "weather was", "grammar", "weather — неисчисляемое, глагол в единственном числе: was."],
  [/\bdidn't understood\b/i, "didn't understand", "grammar", "После didn't — начальная форма глагола."],
  [/\bfirst travel\b/i, "first trip", "collocation", "Поездка — trip; travel обычно глагол или неисчисляемое."],
];

const textOf = (u: string) => { const a = u.indexOf("<<<STUDENT_TEXT\n"), b = u.indexOf("\nSTUDENT_TEXT>>>"); return a >= 0 && b > a ? u.slice(a + 16, b) : ""; };

function check(user: string) {
  const text = textOf(user);
  const edits = [];
  for (const [re, to, category, why] of FIXES) {
    const m = re.exec(text);
    if (!m) continue;
    const corrected = m[0][0] === m[0][0].toUpperCase() ? to[0].toUpperCase() + to.slice(1) : to;
    edits.push({ id: edits.length + 1, type: "error", original: m[0], start: m.index, end: m.index + m[0].length, corrected, category, severity: "medium", explanation: why });
  }
  // правка, которой нет в тексте, — платформа должна её отбросить
  edits.push({ id: edits.length + 1, type: "error", original: "this fragment is not in the text", start: 0, end: 10, corrected: "x", category: "grammar", severity: "low", explanation: "—" });
  return {
    edits, corrected_text: "",
    summary: {
      strengths: ["Понятная структура: вступление, примеры, вывод."], main_issues: edits.length > 2 ? ["Past Simple: формы глаголов в прошлом"] : [],
      next_steps: ["Повторить неправильные глаголы (go — went, be — was/were)."], task_achievement: "Задание выполнено.", estimated_level: "B1",
      comment_to_student: "Хорошая работа: мысль понятна, текст читается легко. Главное — следите за прошедшим временем.",
    },
    scores: null,
  };
}

function route(user: string) {
  const from = /"from_level"\s*:\s*"([^"]+)"/.exec(user)?.[1] ?? /"overall_level"\s*:\s*"([^"]+)"/.exec(user)?.[1] ?? "B1";
  const goal = /"goal_level"\s*:\s*"([^"]+)"/.exec(user)?.[1] ?? "B2";
  const req = /"teacher_request"\s*:\s*"([^"]*)"/.exec(user)?.[1] ?? "";
  const L = ["A1", "A1+", "A2", "A2+", "B1", "B1+", "B2", "B2+", "C1", "C1+", "C2"];
  const mid = L[Math.min(L.length - 1, L.indexOf(from) + 1)] ?? `${from}+`;
  const gapPts = [
    { title: "Articles with abstract nouns and geographical names", level: mid, hours: 6, hours_why: "4 ошибки из 5 в тесте → 6 ч", why: "ошибки в тесте: артикли", focus: "лексика путешествий и стран" },
    { title: "Inversion after negative adverbials", level: mid, hours: 5, why: "инверсия не используется", focus: "формальная речь, презентации" },
    { title: "Mixed conditionals", level: mid, hours: 5, why: "ошибки в смешанных условных", focus: "обсуждение решений и сожалений" },
  ];
  if (/говорени|speaking/i.test(req)) gapPts.push({ title: "Speaking: negotiation phrases with modal verbs", level: mid, hours: 6, why: "по просьбе учителя", focus: "переговоры" });
  return {
    start: { overall_level: from, skills: { grammar: from, vocabulary: from, reading: from, listening: from, writing: from, speaking: from }, gaps: ["артикли и продвинутая грамматика"] },
    goal: { level: goal, exam: null, explanation: "Уверенное общение на рабочие темы, сложные конструкции без ошибок.", criteria: ["Проводит 30-минутные переговоры без упрощения грамматики", "Пишет деловое письмо без ошибок в артиклях", "Понимает подкаст C1 с первого прослушивания"] },
    share: { gaps: true, self_study: true, criteria: true, message: true },
    weekly_hours: 4.5,
    segments: [
      { title: `${from} → ${mid}`, kind: "gaps", summary: "Закрываем пробелы из теста.", points: gapPts, units: [], can_do_after: ["пишет и говорит без системных ошибок в артиклях"], checkpoint: { tests: ["grammar", "speaking"], what: ["Артикли с абстрактными существительными", "Инверсия и смешанные условные в речи"], format: "25 заданий на темы участка + монолог 3 мин", pass_rule: "грамматика ≥ 80%, говорение ≥ 2/3", if_not_passed: "повтор слабых тем 4–6 ч и пересдача" } },
      ...(mid !== goal ? [{ title: `${mid} → ${goal}`, kind: "level", summary: "Новый уровень.", points: [
        { title: "Cleft sentences for emphasis", level: goal, hours: 10, why: "грамматика уровня", focus: "презентации" },
        { title: "Advanced passive structures", level: goal, hours: 10, why: "грамматика уровня", focus: "статьи и отчёты" },
        { title: "Discourse markers and hedging", level: goal, hours: 12, why: "письмо и говорение", focus: "аргументация" },
      ], units: [], can_do_after: ["аргументирует позицию в переговорах"], checkpoint: { tests: ["speaking", "writing"], pass_rule: "от 75%" } }] : []),
    ],
    deadline_check: null, risks: ["Мало самостоятельной практики — прогноз сдвинется."],
    pace_options: [{ lessons_per_week: 2, daily_minutes: 20, forecast_weeks: 33 }],
    teacher_summary: ["**Сначала** быстро закрываем пробелы из теста", "**Затем** новый уровень", "**Говорение** — каждый урок"],
    student_message: "Ты уже близко к цели: сначала уберём слабые места, потом — новый уровень.",
    self_study: { items: [
      { skill: "listening", activity: "Подкасты о психологии", how: "Слушать эпизод, выписывать 5 новых выражений", times_per_week: 3, minutes: 20, search: "psychology podcast", why: "аудирование и лексика по интересам" },
      { skill: "speaking", activity: "Разговорный клуб или запись себя", how: "Пересказ статьи за 2 минуты", times_per_week: 2, minutes: 20, search: "english speaking club online", why: "больше говорения между уроками" },
      { skill: "vocabulary", activity: "Тренажёр слов на платформе", how: "Повторение слов урока", times_per_week: 4, minutes: 10, search: "", why: "закрепление лексики" },
    ], tips: ["Разговорный клуб раз в неделю"] },
    changes: req ? `Учёл просьбу: «${req.slice(0, 80)}».` : "",
  };
}

function insight() {
  return {
    summary: ["**Уровень B2+** — уверенный, чтение уже C1", "**Главный барьер** — артикли и продвинутая грамматика", "**Начать с** артиклей, затем инверсия"],
    strengths: ["**Беглая речь** — произношение 3/3", "**Чтение** — C1, 83%"], blockers: ["**Артикли** — 4 ошибки из 5", "**Инверсия** — 0 из 2, не использует", "**Смешанные условные** — 1 из 3", "**Коллокации** — do a decision", "**Связность письма** — 2/3"],
    gaps: [{ topic: "Articles with abstract nouns and geographical names", level: "C1", priority: 1, why: "ошибки в тесте" }, { topic: "Inversion", level: "C1", priority: 2, why: "не использует" }],
    skills: { grammar: "пробелы в артиклях", speaking: "упрощает грамматику" }, dynamics: "Данных пока мало",
    prefill: { goal: "Уверенный C1 для работы: переговоры и презентации", interests: "психология, путешествия, подкасты", background: "Маркетолог в IT-компании" },
  };
}

function article() {
  return { summary: "Статья о перфекционизме и его влиянии на благополучие.", vocabulary: ["self-criticism", "high standards", "burnout", "to set boundaries", "resilience"], phrasal_verbs: ["give up", "burn out"], idioms: ["at the end of the day"],
    grammar_examples: ["Perfectionism is often linked to anxiety."], grammar_note: "", reading_questions: ["What is perfectionism, according to the author?", "Do you agree with the author? Why?"], speaking: "Talk about a time you set yourself too high standards.", writing: "Write a short advice column for a perfectionist (150 words)." };
}

function pointRecs() {
  return {
    themes: [{ title: "Perfectionism", why: "Ученица интересуется психологией; в теме много абстрактных существительных.", keywords: ["perfectionism", "self-criticism"], article: "Статьи о перфекционизме и самокритике", article_query: "perfectionism wellbeing", podcast_query: "perfectionism podcast", video_query: "perfectionism TED talk" },
      { title: "Travel and mental health", why: "Путешествия + география с артиклями.", keywords: ["travel", "wellbeing"], article: "Статьи о путешествиях ради ментального здоровья", article_query: "travel mental health", podcast_query: "travel wellbeing podcast", video_query: "travel mental health" }],
    grammar: ["zero article with abstract nouns", "the + mountain ranges, rivers"], vocabulary: [], phrasal_verbs: [], idioms: [],
    reading: "", listening: "", speaking: "", writing: "",
  };
}

export async function mockLlm(model: string, messages: LlmMsg[]): Promise<ChatRes> {
  await new Promise((r) => setTimeout(r, 120));
  const sys = messages.find((m) => m.role === "system")?.content ?? "";
  const user = messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
  if (/speech-recognition transcript/.test(sys)) return { text: user.replace(/презент перфект/gi, "Present Perfect").replace(/фрейзал вербс/gi, "phrasal verbs"), model: `mock:${model}`, tokensIn: 50, tokensOut: 50 };
  let out: unknown;
  if (sys.startsWith("Suggest comparisons for a teacher preparing Speaking Task 4.")) {
    const { comparisonChoices } = await import("../speaking4-options");
    const { plan, photos, topic, hint } = JSON.parse(user);
    const choices = comparisonChoices(plan, photos, [], topic);
    if (hint && /instructor-guided|под руководством/iu.test(hint)) {
      out = { subject: choices[0]?.guide.subject || topic, options: [{
        axis: "Degree of learner autonomy", first: "self-directed exploration", second: "teacher-guided exploration",
        statement: "In one approach learners decide what to investigate, whereas in the other a teacher guides their investigation.",
        pros: ["Choose questions that interest you", "Get feedback before drawing conclusions"],
        cons: ["Mistakes may go unnoticed", "Less freedom to choose your own method"],
      }] };
    } else out = { subject: choices[0]?.guide.subject, options: choices.map(({ guide, pros, cons }) => {
      const [first, second] = guide.categories.split(" vs ");
      return { axis: guide.axis, first, second, statement: guide.statement, pros, cons };
    }) };
  } else if (sys.startsWith("Format the speaking transcript for reading.")) {
    out = { text: readableSpeechText(sys.includes("supplied task only") ? JSON.parse(user).transcript : user) };
  } else if (sys.startsWith("Assess fulfillment of this English checkpoint task.")) {
    const { prompt, answer, maximum } = JSON.parse(user) as { prompt: string; answer: string; maximum: number | null };
    const max = maximum ?? 2;
    out = { requirements: [{ instruction: prompt.trim().slice(0, 150), status: "partial", evidence: answer.trim().slice(0, 80),
      explanation: "Тестовый пример проверки задания.", max, deduction: Math.round(max * 50) / 100 }] };
  } else if (sys.startsWith("Write a short learning summary of English Speaking homework.")) {
    out = sys.includes("Reply in Russian") ? {
      comment_to_student: "Основная мысль понятна. На следующей записи проверьте формы глаголов.",
      strengths: ["Ясно сформулирована основная мысль."], main_issues: ["Согласование подлежащего с глаголом."],
      next_steps: ["Запишите два коротких предложения в Past Simple."],
    } : {
      comment_to_student: "Your main idea is clear. Check verb forms in the next recording.",
      strengths: ["Clear main idea."], main_issues: ["Subject–verb agreement."], next_steps: ["Record two short sentences in the past simple."],
    };
  } else if (/auto-checked a student's answers/.test(sys)) {
    const ids = [...user.matchAll(/"id":\s*"([^"]+)"/g)].map((m) => m[1]);
    out = { items: ids.map((id, i) => ({ id, verdict: i === 0 ? "correct" : "topic_error", why: i === 0 ? "Present Perfect верно, другая лексика — не ошибка" : "ошибка времени" })) };
  } else if (/You tag exercises/.test(sys)) {
    const n = (user.match(/"n":\s*\d+/g) ?? []).length || 1;
    out = { tasks: Array.from({ length: n }, (_, i) => ({ n: i + 1, topic: "g-b1-pp-vs-past", topicName: "", skill: "grammar", level: "B1", items: [], traps: [], words: [], title: "Complete the sentences: use Present Perfect" })) };
  } else if (/diagnostician/i.test(sys)) out = insight();
  else if (/Suggest what to teach AROUND|suggest 3–5 content THEMES/.test(sys)) out = pointRecs();
  else if (/uploaded an authentic text/.test(sys)) out = article();
  else if (/learning designer|learning route/i.test(sys)) out = route(user);
  else if (/reviewing a colleague/i.test(sys)) {
    // самопроверка: черновик без «лишней» правки
    const a = user.indexOf("DRAFT JSON:\n");
    const d = a >= 0 ? JSON.parse(user.slice(a + 12)) : check(user);
    out = d;
  } else out = check(user);
  return { text: JSON.stringify(out), model: `mock:${model}`, tokensIn: 100, tokensOut: 200 };
}
