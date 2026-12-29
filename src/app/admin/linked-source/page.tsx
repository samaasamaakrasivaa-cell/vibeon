import { notFound, redirect } from "next/navigation";
import { requireAdmin } from "@/lib/admin/access";
import { isOwner } from "@/lib/placement/bank";
import { db } from "@/lib/db";
import { linkedPolicy, changeLinkedPolicy } from "@/lib/linked-runtime";

async function owner() {
  const user = await requireAdmin();
  if (!user.emailVerifiedAt || !isOwner(user.email)) notFound();
}

async function change(form: FormData) {
  "use server";
  await owner();
  const version = form.get("version");
  const next = form.get("next");
  if (typeof version !== "string" || (next !== "1" && next !== "0")) notFound();
  const saved = await changeLinkedPolicy(db, version, next === "1");
  redirect(saved ? "/admin/linked-source" : "/admin/linked-source?stale=1");
}

export default async function LinkedSource({ searchParams }: { searchParams: Promise<{ stale?: string }> }) {
  await owner();
  const state = await linkedPolicy(db);
  const locked = state.version === "legacy" || state.version === "invalid";
  return <div className="page">
    <h1>Условие ЕГЭ</h1>
    <section className="card">
      <h2>Автовыбор изображения для Writing 38 и Speaking 4</h2>
      <p>Для всех преподавателей · {state.enabled ? "Включён" : "Выключен"}</p>
      <p>Изменение применяется при следующем открытии проверки. Если своего изображения нет, источник выбирает преподаватель.</p>
      {(await searchParams).stale && <p role="alert">Настройка уже изменилась. Проверьте текущее состояние.</p>}
      {locked ? <p role="alert">Переключение недоступно. Требуется проверка конфигурации.</p> :
        <form action={change}>
          <input type="hidden" name="version" value={state.version} />
          <input type="hidden" name="next" value={state.enabled ? "0" : "1"} />
          <button className="btn primary" type="submit">{state.enabled ? "Выключить автовыбор" : "Включить автовыбор"}</button>
        </form>}
    </section>
  </div>;
}
