import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

function headersFor() {
  // Public booking submission does not use cookie credentials.
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-api-version, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Content-Type": "application/json",
  };
}

function json(status: number, body: unknown, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), { status, headers });
}

async function readJsonLimited(req: Request, maxBytes: number): Promise<{ value: any } | { error: "too_large" | "invalid" }> {
  const reader = req.body?.getReader();
  if (!reader) return { error: "invalid" };
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { error: "too_large" };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { value: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { error: "invalid" };
  }
}

function clientIdentity(req: Request) {
  // The final address in a forwarded chain is the address added by the nearest trusted proxy.
  const forwarded = req.headers.get("x-forwarded-for")?.split(",").map((value) => value.trim()).filter(Boolean).at(-1);
  return req.headers.get("cf-connecting-ip")?.trim()
    || req.headers.get("x-real-ip")?.trim()
    || forwarded
    || "unknown";
}

async function checkRateLimit(db: any, req: Request, bucket: string, limit: number, seconds: number) {
  const { data, error } = await db.rpc("consume_api_rate_limit", {
    p_bucket: bucket,
    p_identity: clientIdentity(req),
    p_limit: limit,
    p_window_seconds: seconds,
  });
  if (error) {
    console.error("Rate limit check failed", error.code);
    return null;
  }
  return data === true;
}

