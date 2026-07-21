import { tool } from "../shim";
import { guardedExecute } from "./_shared";

const BRIDGE_URL = () => process.env.MAC_BRIDGE_URL || "http://127.0.0.1:19998";
async function callBridge(path: string, body: Record<string, unknown>, timeoutMs = 60_000): Promise<any> {
  const base = BRIDGE_URL();
  try {
    const res = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-bridge-token": process.env.MAC_BRIDGE_TOKEN || "" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return await res.json();
  } catch (e) {
    return { ok: false, error: `Bridge Mac injoignable (${base}). Mac allumé + tunnel actif ? ${e instanceof Error ? e.message : String(e)}` };
  }
}

export default tool({
  description:
    "MODE LOCAL — État du Mac d'Aaron : IP publique (résidentielle), IP locale, wifi (SSID), OS, uptime. " +
    "Sert à vérifier que le pont est vivant et par quelle IP le scraping sortira.",
  args: {},
  execute: guardedExecute("macos_info", 120_000, async () => {
    const r = await callBridge("/info", {});
    if (!r.ok) return `❌ ${r.error || "info indisponible"}`;
    return (
      `🖥️  Mac : ${r.hostname}\n` +
      `IP publique (sortie scraping) : ${r.public_ip}\n` +
      `IP locale : ${r.local_ip} (${r.interface})\n` +
      `Wifi : ${r.wifi_ssid}\n` +
      `OS : ${r.os}\n` +
      `Uptime : ${r.uptime}\n` +
      `Bridge : 127.0.0.1:${r.bridge_port} (tunnel actif)`
    );
  }),
});
