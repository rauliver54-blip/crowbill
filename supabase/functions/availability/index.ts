import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const allowedOrigins = new Set(["https://crown-billiards.top", "https://www.crown-billiards.top", "http://localhost:5173"]);
function headersFor(origin: string | null, requestedHeaders: string | null = null) {
  const safeOrigin = origin && allowedOrigins.has(origin) ? origin : "https://crown-billiards.top";
  const safeHeaders = "authorization, x-client-info, apikey, content-type, x-supabase-api-version, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version";
  return {
    "Access-Control-Allow-Origin": safeOrigin,
    "Access-Control-Allow-Headers": requestedHeaders || safeHeaders,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin, Access-Control-Request-Headers",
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
  const requestId = crypto.randomUUID();
  const origin = req.headers.get("origin");
  const cors = headersFor(origin, req.headers.get("access-control-request-headers"));
  console.log("availability request", { requestId, method: req.method, origin, url: new URL(req.url).pathname });
  try {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "GET" && req.method !== "POST") {
    return json(405, { error: "Method not allowed", request_id: requestId, received_method: req.method }, cors);
  }

  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return json(500, { error: "Availability service is not configured" }, cors);

  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const allowed = await checkRateLimit(db, req, "availability", 60, 60);
  if (allowed === null) return json(503, { error: "Availability service is temporarily unavailable." }, cors);
  if (!allowed) return json(429, { error: "Too many availability requests. Please wait a moment." }, { ...cors, "Retry-After": "60" });

  let body: Record<string, unknown>;
  if (req.method === "GET") {
    const query = new URL(req.url).searchParams;
    body = {
      room_id: query.get("room_id"),
      local_date: query.get("local_date"),
      duration_minutes: query.has("duration_minutes") ? Number(query.get("duration_minutes")) : null,
    };
  } else {
    const parsed = await readJsonLimited(req, 4000);
    if ("error" in parsed) {
      return parsed.error === "too_large"
        ? json(413, { error: "Request is too large" }, cors)
        : json(400, { error: "Invalid JSON body" }, cors);
    }
    if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
      return json(400, { error: "Invalid JSON body" }, cors);
    }
    body = parsed.value as Record<string, unknown>;
  }

  const roomId = body.room_id;
  const date = body.local_date;
  const duration = body.duration_minutes;
  if (typeof roomId !== "string" || !/^[0-9a-f-]{36}$/i.test(roomId) ||
      typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      typeof duration !== "number" || !Number.isInteger(duration)) {
    return json(400, {
      error: "Invalid availability request",
      request_id: requestId,
      received_method: req.method,
      received_parameters: {
        room_id: typeof roomId === "string" ? "present" : "missing or invalid",
        local_date: typeof date === "string" ? date : "missing or invalid",
        duration_minutes: typeof duration === "number" ? duration : "missing or invalid",
      },
    }, cors);
  }

  const { data, error } = await db.rpc("get_room_availability", {
    p_room_id: roomId, p_local_date: date, p_duration_minutes: duration,
  });
  if (error) {
    if (error.code === "P0002") return json(404, { error: "Room not found" }, cors);
    if (error.code === "22023") return json(400, { error: error.message }, cors);
    console.error("get_room_availability failed", { code: error.code, message: error.message });
    return json(500, { error: "Could not load available times. Check club schedule and timezone." }, cors);
  }
  console.log("availability success", { requestId, slotCount: Array.isArray(data) ? data.length : null });
  return json(200, { slots: data ?? [] }, cors);
  } catch (error) {
    console.error("availability unhandled error", {
      requestId,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    return json(500, { error: "Availability request failed", request_id: requestId }, cors);
  }
});
