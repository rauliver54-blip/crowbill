import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
  const ownerId = Deno.env.get("OWNER_TELEGRAM_ID");

  if (!supabaseUrl || !serviceRoleKey || !botToken || !ownerId) {
    console.error("Booking reminder function is not configured");
    return json(500, { error: "Not configured" });
  }
  if (req.headers.get("apikey") !== serviceRoleKey) {
    return json(401, { error: "Unauthorized" });
  }

  const db = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: bookings, error } = await db.rpc("claim_upcoming_booking_reminders");
  if (error) {
    console.error("Could not claim booking reminders", error.code);
    return json(503, { error: "Could not load reminders" });
  }

  const { data: timezoneRow } = await db.from("club_settings")
    .select("value").eq("key", "timezone").maybeSingle();
  const timezone = String(timezoneRow?.value?.timezone ?? "Europe/Moscow");
  let sent = 0;
  let failed = 0;

  await Promise.all((bookings ?? []).map(async (booking: any) => {
    try {
      const when = new Date(booking.starts_at).toLocaleString("ru-RU", { timeZone: timezone });
    const text = [
      "CROWN BILLIARDS · Скорое посещение",
      `Бронь: ${booking.public_code}`,
      `Зал: ${booking.room_name ?? "не найден"}`,
      `Клиент: ${booking.customer_name}`,
      `Телефон: ${booking.customer_phone}`,
      `Начало: ${when}`,
      `Длительность: ${booking.duration_minutes} мин.`,
      "До начала осталось не более часа.",
    ].join("\n");

      const response = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: ownerId,
          text,
          reply_markup: {
            inline_keyboard: [[{
              text: "Открыть бронирования",
              url: "https://t.me/Crowbiladmbot",
            }]],
          },
        }),
        signal: AbortSignal.timeout(5000),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.ok !== true) {
        failed++;
        await db.from("bookings").update({ reminder_claimed_at: null }).eq("id", booking.booking_id);
        console.error("Booking reminder delivery failed", response.status);
      } else {
        const { error: markError } = await db.from("bookings").update({ reminder_sent_at: new Date().toISOString(), reminder_claimed_at: null }).eq("id", booking.booking_id);
        if (markError) { failed++; console.error("Could not mark booking reminder sent", markError.code); }
        else sent++;
      }
    } catch (notifyError) {
      failed++;
      await db.from("bookings").update({ reminder_claimed_at: null }).eq("id", booking.booking_id);
      console.error("Booking reminder delivery failed", notifyError instanceof Error ? notifyError.name : "unknown");
    }
  }));

  return json(200, { claimed: (bookings ?? []).length, sent, failed });
});
