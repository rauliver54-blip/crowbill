import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const allowedOrigins = new Set(["https://crown-billiards.top", "https://www.crown-billiards.top", "http://localhost:5173"]);
const headersFor = (origin: string | null) => ({
  "Access-Control-Allow-Origin": origin && allowedOrigins.has(origin) ? origin : "https://crown-billiards.top",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
});
Deno.serve(async (req) => {
  const headers = headersFor(req.headers.get("origin"));
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405, headers });
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return new Response(JSON.stringify({ error: "Not configured" }), { status: 500, headers });
  let body: any;
  try { body = await req.json(); } catch { return new Response(JSON.stringify({ error: "Invalid JSON" }), { status: 400, headers }); }
  if (typeof body.booking_code !== "string" || typeof body.payment_method_id !== "string" ||
      !/^[A-F0-9]{8,16}$/i.test(body.booking_code.trim()) ||
      !/^[0-9a-f-]{36}$/i.test(body.payment_method_id)) {
    return new Response(JSON.stringify({ error: "Invalid booking code or payment method" }), { status: 400, headers });
  }
  const db = createClient(url, key, { auth: { persistSession: false } });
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
  return new Response(JSON.stringify({ booking_code: row?.booking_code, payment_status: "submitted" }), { status: 200, headers });
});
