import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const allowedOrigins = new Set(["https://crown-billiards.top", "https://www.crown-billiards.top", "http://localhost:5173"]);
const headersFor = (origin: string | null) => ({
  "Access-Control-Allow-Origin": origin && allowedOrigins.has(origin) ? origin : "https://crown-billiards.top",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
});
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
async function checkRateLimit(db: any, req: Request) {
  const { data, error } = await db.rpc("consume_api_rate_limit", {
    p_bucket: "submit-payment", p_identity: clientIdentity(req),
    p_limit: 5, p_window_seconds: 600,
  });
  if (error) {
    console.error("Payment rate limit check failed", error.code);
    return null;
  }
  return data === true;
}

Deno.serve(async (req) => {
  const headers = headersFor(req.headers.get("origin"));
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405, headers });
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return new Response(JSON.stringify({ error: "Not configured" }), { status: 500, headers });
  const db = createClient(url, key, { auth: { persistSession: false } });
  const allowed = await checkRateLimit(db, req);
  if (allowed === null) return new Response(JSON.stringify({ error: "Payment service is temporarily unavailable" }), { status: 503, headers });
  if (!allowed) return new Response(JSON.stringify({ error: "Too many payment submissions. Please wait a few minutes." }), { status: 429, headers: { ...headers, "Retry-After": "600" } });
  const parsed = await readJsonLimited(req, 4000);
  if ("error" in parsed) {
    const tooLarge = parsed.error === "too_large";
    return new Response(JSON.stringify({ error: tooLarge ? "Request is too large" : "Invalid JSON" }), {
      status: tooLarge ? 413 : 400, headers,
    });
  }
  const body = parsed.value;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), { status: 400, headers });
  }
  if (typeof body.booking_code !== "string" || typeof body.payment_method_id !== "string" ||
      !/^[A-F0-9]{8,16}$/i.test(body.booking_code.trim()) ||
      !/^[0-9a-f-]{36}$/i.test(body.payment_method_id)) {
    return new Response(JSON.stringify({ error: "Invalid booking code or payment method" }), { status: 400, headers });
  }
  const { data, error } = await db.rpc("submit_booking_payment", {
    p_booking_code: body.booking_code.trim(),
    p_payment_method_id: body.payment_method_id,
  });
  if (error) {
    const status = error.code === "P0002" ? 404 : error.code === "22023" ? 409 : 500;
    if (status === 500) console.error("Payment submission failed", error.code);
    return new Response(JSON.stringify({ error: status === 500 ? "Could not submit payment" : error.message }), { status, headers });
  }
  const row = Array.isArray(data) ? data[0] : data;
  const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
  const ownerId = Deno.env.get("OWNER_TELEGRAM_ID");
  if (botToken && ownerId && row?.booking_code) {
    try {
      const notification = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: ownerId,
          text: `CROWN BILLIARDS\nПоступила заявка на проверку оплаты.\nБронь: ${row.booking_code}\nОткройте раздел «Бронирования» в панели и подтвердите поступление средств или отклоните заявку.`,
          reply_markup: { inline_keyboard: [[{ text: "Открыть панель управления", url: "https://t.me/Crowbiladmbot" }]] },
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (!notification.ok) console.error("Payment Telegram notification failed", notification.status);
    } catch (notifyError) {
      console.error("Telegram notification failed", notifyError instanceof Error ? notifyError.name : "unknown");
    }
  }
  return new Response(JSON.stringify({ booking_code: row?.booking_code, payment_status: "submitted" }), { status: 200, headers });
});
