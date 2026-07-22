import { bridgeFetch, requireAaClaudeOwner } from "@/lib/aaclaude/server";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function bridgePath(request: NextRequest, params: { path: string[] }) {
  const allowed = params.path.every((part) => /^[A-Za-z0-9_\-]+$/.test(part));
  if (!allowed) return null;
  const query = request.nextUrl.search;
  return `/claude/${params.path.join("/")}${query}`;
}

async function proxy(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const authError = await requireAaClaudeOwner();
  if (authError) return authError;
  const params = await context.params;
  const path = bridgePath(request, params);
  if (!path) return NextResponse.json({ error: "Invalid bridge path" }, { status: 400 });
  try {
    const hasBody = request.method !== "GET" && request.method !== "HEAD";
    const upstream = await bridgeFetch(path, {
      method: request.method,
      headers: hasBody ? { "content-type": request.headers.get("content-type") || "application/json" } : undefined,
      body: hasBody ? await request.text() : undefined,
    });
    const headers = new Headers();
    const type = upstream.headers.get("content-type");
    if (type) headers.set("content-type", type);
    headers.set("cache-control", "no-store");
    if (type?.includes("text/event-stream")) {
      headers.set("x-accel-buffering", "no");
      headers.set("connection", "keep-alive");
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Bridge unreachable";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

export const GET = proxy;
export const POST = proxy;
export const DELETE = proxy;
