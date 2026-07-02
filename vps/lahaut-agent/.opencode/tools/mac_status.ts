import { tool } from "@opencode-ai/plugin";
import { macInfo } from "./_bridge";

const S = (o: unknown) => JSON.stringify(o, null, 2);

export default tool({
  description:
    "Vérifie l'état du Mac d'Aaron (bridge résidentiel) : en ligne ou non, IP publique résidentielle, " +
    "réseau wifi, OS, uptime. À utiliser avant une session de scraping pour confirmer que le point de sortie " +
    "résidentiel est disponible.",
  args: {
    _: tool.schema.string().optional().describe("(inutilisé)"),
  },
  async execute() {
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
  },
});
