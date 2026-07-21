/**
 * Global SSE hub — mirrors OpenCode's GET /event: every connected client
 * (lahaut-ui, the Telegram bridge's long-lived listener) receives every
 * event as `data: <json>\n\n`. OpenCode has no per-session subscription
 * filtering on this endpoint, so neither do we.
 */
import type { Event } from "./types";

type Listener = (event: Event) => void;

const listeners = new Set<Listener>();

export function publish(event: Event): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      /* a dead listener shouldn't break the others */
    }
  }
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function sseStream(): Response {
  let unsubscribe: () => void = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      const send = (event: Event) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          /* controller closed mid-flight */
        }
      };
      unsubscribe = subscribe(send);
      // keepalive comment every 15s so proxies (nginx proxy_read_timeout) don't
      // treat a quiet session as a dead connection
      const keepalive = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(`: ping\n\n`));
        } catch {
          clearInterval(keepalive);
        }
      }, 15_000);
      (controller as any)._keepalive = keepalive;
    },
    cancel() {
      unsubscribe();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}
