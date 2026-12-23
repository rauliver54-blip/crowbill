import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN")!;
const webhookSecret = Deno.env.get("TELEGRAM_WEBHOOK_SECRET")!;
const ownerTelegramId = Deno.env.get("OWNER_TELEGRAM_ID")!;

const db = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function telegram(method: string, body: Record<string, unknown>) {
  const response = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) console.error("Telegram API error", method, response.status);
  return response;
}

async function send(chatId: number, text: string) {
  return telegram("sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
  });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!botToken || !webhookSecret || !ownerTelegramId || !supabaseUrl || !serviceRoleKey) {
    console.error("Telegram bot secrets are not configured");
    return new Response("Not configured", { status: 500 });
  }

  if (req.headers.get("x-telegram-bot-api-secret-token") !== webhookSecret) {
    return new Response("Forbidden", { status: 403 });
  }

  // Telegram webhook payloads should be small. Enforce the limit while reading,
  // rather than trusting Content-Length, which may be absent.
  const reader = req.body?.getReader();
  if (!reader) return new Response("Bad request", { status: 400 });
  const chunks: Uint8Array[] = [];
  let total = 0;
  let raw = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 32768) {
        await reader.cancel();
        return new Response("Payload too large", { status: 413 });
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    raw = new TextDecoder().decode(bytes);
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  let update: any;
  try {
    update = JSON.parse(raw);
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  const message = update?.message;
  // Admin commands can expose customer names and phone numbers. Only accept
  // commands in a direct one-to-one chat, never in groups or channels.
  if (message?.chat?.type !== "private") return new Response("ok");
  const fromId = message?.from?.id;
  const chatId = message?.chat?.id;
  const text = typeof message?.text === "string" ? message.text.trim() : "";
  if (!Number.isSafeInteger(fromId) || !Number.isSafeInteger(chatId) || !text || message?.from?.is_bot) {
    return new Response("ok");
  }

  // The owner ID is provisioned from a server secret; no public self-registration.
  if (String(fromId) === ownerTelegramId) {
    await db.from("admin_users").upsert({
      telegram_user_id: fromId,
      display_name: [message.from.first_name, message.from.last_name].filter(Boolean).join(" "),
      is_active: true,
    }, { onConflict: "telegram_user_id" });
  }

  const { data: admin } = await db.from("admin_users")
    .select("telegram_user_id")
    .eq("telegram_user_id", fromId)
    .eq("is_active", true)
    .maybeSingle();

  if (!admin) {
    await send(chatId, "Доступ закрыт. Этот аккаунт не добавлен в список администраторов.");
    return new Response("ok");
  }

  if (text === "/start" || text === "/help") {
    await send(chatId,
      "<b>CROWN BILLIARDS — управление</b>\n\n" +
      "/bookings — ближайшие бронирования\n" +
      "/hours — расписание по дням недели\n" +
      "/hours_set ДЕНЬ | ЧЧ:ММ | ЧЧ:ММ — задать часы (1=Пн ... 7=Вс)\n" +
      "/hours_closed ДЕНЬ — закрыть выбранный день\n" +
      "/timezone Europe/Moscow — часовой пояс клуба (IANA)\n" +
      "/rooms — список залов\n" +
      "/room_add Название | вместимость | цена/час\n" +
      "/room_price ID | цена/час\n" +
      "/room_toggle ID — включить/выключить зал\n" +
      "/services — список услуг\n" +
      "/service_toggle UUID — включить/выключить услугу\n" +
      "/service_price UUID | цена — изменить цену услуги\n" +
      "/payments — способы оплаты\n" +
      "/payment_toggle UUID — включить/выключить способ оплаты\n" +
      "/service_add Название | цена | единица\n" +
      "/payment_add Название | инструкция | ссылка | реквизиты\n" +
      "/confirm КОД — подтвердить поступление оплаты\n" +
      "/reject КОД — отклонить оплату\n" +
      "/help — помощь"
    );
  } else if (text === "/hours") {
    const [{ data: rows, error: hoursError }, { data: tzRow, error: tzError }] = await Promise.all([
      db.from("opening_hours").select("weekday, opens_at, closes_at, is_closed").order("weekday"),
      db.from("club_settings").select("value").eq("key", "timezone").maybeSingle(),
    ]);
    if (hoursError || tzError) {
      await send(chatId, "Не удалось загрузить расписание. Проверьте, что миграция расписания применена.");
    } else {
      const days = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"];
      const byDay = new Map((rows ?? []).map((r: any) => [r.weekday, r]));
      const lines = days.map((day, index) => {
        const row: any = byDay.get(index + 1);
        if (!row) return "⚪ " + day + " — не настроен";
        if (row.is_closed) return "🔴 " + day + " — выходной";
        return "🟢 " + day + " — " + String(row.opens_at).slice(0, 5) + "–" + String(row.closes_at).slice(0, 5);
      });
      const timezone = tzRow?.value?.timezone ?? "НЕ ЗАДАН";
      await send(chatId, "<b>Расписание CROWN BILLIARDS</b>\nЧасовой пояс: <code>" +
        escapeHtml(String(timezone)) + "</code>\n\n" + lines.join("\n") +
        "\n\nДень: 1=Пн, 2=Вт, 3=Ср, 4=Чт, 5=Пт, 6=Сб, 7=Вс.");
    }
  } else if (text.startsWith("/hours_set ")) {
    const parts = text.slice(11).split("|").map((v: string) => v.trim());
    const weekday = Number(parts[0]);
    const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if (parts.length !== 3 || !Number.isInteger(weekday) || weekday < 1 || weekday > 7 ||
        !timePattern.test(parts[1]) || !timePattern.test(parts[2]) || parts[2] <= parts[1]) {
      await send(chatId, "Формат: /hours_set ДЕНЬ | ЧЧ:ММ | ЧЧ:ММ\nПример: /hours_set 1 | 10:00 | 23:00\nДни: 1=Пн ... 7=Вс. Время закрытия должно быть позже времени открытия в тот же день.");
    } else {
      const { error } = await db.from("opening_hours").upsert({
        weekday, opens_at: parts[1], closes_at: parts[2], is_closed: false,
        updated_at: new Date().toISOString(),
      }, { onConflict: "weekday" });
      await send(chatId, error ? "Не удалось сохранить часы работы." :
        "Часы сохранены: " + ["", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"][weekday] +
        " " + parts[1] + "–" + parts[2] + ".");
    }
  } else if (text.startsWith("/hours_closed ")) {
    const weekday = Number(text.slice(14).trim());
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) {
      await send(chatId, "Формат: /hours_closed ДЕНЬ (1=Пн ... 7=Вс)");
    } else {
      const { error } = await db.from("opening_hours").upsert({
        weekday, opens_at: null, closes_at: null, is_closed: true,
        updated_at: new Date().toISOString(),
      }, { onConflict: "weekday" });
      await send(chatId, error ? "Не удалось отметить день выходным." :
        ["", "Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"][weekday] + " отмечен как выходной.");
    }
  } else if (text.startsWith("/timezone ")) {
    const timezone = text.slice(10).trim();
    let validTimezone = false;
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(new Date());
      validTimezone = true;
    } catch {
      validTimezone = false;
    }
    if (!validTimezone || timezone.length > 100) {
      await send(chatId, "Укажите действующий IANA часовой пояс. Пример формата: /timezone Europe/Moscow");
    } else {
      const { error } = await db.from("club_settings").upsert({
        key: "timezone", value: { timezone }, updated_at: new Date().toISOString(),
      }, { onConflict: "key" });
      await send(chatId, error ? "Не удалось сохранить часовой пояс." :
        "Часовой пояс клуба сохранён: <code>" + escapeHtml(timezone) + "</code>.");
    }
  } else if (text === "/rooms") {
    const { data, error } = await db.from("rooms")
      .select("name, capacity, hourly_rate, is_active")
      .order("sort_order");
    if (error) {
      await send(chatId, "Не удалось загрузить залы.");
    } else if (!data?.length) {
      await send(chatId, "Залы ещё не добавлены. Добавьте их после настройки панели управления.");
    } else {
      const lines = data.map((room) =>
        `${room.is_active ? "🟢" : "⚪"} <b>${escapeHtml(room.name)}</b>\nВместимость: ${room.capacity}\nЦена/час: ${room.hourly_rate} ₽`
      );
      await send(chatId, lines.join("\n\n"));
    }
  } else if (text.startsWith("/room_add ")) {
    const parts = text.slice(10).split("|").map((v: string) => v.trim());
    const capacity = Number(parts[1]);
    const rate = Number(parts[2]);
    if (parts.length !== 3 || !parts[0] || !Number.isInteger(capacity) || capacity < 1 || capacity > 100 || !Number.isFinite(rate) || rate < 0) {
      await send(chatId, "Формат: /room_add Название | вместимость | цена/час");
    } else {
      const { data, error } = await db.from("rooms").insert({
        name: parts[0].slice(0, 100), capacity, hourly_rate: rate, is_active: false
      }).select("id, name").single();
      await send(chatId, error ? "Не удалось создать зал: " + escapeHtml(error.message) :
        `Создан зал <b>${escapeHtml(data.name)}</b>. ID: <code>${data.id}</code>. Он выключен до публикации командой /room_toggle.`);
    }
  } else if (text.startsWith("/room_price ")) {
    const parts = text.slice(12).split("|").map((v: string) => v.trim());
    const rate = Number(parts[1]);
    if (parts.length !== 2 || !/^[0-9a-f-]{36}$/i.test(parts[0]) || !Number.isFinite(rate) || rate < 0) {
      await send(chatId, "Формат: /room_price UUID | новая_цена_за_час");
    } else {
      const { data, error } = await db.from("rooms").update({ hourly_rate: rate }).eq("id", parts[0]).select("name").maybeSingle();
      await send(chatId, error ? "Ошибка изменения цены." : !data ? "Зал не найден." : `Цена зала <b>${escapeHtml(data.name)}</b> обновлена: ${rate} ₽/час.`);
    }
  } else if (text.startsWith("/room_toggle ")) {
    const id = text.slice(13).trim();
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      await send(chatId, "Формат: /room_toggle UUID");
    } else {
      const { data: room, error: readError } = await db.from("rooms").select("is_active, name").eq("id", id).maybeSingle();
      if (readError || !room) await send(chatId, "Зал не найден.");
      else {
        const { error } = await db.from("rooms").update({ is_active: !room.is_active }).eq("id", id);
        await send(chatId, error ? "Не удалось изменить статус зала." :
          `Зал <b>${escapeHtml(room.name)}</b> теперь ${room.is_active ? "выключен" : "включён"}.`);
      }
    }
  } else if (text === "/services") {
    const { data, error } = await db.from("services").select("id, name, price, unit, is_active").order("sort_order");
    if (error) await send(chatId, "Не удалось загрузить услуги.");
    else if (!data?.length) await send(chatId, "Услуг пока нет.");
    else await send(chatId, data.map((s: any) =>
      `${s.is_active ? "🟢" : "⚪"} <b>${escapeHtml(s.name)}</b> — ${s.price} ₽ / ${escapeHtml(s.unit)}\nID: <code>${s.id}</code>`
    ).join("\n\n"));
  } else if (text.startsWith("/service_add ")) {
    const parts = text.slice(13).split("|").map((v: string) => v.trim());
    const price = Number(parts[1]);
    if (parts.length !== 3 || !parts[0] || !Number.isFinite(price) || price < 0 || !parts[2]) {
      await send(chatId, "Формат: /service_add Название | цена | единица");
    } else {
      const { data, error } = await db.from("services").insert({
        name: parts[0].slice(0, 100), price, unit: parts[2].slice(0, 30), is_active: false
      }).select("id, name").single();
      await send(chatId, error ? "Не удалось создать услугу: " + escapeHtml(error.message) :
        `Услуга <b>${escapeHtml(data.name)}</b> создана и выключена. ID: <code>${data.id}</code>. Включите её командой /service_toggle UUID.`);
    }
  } else if (text.startsWith("/service_price ")) {
    const parts = text.slice(14).split("|").map((v: string) => v.trim());
    const price = Number(parts[1]);
    if (parts.length !== 2 || !/^[0-9a-f-]{36}$/i.test(parts[0]) || !Number.isFinite(price) || price < 0) {
      await send(chatId, "Формат: /service_price UUID | новая_цена");
    } else {
      const { data, error } = await db.from("services").update({ price }).eq("id", parts[0]).select("name").maybeSingle();
      await send(chatId, error ? "Не удалось изменить цену услуги." : !data ? "Услуга не найдена." :
        `Цена услуги <b>${escapeHtml(data.name)}</b> обновлена: ${price} ₽.`);
    }
  } else if (text.startsWith("/service_toggle ")) {
    const id = text.slice(16).trim();
    if (!/^[0-9a-f-]{36}$/i.test(id)) await send(chatId, "Формат: /service_toggle UUID");
    else {
      const { data: item, error: readError } = await db.from("services").select("is_active, name").eq("id", id).maybeSingle();
      if (readError || !item) await send(chatId, "Услуга не найдена.");
      else {
        const { error } = await db.from("services").update({ is_active: !item.is_active }).eq("id", id);
        await send(chatId, error ? "Не удалось изменить статус услуги." :
          `Услуга <b>${escapeHtml(item.name)}</b> теперь ${item.is_active ? "выключена" : "включена"}.`);
      }
    }
  } else if (text === "/payments") {
    const { data, error } = await db.from("payment_methods").select("id, title, is_active").order("sort_order");
    if (error) await send(chatId, "Не удалось загрузить способы оплаты.");
    else if (!data?.length) await send(chatId, "Способы оплаты ещё не добавлены.");
    else await send(chatId, data.map((p: any) =>
      `${p.is_active ? "🟢" : "⚪"} <b>${escapeHtml(p.title)}</b>\nID: <code>${p.id}</code>`
    ).join("\n\n"));
  } else if (text.startsWith("/payment_toggle ")) {
    const id = text.slice(16).trim();
    if (!/^[0-9a-f-]{36}$/i.test(id)) await send(chatId, "Формат: /payment_toggle UUID");
    else {
      const { data: item, error: readError } = await db.from("payment_methods").select("is_active, title").eq("id", id).maybeSingle();
      if (readError || !item) await send(chatId, "Способ оплаты не найден.");
      else {
        const { error } = await db.from("payment_methods").update({ is_active: !item.is_active }).eq("id", id);
        await send(chatId, error ? "Не удалось изменить статус способа оплаты." :
          `Способ оплаты <b>${escapeHtml(item.title)}</b> теперь ${item.is_active ? "выключен" : "включён"}.`);
      }
    }
  } else if (text.startsWith("/payment_add ")) {
    const parts = text.slice(13).split("|").map((v: string) => v.trim());
    if (parts.length !== 4 || !parts[0] || (!parts[1] && !parts[2] && !parts[3])) {
      await send(chatId, "Формат: /payment_add Название | инструкция | ссылка | реквизиты");
    } else {
      const { data, error } = await db.from("payment_methods").insert({
        title: parts[0].slice(0, 100), instructions: parts[1].slice(0, 1000),
        payment_url: parts[2] || null, requisites: parts[3] || null, is_active: false
      }).select("id, title").single();
      await send(chatId, error ? "Не удалось сохранить способ оплаты: " + escapeHtml(error.message) :
        `Способ оплаты <b>${escapeHtml(data.title)}</b> сохранён выключенным. ID: <code>${data.id}</code>. Включите его командой /payment_toggle UUID.`);
    }
  } else if (text === "/bookings") {
    const [{ data, error }, { data: tzRow }] = await Promise.all([
      db.from("bookings")
        .select("public_code, customer_name, customer_phone, starts_at, duration_minutes, status, deposit_amount")
        .in("status", ["pending_payment", "awaiting_manual_review", "confirmed"])
        .gte("starts_at", new Date().toISOString())
        .order("starts_at")
        .limit(10),
      db.from("club_settings").select("value").eq("key", "timezone").maybeSingle(),
    ]);
    const timezone = tzRow?.value?.timezone;
    if (error) {
      await send(chatId, "Не удалось загрузить бронирования.");
    } else if (!data?.length) {
      await send(chatId, "Ближайших активных бронирований нет.");
    } else if (!timezone) {
      await send(chatId, "Сначала задайте часовой пояс клуба командой /timezone Region/City.");
    } else {
      const lines = data.map((b) =>
        `<b>${escapeHtml(b.public_code)}</b> — ${escapeHtml(b.customer_name)}\n${new Date(b.starts_at).toLocaleString("ru-RU", { timeZone: timezone })}, ${b.duration_minutes} мин.\nТелефон: ${escapeHtml(b.customer_phone)}\nСтатус: ${b.status}\nПредоплата: ${b.deposit_amount} ₽`
      );
      await send(chatId, lines.join("\n\n"));
    }
  } else if (text.startsWith("/confirm ") || text.startsWith("/reject ")) {
    const [command, code] = text.split(/\s+/, 2);
    if (!code || !/^[A-F0-9]{8,16}$/i.test(code)) {
      await send(chatId, "Формат: /confirm КОД или /reject КОД");
    } else {
      const approve = command === "/confirm";
      const { data, error } = await db.rpc("admin_review_booking_payment", {
        p_telegram_user_id: fromId,
        p_booking_code: code,
        p_approve: approve,
        p_comment: approve ? "Подтверждено администратором в Telegram" : "Отклонено администратором в Telegram",
      });
      if (error) {
        await send(chatId, "Не удалось обработать оплату: " + escapeHtml(error.message));
      } else {
        const result = Array.isArray(data) ? data[0] : data;
        await send(chatId, approve
          ? `Оплата брони <b>${escapeHtml(result.booking_code)}</b> подтверждена. Бронь активна.`
          : `Оплата брони <b>${escapeHtml(result.booking_code)}</b> отклонена. Клиенту нужно повторить оплату в течение 10 минут.`);
      }
    }
  } else {
    await send(chatId, "Команда не распознана. Используйте /help.");
  }

  return new Response("ok");
});

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
