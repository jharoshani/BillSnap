// BillSnap — One-Time Recovery Code Edge Function (Supabase Free Tier)
// Deploy: supabase functions deploy recovery-code
// Secrets are auto-injected by Supabase (SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_PATTERN = /^REC[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{12}$/;

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" }
  });
}

function generateRecoveryCode() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
  return `REC-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

function normalizeCode(code: string) {
  return String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function normalizeUsername(username: string) {
  return String(username || "").trim().toLowerCase();
}

async function sha256Hex(input: string) {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

  if (!supabaseUrl || !serviceRoleKey || !anonKey) {
    return json({ error: "Server configuration missing" }, 500);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  let payload: Record<string, string> = {};
  try {
    payload = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const action = payload.action;

  // Action 1: Issue or rotate a recovery code for the currently signed-in user
  if (action === "issue") {
    const authHeader = req.headers.get("Authorization") ?? "";
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data: userData, error: userErr } = await userClient.auth.getUser();
    if (userErr || !userData?.user) {
      return json({ error: "Authentication required" }, 401);
    }
    const accountEmail = userData.user.email?.toLowerCase() ?? "";
    if (
      !accountEmail.endsWith("@usernames.billsnap.app") &&
      !accountEmail.endsWith("@billsnap.app")
    ) {
      return json({ error: "Recovery codes are only available for Username accounts." }, 403);
    }

    const code = generateRecoveryCode();
    const salt = crypto.randomUUID();
    const hash = await sha256Hex(`${salt}:${normalizeCode(code)}`);

    const { error: upsertErr } = await admin.from("recovery_codes").upsert(
      {
        user_id: userData.user.id,
        code_salt: salt,
        code_hash: hash,
        failed_attempts: 0,
        locked_until: null,
        rotated_at: new Date().toISOString()
      },
      { onConflict: "user_id" }
    );
    if (upsertErr) {
      return json({ error: "Could not store recovery code" }, 500);
    }
    return json({ recoveryCode: code });
  }

  // Action 2: Reset password using username + one-time recovery code (rotates code immediately)
  if (action === "reset") {
    const username = normalizeUsername(payload.username);
    const recoveryCode = normalizeCode(payload.recoveryCode);
    const newPassword = String(payload.newPassword || "");

    if (
      !/^[a-z0-9._/-]{3,32}$/.test(username) ||
      !CODE_PATTERN.test(recoveryCode) ||
      newPassword.length < 6 ||
      newPassword.length > 128
    ) {
      return json({ error: "Invalid username, recovery code, or password." }, 400);
    }

    const { data: profile, error: profErr } = await admin
      .from("profiles")
      .select("id")
      .eq("username", username)
      .maybeSingle();

    if (profErr || !profile) {
      return json({ error: "Invalid username or recovery code." }, 400);
    }

    const { data: stored, error: storedErr } = await admin
      .from("recovery_codes")
      .select("code_salt, code_hash")
      .eq("user_id", profile.id)
      .maybeSingle();

    if (storedErr || !stored) {
      return json({ error: "Invalid username or recovery code." }, 400);
    }

    const candidateHash = await sha256Hex(`${stored.code_salt}:${recoveryCode}`);
    const { data: consumedUserId, error: consumeErr } = await admin.rpc(
      "consume_username_recovery_code",
      { p_username: username, p_candidate_hash: candidateHash }
    );
    if (consumeErr) {
      return json({ error: "Could not validate recovery code. Try again later." }, 500);
    }
    if (consumedUserId !== profile.id) {
      return json({ error: "Invalid username or recovery code." }, 400);
    }

    const { error: pwErr } = await admin.auth.admin.updateUserById(profile.id, {
      password: newPassword
    });
    if (pwErr) {
      return json({ error: pwErr.message || "Could not update password." }, 500);
    }

    // Rotate immediately so the used recovery code can never be reused
    const nextCode = generateRecoveryCode();
    const nextSalt = crypto.randomUUID();
    const nextHash = await sha256Hex(`${nextSalt}:${normalizeCode(nextCode)}`);

    const { error: rotateErr } = await admin.from("recovery_codes").upsert(
      {
        user_id: profile.id,
        code_salt: nextSalt,
        code_hash: nextHash,
        failed_attempts: 0,
        locked_until: null,
        rotated_at: new Date().toISOString()
      },
      { onConflict: "user_id" }
    );

    if (rotateErr) {
      return json({
        passwordReset: true,
        recoveryCodeUnavailable: true
      });
    }

    return json({ passwordReset: true, recoveryCode: nextCode });
  }

  return json({ error: "Unsupported action" }, 400);
});
