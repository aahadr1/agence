import { tool } from "../shim";
import { WorkerRequestError, workerGet } from "./_browser";

const S = (value: unknown) => JSON.stringify(value, null, 2);

export default tool({
  description:
    "État RÉEL de l'egress mobile 4G et de la charge du browser worker. Utiliser pour diagnostiquer une panne web : " +
    "mobile_status=offline prouve que le SOCKS/tunnel du téléphone ne sort plus; WORKER_BUSY/une file chargée prouve seulement une saturation. " +
    "Cet outil est distinct de mac_status, car le Mac n'est pas la sortie internet des tools web.",
  args: {
    _: tool.schema.string().optional().describe("(inutilisé)"),
  },
  async execute() {
    const startedAt = Date.now();
    try {
      const [health, currentIp] = await Promise.all([
        workerGet<any>("/health", 12_000),
        workerGet<any>("/current-ip", 30_000),
      ]);
      const online = currentIp.json?.online === true;
      return S({
        worker_reachable: true,
        mobile_status: online ? "online" : "offline",
        mobile_ip: online ? currentIp.json.ip : null,
        rotation_configured: Boolean(health.json?.rotation_configured),
        load: health.json?.load ?? null,
        duration_ms: Date.now() - startedAt,
      });
    } catch (error) {
      if (error instanceof WorkerRequestError) {
        return S({
          worker_reachable: false,
          mobile_status: "unknown",
          code: error.code,
          error: error.message,
          duration_ms: Date.now() - startedAt,
          note: "Worker injoignable ne prouve pas que le téléphone est éteint.",
        });
      }
      return S({
        worker_reachable: false,
        mobile_status: "unknown",
        code: "UNEXPECTED_ERROR",
        error: error instanceof Error ? error.message : String(error),
        duration_ms: Date.now() - startedAt,
      });
    }
  },
});
