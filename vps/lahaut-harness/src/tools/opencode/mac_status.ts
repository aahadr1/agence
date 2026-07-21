import { tool } from "../shim";
import { macInfo } from "./_bridge";
import { guardedExecute } from "./_shared";

const S = (o: unknown) => JSON.stringify(o, null, 2);

export default tool({
  description:
    "Vérifie l'état du Mac d'Aaron pour les actions LOCALES et sessions authentifiées : bridge, réseau wifi, OS, uptime. " +
    "Ne diagnostique PAS l'egress des tools web; utiliser mobile_status pour le téléphone 4G et le browser worker.",
  args: {
    _: tool.schema.string().optional().describe("(inutilisé)"),
  },
  execute: guardedExecute("mac_status", 40_000, async () => {
    try {
      const info: any = await macInfo();
      return S({
        online: true,
        hostname: info.hostname,
        residential_ip: info.public_ip,
        wifi: info.wifi_ssid,
        local_ip: info.local_ip,
        os: info.os,
        uptime: info.uptime,
      });
    } catch (e) {
      return S({ online: false, error: e instanceof Error ? e.message : String(e) });
    }
  }),
});
