import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const allowedOrigins = new Set(["https://crown-billiards.top", "https://www.crown-billiards.top", "http://localhost:5173"]);
function headersFor(origin: string | null) {
  return {
    "Access-Control-Allow-Origin": origin && allowedOrigins.has(origin) ? origin : "https://crown-billiards.top",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
  };
}
function json(status: number, body: unknown, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), { status, headers });
}

Deno.serve(async (req) => {
  const cors = headersFor(req.headers.get("origin"));
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json(405, { error: "Method not allowed" }, cors);

  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return json(500, { error: "Availability service is not configured" }, cors);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json(400, { error: "Invalid JSON body" }, cors); }

  const roomId = body.room_id;
  const date = body.local_date;
  const duration = body.duration_minutes;
  if (typeof roomId !== "string" || !/^[0-9a-f-]{36}$/i.test(roomId) ||
      typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      typeof duration !== "number" || !Number.isInteger(duration)) {
    return json(400, { error: "Invalid availability request" }, cors);
  }

  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await db.rpc("get_room_availability", {
    p_room_id: roomId, p_local_date: date, p_duration_minutes: duration,
  });
  if (error) {
    if (error.code === "P0002") return json(404, { error: "Room not found" }, cors);
    if (error.code === "22023") return json(400, { error: error.message }, cors);
    console.error("get_room_availability failed", { code: error.code, message: error.message });
    return json(500, { error: "Could not load available times. Check club schedule and timezone." }, cors);
  }
  return json(200, { slots: data ?? [] }, cors);
});
