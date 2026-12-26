import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const allowedOrigins = new Set([
  "https://crown-billiards.top",
  "https://www.crown-billiards.top",
  "http://localhost:5173",
]);

function cors(origin: string | null) {
  return {
    "Access-Control-Allow-Origin": origin && allowedOrigins.has(origin) ? origin : "https://crown-billiards.top",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-api-version, x-requested-with",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
    "Content-Type": "application/json",
  };
}

function json(status: number, body: unknown, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), { status, headers });
}

async function parseBody(req: Request) {
  const raw = await req.text();
  if (raw.length > 5000) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function describeUserAgent(ua: string) {
  const device = /iPad|Tablet|PlayBook|Silk/i.test(ua) ? "Планшет"
    : /Mobile|iPhone|Android.*Mobile/i.test(ua) ? "Телефон" : "Компьютер";
  const os = /iPhone|iPad|iPod/i.test(ua) ? "iOS/iPadOS"
    : /Android/i.test(ua) ? "Android"
    : /Windows/i.test(ua) ? "Windows"
    : /Mac OS X|Macintosh/i.test(ua) ? "macOS"
    : /Linux/i.test(ua) ? "Linux" : "Не определена";
  const browser = /Edg\//i.test(ua) ? "Microsoft Edge"
    : /Firefox\//i.test(ua) ? "Firefox"
    : /Chrome\//i.test(ua) ? "Chrome"
    : /Safari\//i.test(ua) && !/Chrome\//i.test(ua) ? "Safari" : "Другой/не определён";
  return { device, os, browser };
}

function cleanText(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "";
}

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

async function notifyAdmins(db: any, message: string) {
  const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
  if (!botToken) {
    console.error("Site analytics Telegram notification skipped: TELEGRAM_BOT_TOKEN is not configured");
    return;
  }
  const { data: admins, error } = await db.from("admin_users")
    .select("telegram_user_id").eq("is_active", true);
  if (error) {
    console.error("Site analytics admin lookup failed", error.code);
    return;
  }
  const ids = [...new Set((admins ?? []).map((item: any) => Number(item.telegram_user_id)).filter(Number.isSafeInteger))];
  const ownerId = Number(Deno.env.get("OWNER_TELEGRAM_ID") ?? "");
  if (Number.isSafeInteger(ownerId) && ownerId > 0 && !ids.includes(ownerId)) ids.push(ownerId);
  if (ids.length === 0) {
    console.error("Site analytics Telegram notification skipped: no active admin chat IDs");
    return;
  }

  await Promise.all(ids.map(async (chatId) => {
    try {
      const response = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: message,
          parse_mode: "HTML",
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(5000),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result?.ok !== true) {
        console.error("Site analytics Telegram notification failed", response.status, result?.description ?? "Unknown Telegram API error");
      }
    } catch (error) {
      console.error("Site analytics Telegram notification failed", error);
    }
  }));
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  const headers = cors(origin);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return json(405, { error: "Method not allowed" }, headers);
  if (!origin || !allowedOrigins.has(origin)) return json(403, { error: "Origin not allowed" }, headers);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) return json(503, { error: "Analytics is not configured" }, headers);

  const payload = await parseBody(req);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return json(400, { error: "Invalid request" }, headers);

  const visitorId = cleanText(payload.visitor_id, 36);
  const eventType = cleanText(payload.event_type, 40);
  if (!/^[0-9a-f-]{36}$/i.test(visitorId) ||
      !/^(page_view|click|field_change|form_submit|navigation|page_exit|booking_step|booking_created|payment_started)$/.test(eventType)) {
    return json(400, { error: "Invalid event" }, headers);
  }

  const pagePath = cleanText(payload.page_path, 300);
  if (!pagePath.startsWith("/") || pagePath.startsWith("//")) return json(400, { error: "Invalid page path" }, headers);
  const label = cleanText(payload.element_label, 140);
  const referrer = cleanText(payload.referrer, 500);
  const ua = cleanText(req.headers.get("user-agent"), 500);
  const { device, os, browser } = describeUserAgent(ua);

  const rawMetadata = payload.metadata && typeof payload.metadata === "object" && !Array.isArray(payload.metadata)
    ? payload.metadata : {};
  const metadata = {
    target_tag: cleanText(rawMetadata.target_tag, 24),
    target_id: cleanText(rawMetadata.target_id, 80),
    target_class: cleanText(rawMetadata.target_class, 120),
    input_type: cleanText(rawMetadata.input_type, 24),
    viewport: cleanText(rawMetadata.viewport, 32),
    screen: cleanText(rawMetadata.screen, 32),
    language: cleanText(rawMetadata.language, 24),
    timezone: cleanText(rawMetadata.timezone, 64),
    booking_step: cleanText(rawMetadata.booking_step, 80),
    room_name: cleanText(rawMetadata.room_name, 120),
    booking_date: cleanText(rawMetadata.booking_date, 20),
    start_time: cleanText(rawMetadata.start_time, 20),
    duration_minutes: Number.isFinite(Number(rawMetadata.duration_minutes)) ? Number(rawMetadata.duration_minutes) : null,
    services: cleanText(rawMetadata.services, 300),
    total_amount: Number.isFinite(Number(rawMetadata.total_amount)) ? Number(rawMetadata.total_amount) : null,
    deposit_amount: Number.isFinite(Number(rawMetadata.deposit_amount)) ? Number(rawMetadata.deposit_amount) : null,
    remaining_amount: Number.isFinite(Number(rawMetadata.remaining_amount)) ? Number(rawMetadata.remaining_amount) : null,
  };

  const db = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  // Rate-limit by the random, session-scoped visitor ID; never read or store IP headers.
  const { data: allowed, error: rateError } = await db.rpc("consume_api_rate_limit", {
    p_bucket: "site-analytics",
    p_identity: visitorId,
    p_limit: 300,
    p_window_seconds: 60,
  });
  if (rateError) {
    console.error("Site analytics rate limit failed", rateError.code);
    return json(503, { error: "Analytics temporarily unavailable" }, headers);
  }
  if (allowed !== true) return json(429, { error: "Too many events" }, headers);

  const row = {
    visitor_id: visitorId,
    event_type: eventType,
    element_label: label || null,
    page_path: pagePath,
    referrer: referrer || null,
    user_agent: ua || null,
    device_type: device,
    operating_system: os,
    browser,
    metadata,
  };
  const { data: saved, error: insertError } = await db.from("site_analytics_events")
    .insert(row).select("id,created_at").single();
  if (insertError || !saved) {
    console.error("Site analytics insert failed", insertError?.code);
    return json(500, { error: "Could not save event" }, headers);
  }

  const time = new Date(saved.created_at).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" });
  const eventNames: Record<string, string> = {
    page_view: "Посещение сайта",
    click: "Нажатие",
    field_change: "Изменение поля формы",
    form_submit: "Отправка формы",
    navigation: "Переход по разделу",
    page_exit: "Выход со страницы",
    booking_step: "Шаг бронирования",
    booking_created: "Бронирование создано",
    payment_started: "Переход к оплате",
  };
  const elementDetails = [
    metadata.target_tag ? `Тег: <code>${escapeHtml(metadata.target_tag)}</code>` : "",
    metadata.target_id ? `ID: <code>${escapeHtml(metadata.target_id)}</code>` : "",
    metadata.input_type ? `Тип поля: ${escapeHtml(metadata.input_type)}` : "",
  ].filter(Boolean);
  const details = [
    "<b>👑 CROWN BILLIARDS</b>",
    "<b>НОВОЕ СОБЫТИЕ НА САЙТЕ</b>",
    "━━━━━━━━━━━━━━━━━━",
    "<b>⚡ ДЕЙСТВИЕ</b>",
    `<b>${escapeHtml(eventNames[eventType] ?? eventType)}</b>`,
    label ? `Объект: ${escapeHtml(label)}` : "",
    ...elementDetails,
    "",
    "<b>📍 СТРАНИЦА И ВРЕМЯ</b>",
    `Страница: <code>${escapeHtml(pagePath)}</code>`,
    `Время: ${escapeHtml(time)} (МСК)`,
    referrer ? `Источник: ${escapeHtml(referrer)}` : "",
    "",
    "<b>📱 УСТРОЙСТВО ПОСЕТИТЕЛЯ</b>",
    `Устройство: ${escapeHtml(device)}`,
    `Операционная система: ${escapeHtml(os)}`,
    `Браузер: ${escapeHtml(browser)}`,
    `Размер экрана: ${escapeHtml(metadata.screen || metadata.viewport || "не определён")}`,
    ...(eventType === "booking_step" || eventType === "booking_created" || eventType === "payment_started" ? [
      "",
      "<b>🎱 ДАННЫЕ БРОНИРОВАНИЯ</b>",
      metadata.booking_step ? `Этап: ${escapeHtml(metadata.booking_step)}` : "",
      metadata.room_name ? `Зал: ${escapeHtml(metadata.room_name)}` : "",
      metadata.booking_date ? `Дата: ${escapeHtml(metadata.booking_date)}` : "",
      metadata.start_time ? `Начало: ${escapeHtml(metadata.start_time)}` : "",
      metadata.duration_minutes !== null ? `Продолжительность: ${metadata.duration_minutes} мин.` : "",
      metadata.services ? `Дополнительные услуги: ${escapeHtml(metadata.services)}` : "",
      metadata.total_amount !== null ? `<b>Полная стоимость: ${metadata.total_amount.toLocaleString("ru-RU")} ₽</b>` : "Полная стоимость: ещё не рассчитана",
      metadata.deposit_amount !== null ? `Предоплата: ${metadata.deposit_amount.toLocaleString("ru-RU")} ₽` : "",
      metadata.remaining_amount !== null ? `Остаток: ${metadata.remaining_amount.toLocaleString("ru-RU")} ₽` : "",
    ].filter(Boolean) : []),
    "",
    `Посетитель: <code>${escapeHtml(visitorId.slice(0, 8))}</code>`,
    "<i>IP-адрес не собирается приложением</i>",
  ].filter(Boolean).join("\\n");
  await notifyAdmins(db, details);

  return json(202, { accepted: true, event_id: saved.id }, headers);
});
