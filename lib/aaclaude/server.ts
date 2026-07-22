import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";

function configuredUserMatches(user: { id: string; email?: string | null }) {
  const userId = process.env.AACLAUDE_ALLOWED_USER_ID?.trim();
  const email = process.env.AACLAUDE_ALLOWED_EMAIL?.trim().toLowerCase();
  // Access to a Mac with bypassed Claude permissions must never silently be
  // granted to every account in the agency app.
  if (!userId && !email) return "not_configured" as const;
  if (userId && user.id === userId) return true;
  if (email && user.email?.toLowerCase() === email) return true;
  return false;
}

export async function requireAaClaudeOwner(): Promise<NextResponse | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const allowed = configuredUserMatches(user);
  if (allowed === "not_configured") {
    return NextResponse.json({ error: "AACLAUDE_ALLOWED_USER_ID or AACLAUDE_ALLOWED_EMAIL must be configured." }, { status: 503 });
  }
  if (!allowed) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  return null;
}

function bridgeConfig() {
  const url = process.env.AACLAUDE_BRIDGE_URL?.trim() || "http://127.0.0.1:19998";
  const token = process.env.AACLAUDE_BRIDGE_TOKEN?.trim();
  if (!token) throw new Error("AACLAUDE_BRIDGE_TOKEN is not configured.");
  return { url: url.replace(/\/$/, ""), token };
}

export async function bridgeFetch(path: string, init: RequestInit = {}) {
  const { url, token } = bridgeConfig();
  return fetch(`${url}${path}`, {
    ...init,
    headers: { "x-bridge-token": token, ...(init.headers || {}) },
    cache: "no-store",
    signal: init.signal ?? AbortSignal.timeout(path === "/claude/events" ? 24 * 60 * 60_000 : 60_000),
  });
}
