import { requireAdmin } from "@/lib/admin/access";
import { moscow, range, type Signal } from "@/lib/class/room-signals";
import { readJournal } from "@/lib/live/journal";

export const dynamic = "force-dynamic";

const labels: Record<Signal, string> = {
  "other-room": "Открыто другое занятие", delivered: "Команда получена", waiting: "Ожидает перехода", applied: "Открыта цель",
  open: "Подключение", reopen: "Переподключение", close: "Поток закрыт", error: "Ошибка потока",
  offline: "Нет сети", online: "Сеть вернулась", resume: "Возврат во вкладку", heartbeat: "Интервал присутствия",
  silent: "Поток замолчал", "channel-change": "Смена канала", reconcile: "Сверка", "read-error": "Ошибка сверки",
  "repair-note": "Расхождение заметки при сверке", "repair-navigation": "Команда восстановлена при сверке",
  "receive-note": "Заметка получена по SSE", "receive-navigation": "Команда получена по SSE",
  answer: "Ответ", note: "Итоговая заметка", snote: "Общая заметка", show: "Показать ученику",
  here: "Перенести сюда", notepoint: "Указание на заметку",
};

export default async function ClassSync({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdmin();
  const query = await searchParams;
  const now = Date.now();
  const initial = moscow(now - 3600000);
  const value = (key: string, fallback: string) => typeof query[key] === "string" ? query[key] : fallback;
  const day = value("day", initial.slice(0, 10));
  const start = value("start", initial.slice(11, 16));
  const end = value("end", moscow(now + 60000).slice(11, 16));
  const room = value("room", "").trim().toLowerCase();
  const interval = /^(?:[a-f0-9]{12})?$/.test(room) && range(day, start, end, now);
  const result = interval && await readJournal(interval.from, interval.until, room);
  return (
    <div className="page">
      <h1>Связь на уроках</h1>
      <p className="muted">Время московское. Выберите до двух часов за последние 14 дней. Чтобы оставить один класс, нажмите его код в таблице.</p>
      <form className="card flex flex-wrap items-end gap-3 mb-4">
        <label>Дата<input required type="date" name="day" className="input" defaultValue={day} /></label>
        <label>С<input required type="time" name="start" className="input" defaultValue={start} /></label>
        <label>До<input required type="time" name="end" className="input" defaultValue={end} /></label>
        <label>Код класса<input className="input" name="room" placeholder="Все классы" pattern="[a-fA-F0-9]{12}" maxLength={12}
          defaultValue={/^[a-f0-9]{12}$/.test(room) ? room : ""} /></label>
        <button className="btn primary" type="submit">Показать</button>
        <a href="/admin/class-sync" className="btn secondary">Последний час</a>
      </form>
      {!result ? <p role="alert">Проверьте дату, интервал и код класса.</p> : <>
        {result.partial && <p role="status">Данные неполные или журнал недоступен. Показано до 500 последних событий. Попробуйте сузить интервал.</p>}
        {!result.rows.length ? <p>Нет записей за этот интервал.</p> :
          <section className="card p-0 min-w-0" style={{ overflowX: "auto" }}>
            <table className="table" style={{ whiteSpace: "nowrap", width: "100%" }}>
              <thead><tr>{["Время МСК", "Класс", "Участник", "Источник", "Событие", "HTTP", "мс", "Поток", "Клиент", "Сервер", "Процесс"].map(k =>
                <th key={k}>{k}</th>)}</tr></thead>
              <tbody>{result.rows.map((r, index) =>
                <tr key={index}>
                  <td><time dateTime={new Date(r.at).toISOString()} title={new Date(r.at).toISOString()}>{moscow(r.at)}</time></td>
                  <td><a href={"?" + new URLSearchParams({ day, start, end, room: r.room })}>{r.room}</a></td>
                  <td>{r.role === "teacher" ? "Преподаватель" : "Ученик"} · {r.actor}</td>
                  <td>{r.source === "browser" ? "Браузер" : "Сервер"}</td>
                  <td>{labels[r.event]}</td><td>{r.status || "—"}</td><td>{r.delay || "—"}</td>
                  <td>{r.connection || "—"}</td><td>{r.client || "—"}</td><td>{r.server || "—"}</td><td>{r.instance}</td>
                </tr>)}</tbody>
            </table>
          </section>}
        <p className="hint mt-3">Повторяющиеся успешные записи показаны выборочно. Время браузера приблизительное. HTTP 200 подтверждает ответ сервера, получение сверяйте по событиям другой стороны. Прочерк означает отсутствие измерения. Время UTC доступно при наведении.</p>
      </>}
    </div>
  );
}
