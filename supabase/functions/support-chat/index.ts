import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const allowedOrigins = new Set(["https://crown-billiards.top", "https://www.crown-billiards.top", "http://localhost:5173"]);
const cors = (origin: string | null) => ({
  "Access-Control-Allow-Origin": origin && allowedOrigins.has(origin) ? origin : "https://crown-billiards.top",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-api-version",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
});
const json = (status: number, body: unknown, headers: Record<string,string>) =>
  new Response(JSON.stringify(body), { status, headers });

async function parseBody(req: Request) {
  const raw = await req.text();
  if (raw.length > 6000) return null;
  try { return JSON.parse(raw); } catch { return null; }
}
function identity(req: Request) {
  return req.headers.get("cf-connecting-ip")?.trim()
    || req.headers.get("x-real-ip")?.trim()
    || req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    || "unknown";
}
async function rateLimit(db: any, bucket: string, key: string, limit: number, seconds: number) {
  const { data, error } = await db.rpc("consume_api_rate_limit", {
    p_bucket: bucket, p_identity: key, p_limit: limit, p_window_seconds: seconds,
  });
  if (error) { console.error("Support rate limit failed", error.code); return null; }
  return data === true;
}
async function hashToken(token: string) {
  const bytes = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2,"0")).join("");
}
function escapeHtml(value: string) {
  return value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  const headers = cors(origin);
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return json(405, { error: "Method not allowed" }, headers);
  if (!origin || !allowedOrigins.has(origin)) return json(403, { error: "Origin not allowed" }, headers);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) return json(503, { error: "Support is temporarily unavailable" }, headers);
  const db = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const payload = await parseBody(req);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return json(400, { error: "Invalid request" }, headers);
  const action = payload.action;
  const token = payload.token;
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return json(400, { error: "Invalid support session" }, headers);
  const tokenHash = await hashToken(token);

  if (action === "start") {
    const allowed = await rateLimit(db, "support-start", identity(req), 8, 600);
    if (allowed === null) return json(503, { error: "Support is temporarily unavailable" }, headers);
    if (!allowed) return json(429, { error: "Please wait before starting another support session" }, headers);
    let { data: conversation, error } = await db.from("support_conversations")
      .select("id,status,last_message_at").eq("token_hash", tokenHash).maybeSingle();
    if (error) return json(500, { error: "Could not open support" }, headers);
    if (!conversation) {
      const created = await db.from("support_conversations").insert({ token_hash: tokenHash }).select("id,status,last_message_at").single();
      if (created.error || !created.data) return json(500, { error: "Could not start support chat" }, headers);
      conversation = created.data;
    }
    return json(200, { conversation_id: conversation.id, status: conversation.status, last_message_at: conversation.last_message_at }, headers);
  }

  const { data: conversation, error: lookupError } = await db.from("support_conversations")
    .select("id,status,last_message_at").eq("token_hash", tokenHash).maybeSingle();
  if (lookupError) return json(500, { error: "Could not access support chat" }, headers);
  if (!conversation) return json(404, { error: "Support session not found" }, headers);

  if (action === "send") {
    if (conversation.status !== "open") return json(409, { error: "This conversation is closed" }, headers);
    const body = typeof payload.body === "string" ? payload.body.trim() : "";
    if (body.length < 1 || body.length > 2000) return json(400, { error: "Message must contain 1–2000 characters" }, headers);
    const allowed = await rateLimit(db, "support-send", tokenHash, 8, 60);
    if (allowed === null) return json(503, { error: "Could not send message" }, headers);
    if (!allowed) return json(429, { error: "Too many messages. Please wait a moment." }, headers);
    const inserted = await db.from("support_messages").insert({ conversation_id: conversation.id, sender: "visitor", body }).select("id,created_at").single();
    if (inserted.error || !inserted.data) return json(500, { error: "Could not send message" }, headers);
    await db.from("support_conversations").update({ last_message_at: inserted.data.created_at, updated_at: inserted.data.created_at }).eq("id", conversation.id);

    const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
    const { data: admins } = await db.from("admin_users").select("telegram_user_id").eq("is_active", true);
    if (botToken && admins?.length) {
      const preview = body.length > 700 ? body.slice(0,697) + "…" : body;
      await Promise.all(admins.map(async (admin: any) => {
        try {
          const response = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              chat_id: admin.telegram_user_id,
              text: `<b>CROWN BILLIARDS · Новое обращение</b>\nДиалог: <code>${conversation.id}</code>\n\n${escapeHtml(preview)}`,
              parse_mode: "HTML",
              reply_markup: { inline_keyboard: [[{ text: "Открыть диалог", callback_data: `support:open:${conversation.id}` }]] },
              disable_web_page_preview: true,
            }),
            signal: AbortSignal.timeout(5000),
          });
          if (!response.ok) console.error("Support Telegram notification failed", response.status);
        } catch (error) { console.error("Support notification failed", error); }
      }));
    }
    return json(201, { id: inserted.data.id, created_at: inserted.data.created_at }, headers);
  }

  if (action === "poll") {
    const allowed = await rateLimit(db, "support-poll", tokenHash, 35, 60);
    if (allowed === null) return json(503, { error: "Could not refresh support chat" }, headers);
    if (!allowed) return json(429, { error: "Too many refreshes" }, headers);
    const since = typeof payload.since === "string" && Number.isFinite(Date.parse(payload.since)) ? payload.since : null;
    let query = db.from("support_messages").select("id,sender,body,created_at")
      .eq("conversation_id", conversation.id).order("created_at", { ascending: true }).limit(100);
    if (since) query = query.gt("created_at", since);
    const { data: messages, error } = await query;
    if (error) return json(500, { error: "Could not load messages" }, headers);
    return json(200, { status: conversation.status, messages: messages ?? [] }, headers);
  }

  return json(400, { error: "Unknown action" }, headers);
});