Deno.serve(async (req) => {
  const corsHeaders = headersFor();
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "Method not allowed" }, corsHeaders);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Missing Supabase server environment variables");
    return json(500, { error: "Booking service is not configured" }, corsHeaders);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const allowed = await checkRateLimit(supabase, req, "create-booking", 5, 600);
  if (allowed === null) return json(503, { error: "Booking service is temporarily unavailable. Please retry." }, corsHeaders);
  if (!allowed) return json(429, { error: "Too many booking attempts. Please wait a few minutes." }, { ...corsHeaders, "Retry-After": "600" });

  const parsed = await readJsonLimited(req, 16000);
  if ("error" in parsed) {
    return parsed.error === "too_large"
      ? json(413, { error: "Request is too large" }, corsHeaders)
      : json(400, { error: "Invalid JSON body" }, corsHeaders);
  }
  const payload = parsed.value as Record<string, unknown>;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return json(400, { error: "Invalid JSON body" }, corsHeaders);
  }

  const roomId = payload.room_id;
  const startsAt = payload.starts_at;
  const duration = payload.duration_minutes;
  const name = payload.customer_name;
  const phone = payload.customer_phone;
  const services = payload.services ?? [];
  if (typeof roomId !== "string" ||
      typeof startsAt !== "string" ||
      typeof duration !== "number" ||
      typeof name !== "string" ||
      typeof phone !== "string" ||
      !Array.isArray(services)) {
    return json(400, { error: "Missing or invalid booking fields" }, corsHeaders);
  }

  if (name.trim().length < 2 || name.trim().length > 120 ||
      phone.trim().length < 5 || phone.trim().length > 40 ||
      services.length > 30) {
    return json(400, { error: "Booking fields are outside allowed limits" }, corsHeaders);
  }

  const start = new Date(startsAt);
  if (!Number.isFinite(start.getTime())) {
    return json(400, { error: "Invalid booking date" }, corsHeaders);
  }

  const { data, error } = await supabase.rpc("create_booking", {
    p_room_id: roomId,
    p_starts_at: start.toISOString(),
    p_duration_minutes: duration,
    p_customer_name: name.trim(),
    p_customer_phone: phone.trim(),
    p_customer_telegram: typeof payload.customer_telegram === "string"
      ? payload.customer_telegram.slice(0, 80)
      : null,
    p_customer_note: typeof payload.customer_note === "string"
      ? payload.customer_note.slice(0, 1000)
      : "",
    p_services: services,
  });

  if (error) {
    if (error.code === "23P01" || error.message.includes("no longer available")) {
      return json(409, { error: "This time slot is no longer available. Please choose another time." }, corsHeaders);
    }
    if (error.code === "P0002") return json(409, { error: "The selected room or service is unavailable." }, corsHeaders);
    if (error.code === "22023") return json(400, { error: error.message }, corsHeaders);
    const diagnosticId = crypto.randomUUID();
    console.error("create_booking failed", {
      diagnosticId,
      code: error.code,
      message: error.message,
      details: error.details,
      hint: error.hint,
    });
    // Temporary, structured database diagnostics to identify production schema/RPC failures.
    // No credentials or customer data are included in this response.
    return json(500, {
      error: "Could not create booking",
      diagnostic_id: diagnosticId,
      database_error: {
        code: error.code ?? null,
        message: error.message ?? null,
        details: error.details ?? null,
        hint: error.hint ?? null,
      },
    }, corsHeaders);
  }

  const booking = Array.isArray(data) ? data[0] : data;
  const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
  const ownerId = Deno.env.get("OWNER_TELEGRAM_ID");
  if (botToken && ownerId) {
    try {
      const [{data:room},{data:timezoneRow},{data:bookingServices}] = await Promise.all([
        supabase.from("rooms").select("name").eq("id",roomId).maybeSingle(),
        supabase.from("club_settings").select("value").eq("key","timezone").maybeSingle(),
        supabase.from("booking_services").select("service_name,quantity,line_total").eq("booking_id",booking.booking_id),
      ]);
      const timezone = String(timezoneRow?.value?.timezone ?? "Europe/Moscow");
      const when = start.toLocaleString("ru-RU",{timeZone:timezone});
      const money = (value: unknown) => `${Number(value ?? 0).toLocaleString("ru-RU", { maximumFractionDigits: 2 })} ₽`;
      const { data: bookingCost } = await supabase.from("bookings")
        .select("room_price,property_deposit_amount")
        .eq("id", booking.booking_id).maybeSingle();
      const message = [
        "🎱 <b>CROWN BILLIARDS · Новая бронь</b>",
        "",
        `🔖 Код брони: <b>${booking.booking_code}</b>`,
        `🏠 Зал: ${room?.name ?? roomId}`,
        `👤 Клиент: ${name.trim()}`,
        `📞 Телефон: ${phone.trim()}`,
        `📅 Дата и время: ${when}`,
        `⏱ Длительность: ${duration} мин.`,
        "",
        "<b>Состав полной стоимости:</b>",
        `🎱 Аренда зала: ${money(bookingCost?.room_price)}`,
        ...(bookingServices?.length ? bookingServices.map((item: any) => `• ${item.service_name} × ${item.quantity}: ${money(item.line_total)}`) : []),
        `🛡 Возвратный залог за имущество: ${money(bookingCost?.property_deposit_amount ?? 2000)}`,
        "↩️ Залог возвращается полностью по окончании бронирования комнаты после проверки имущества.",
        `🧾 <b>Полная стоимость: ${money(booking.total_amount)}</b>`,
        "",
        `💵 <b>Предоплата 70%: ${money(booking.deposit_amount)}</b>`,
        `⏳ Остаток к оплате в клубе: ${money(Number(booking.total_amount) - Number(booking.deposit_amount))}`,
        `📝 Комментарий: ${String(payload.customer_note ?? "").trim() || "—"}`,
        "🟡 Статус: ожидает предоплату.",
      ].filter(Boolean).join("\n");
      const notification = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`,{
        method:"POST",
        headers:{"content-type":"application/json"},
        body:JSON.stringify({
          chat_id:ownerId,
          text:message,
          parse_mode:"HTML",
          reply_markup:{inline_keyboard:[[{text:"Открыть панель управления",url:"https://t.me/Crowbiladmbot"}]]},
        }),
        signal: AbortSignal.timeout(5000),
      });
      if(!notification.ok) console.error("Booking notification failed",notification.status);
    } catch (notifyError) {
      console.error("Booking notification failed",notifyError);
    }
  }
  return json(201, {
    booking_id: booking.booking_id,
    booking_code: booking.booking_code,
    total_amount: booking.total_amount,
    deposit_amount: booking.deposit_amount,
    hold_expires_at: booking.hold_expires_at,
    status: "pending_payment",
  }, corsHeaders);
});
