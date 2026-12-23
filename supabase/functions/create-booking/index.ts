import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://crown-billiards.top",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Missing Supabase server environment variables");
    return json(500, { error: "Booking service is not configured" });
  }

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return json(400, { error: "Invalid JSON body" });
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
    return json(400, { error: "Missing or invalid booking fields" });
  }

  if (name.trim().length < 2 || name.trim().length > 120 ||
      phone.trim().length < 5 || phone.trim().length > 40 ||
      services.length > 30) {
    return json(400, { error: "Booking fields are outside allowed limits" });
  }

  const start = new Date(startsAt);
  if (!Number.isFinite(start.getTime())) {
    return json(400, { error: "Invalid booking date" });
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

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
      return json(409, { error: "This time slot is no longer available. Please choose another time." });
    }
    if (error.code === "P0002") return json(409, { error: "The selected room or service is unavailable." });
    if (error.code === "22023") return json(400, { error: error.message });
    console.error("create_booking failed", { code: error.code, message: error.message });
    return json(500, { error: "Could not create booking" });
  }

  const booking = Array.isArray(data) ? data[0] : data;
  return json(201, {
    booking_id: booking.booking_id,
    booking_code: booking.booking_code,
    total_amount: booking.total_amount,
    deposit_amount: booking.deposit_amount,
    hold_expires_at: booking.hold_expires_at,
    status: "pending_payment",
  });
});
