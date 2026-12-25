import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-api-version, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
  "Content-Type": "application/json",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: cors });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const apiKey = Deno.env.get("BETAPAY_API_KEY");
  if (!supabaseUrl || !serviceKey || !apiKey) {
    return json(503, { error: "B PAY is not configured on the server" });
  }
  let body: any;
  try { body = await req.json(); } catch { return json(400, { error: "Invalid JSON" }); }
  if (!body || typeof body.booking_code !== "string" || !/^[A-F0-9]{8,16}$/i.test(body.booking_code.trim())) {
    return json(400, { error: "Invalid booking code" });
  }

  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  const forwarded = req.headers.get("x-forwarded-for")?.split(",").map((value) => value.trim()).filter(Boolean).at(-1);
  const identity = req.headers.get("cf-connecting-ip")?.trim() || req.headers.get("x-real-ip")?.trim() || forwarded || "unknown";
  const { data: rateAllowed, error: rateError } = await db.rpc("consume_api_rate_limit", {
    p_bucket: "create-bpay-payment", p_identity: identity, p_limit: 5, p_window_seconds: 600,
  });
  if (rateError) return json(503, { error: "Payment service is temporarily unavailable" });
  if (rateAllowed !== true) return new Response(JSON.stringify({ error: "Слишком много попыток оплаты. Подождите несколько минут." }), {
    status: 429, headers: { ...cors, "Retry-After": "600" },
  });
  const { data: prepared, error: prepareError } = await db.rpc("prepare_bpay_payment", {
    p_booking_code: body.booking_code.trim(),
  });
  if (prepareError) {
    const status = prepareError.code === "P0002" ? 404 : 409;
    return json(status, { error: prepareError.message });
  }
  const row = Array.isArray(prepared) ? prepared[0] : prepared;
  if (!row) return json(500, { error: "Could not prepare B PAY payment" });

  if (!row.should_create && row.payment_url && row.provider_public_id) {
    return json(200, { payment_url: row.payment_url, public_id: row.provider_public_id });
  }
  if (!row.should_create) return json(409, { error: "Payment creation state is incomplete. Contact the club administrator." });

  const apiUrl = "https://b-pay-provider.com/api/v1/payment/create";
  let response: Response;
  try {
    response = await fetch(apiUrl, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        amount: Number(row.amount),
        currency: "RUB",
        order_id: row.booking_code,
        description: `CROWN BILLIARDS · предоплата по брони ${row.booking_code}`,
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    console.error("B PAY create request failed", error instanceof Error ? error.name : "unknown");
    return json(502, { error: "Не удалось получить ответ B PAY. Платёж не следует создавать повторно автоматически; обратитесь к администратору для сверки." });
  }

  let result: any;
  try { result = await response.json(); } catch { result = null; }
  const payment = result?.payment;
  if (!response.ok || result?.ok !== true || !payment ||
      typeof payment.public_id !== "string" ||
      typeof payment.payment_url !== "string" ||
      !payment.payment_url.startsWith("https://") ||
      payment.order_id !== row.booking_code ||
      payment.currency !== "RUB" ||
      Number(payment.amount) !== Number(row.amount)) {
    console.error("B PAY create rejected or returned unexpected data", response.status, result?.error ?? "invalid response");
    return json(502, { error: "B PAY не подтвердил создание платежа. Проверьте настройки проекта и обратитесь к администратору." });
  }

  const { error: saveError } = await db.from("payments").update({
    provider: "bpay",
    provider_public_id: payment.public_id,
    provider_payment_url: payment.payment_url,
    provider_status: payment.status ?? "CREATED",
  }).eq("id", row.payment_id).eq("provider_status", "REQUESTING");
  if (saveError) {
    console.error("Could not persist B PAY payment identifiers", saveError.code);
    return json(500, { error: "Платёж создан, но не удалось сохранить его данные. Не повторяйте оплату; обратитесь к администратору." });
  }

  // Notify only for a newly created provider payment, after its identifiers are persisted.
  const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
  const ownerId = Deno.env.get("OWNER_TELEGRAM_ID");
  if (botToken && ownerId) {
    try {
      const { data: booking } = await db.from("bookings")
        .select("id,room_id,customer_name,customer_phone,starts_at,room_price,total_amount,deposit_amount,remaining_amount,property_deposit_amount")
        .eq("public_code", row.booking_code).maybeSingle();
      if (booking) {
        const [{ data: room }, { data: services }] = await Promise.all([
          db.from("rooms").select("name").eq("id", booking.room_id).maybeSingle(),
          db.from("booking_services").select("service_name,quantity,line_total").eq("booking_id", booking.id),
        ]);
        const esc = (value: unknown) => String(value ?? "—")
          .replaceAll("&", "&amp;").replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
        const money = (value: unknown) => `${Number(value ?? 0).toLocaleString("ru-RU", { maximumFractionDigits: 2 })} ₽`;
        const when = new Date(booking.starts_at).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" });
        const lines = [
          "💳 <b>Создана новая оплата · B PAY</b>",
          "",
          `🔖 Бронь: <b>${esc(row.booking_code)}</b>`,
          `🎱 Зал: ${esc(room?.name)}`,
          `👤 Клиент: ${esc(booking.customer_name)}`,
          `📞 Телефон: ${esc(booking.customer_phone)}`,
          `📅 Дата и время: ${esc(when)}`,
          "",
          "<b>Состав полной стоимости:</b>",
          `🎱 Аренда зала: ${money(booking.room_price)}`,
          ...(services ?? []).map((item: any) => `• ${esc(item.service_name)} × ${item.quantity}: ${money(item.line_total)}`),
          `🛡 Залог за имущество: ${money(booking.property_deposit_amount)}`,
          `🧾 <b>Полная стоимость: ${money(booking.total_amount)}</b>`,
          "",
          `💵 <b>К оплате сейчас: ${money(row.amount)}</b>`,
          `⏳ Остаток после предоплаты: ${money(booking.remaining_amount)}`,
          "🟡 Статус: ожидает оплаты клиента.",
        ];
        await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            chat_id: ownerId,
            text: lines.join("\n"),
            parse_mode: "HTML",
            disable_web_page_preview: true,
            reply_markup: { inline_keyboard: [
              [{ text: "💳 Открыть платёжную ссылку", url: payment.payment_url }],
              [{ text: "⚙️ Открыть бота", url: "https://t.me/Crowbiladmbot" }],
            ] },
          }),
          signal: AbortSignal.timeout(5000),
        });
      }
    } catch (notifyError) {
      console.error("B PAY creation notification failed", notifyError);
    }
  }

  return json(200, { payment_url: payment.payment_url, public_id: payment.public_id });
});
