import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
function hexBytes(value: string): Uint8Array | null {
  if (!/^[0-9a-f]{64}$/i.test(value)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) bytes[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}
async function hmacHex(secret: string, raw: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  // Copy into a definite ArrayBuffer to satisfy the WebCrypto BufferSource type.
  const signingData = new ArrayBuffer(raw.byteLength);
  new Uint8Array(signingData).set(raw);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, signingData));
}
function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return reply(405, { error: "Method not allowed" });
  const secret = Deno.env.get("BETAPAY_WEBHOOK_SECRET");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!secret || !supabaseUrl || !serviceKey) return reply(503, { error: "Webhook is not configured" });

  const raw = new Uint8Array(await req.arrayBuffer());
  if (raw.length === 0 || raw.length > 64 * 1024) return reply(400, { error: "Invalid body size" });
  const signature = req.headers.get("X-Betapay-Signature") ?? "";
  const match = /^sha256=([0-9a-f]{64})$/i.exec(signature);
  if (!match) return reply(400, { error: "Missing or malformed signature" });
  const received = hexBytes(match[1]);
  const expected = await hmacHex(secret, raw);
  if (!received || !constantTimeEqual(received, expected)) return reply(401, { error: "Invalid signature" });

  let payload: any;
  try { payload = JSON.parse(new TextDecoder().decode(raw)); }
  catch { return reply(400, { error: "Invalid JSON" }); }

  const event = String(payload?.event ?? "");
  const headerEvent = req.headers.get("X-Betapay-Event");
  if (!["payment.success", "payment.failed", "qr.ready"].includes(event) || (headerEvent && headerEvent !== event)) {
    return reply(400, { error: "Unsupported or inconsistent event" });
  }
  if (event === "qr.ready") return reply(200, { ok: true, ignored: true });
  const data = payload?.data;
  if (!data || typeof data.public_id !== "string" || typeof data.order_id !== "string" ||
      typeof data.amount !== "number" || typeof data.currency !== "string" || typeof data.status !== "string") {
    return reply(400, { error: "Incomplete payment event" });
  }

  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  const { data: processed, error } = await db.rpc("process_bpay_webhook", {
    p_event: event,
    p_public_id: data.public_id,
    p_order_id: data.order_id,
    p_amount: data.amount,
    p_currency: data.currency,
    p_status: data.status,
    p_qr_url: typeof data.qr_url === "string" ? data.qr_url : null,
    p_payload: payload,
  });
  if (error) {
    console.error("B PAY webhook rejected", error.code, error.message);
    return reply(error.code === "P0002" ? 404 : 409, { error: "Payment event did not match a pending CROWN BILLIARDS payment" });
  }
  const row = Array.isArray(processed) ? processed[0] : processed;

  if (row?.payment_outcome === "paid_after_hold_expired_review_required") {
    const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
    const ownerId = Deno.env.get("OWNER_TELEGRAM_ID");
    if (botToken && ownerId) {
      try {
        await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ chat_id: ownerId, text: `CROWN BILLIARDS · Требуется проверка оплаты\nБронь: ${row.booking_code}\nB PAY сообщил об успешной оплате после истечения удержания слота. Проверьте платёж и доступность времени вручную.` }),
          signal: AbortSignal.timeout(5000),
        });
      } catch { /* webhook acknowledgement must not depend on Telegram */ }
    }
  }
  return reply(200, { ok: true, duplicate: row?.duplicate === true });
});
