/**
 * _browser.ts — pont vers le browser worker (VPS dédié Chrome + IP MOBILE 4G).
 *
 * Canal SÉPARÉ du Mac (_bridge.ts). Ici la sortie réseau se fait par l'IP mobile
 * 4G d'un téléphone Android (via un tunnel SOCKS), avec un Chrome furtif
 * (patchright, masque l'automatisation) et rotation d'IP sur captcha.
 *
 * L'agent n'a AUCUN accès au téléphone / au tunnel / aux clés : il ne fait
 * qu'appeler ce worker HTTP (authentifié) qui abstrait toute l'infra mobile.
 * Le VPS Lahaut atteint le worker via un tunnel SSH : BROWSER_WORKER_URL=
 * http://127.0.0.1:8095, auth header Authorization: Bearer BROWSER_WORKER_TOKEN.
 */

const WORKER_URL = (process.env.BROWSER_WORKER_URL || "http://127.0.0.1:8095").replace(/\/+$/, "");
const WORKER_TOKEN = process.env.BROWSER_WORKER_TOKEN || "";

export type WorkerRequestErrorCode = "WORKER_TIMEOUT" | "WORKER_UNREACHABLE" | "WORKER_PROTOCOL_ERROR";

export class WorkerRequestError extends Error {
  constructor(
    message: string,
    public readonly code: WorkerRequestErrorCode,
  ) {
    super(message);
    this.name = "WorkerRequestError";
  }
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function isTimeout(e: unknown): boolean {
  const name = e instanceof Error ? e.name : "";
  return name === "TimeoutError" || /timed out|timeout|operation timed out/i.test(errorText(e));
}

export async function workerPost<T = any>(
  path: string,
  body: Record<string, unknown>,
  timeoutMs = 120_000,
): Promise<{ status: number; json: T }> {
  let res: Response;
  try {
    res = await fetch(WORKER_URL + path, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    if (isTimeout(e)) {
      throw new WorkerRequestError(
        `La requête du worker a dépassé ${Math.round(timeoutMs / 1000)}s. ` +
          "Cela indique une saturation ou une opération lente, pas que le téléphone est hors ligne.",
        "WORKER_TIMEOUT",
      );
    }
    throw new WorkerRequestError(
      "Transport vers le worker mobile indisponible. Détail: " + errorText(e),
      "WORKER_UNREACHABLE",
    );
  }
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    throw new WorkerRequestError(
      `Réponse worker illisible (HTTP ${res.status}): ${text.slice(0, 200)}`,
      "WORKER_PROTOCOL_ERROR",
    );
  }
  return { status: res.status, json: json as T };
}

export async function workerGet<T = any>(
  path: string,
  timeoutMs = 30_000,
): Promise<{ status: number; json: T }> {
  let res: Response;
  try {
    res = await fetch(WORKER_URL + path, {
      headers: { authorization: `Bearer ${WORKER_TOKEN}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    if (isTimeout(e)) {
      throw new WorkerRequestError(
        `Le diagnostic du worker a dépassé ${Math.round(timeoutMs / 1000)}s. Son état mobile reste inconnu.`,
        "WORKER_TIMEOUT",
      );
    }
    throw new WorkerRequestError(
      "Transport vers le worker mobile indisponible. Détail: " + errorText(e),
      "WORKER_UNREACHABLE",
    );
  }

  const text = await res.text();
  try {
    return { status: res.status, json: JSON.parse(text) as T };
  } catch {
    throw new WorkerRequestError(
      `Réponse worker illisible (HTTP ${res.status}): ${text.slice(0, 200)}`,
      "WORKER_PROTOCOL_ERROR",
    );
  }
}
