import { tool } from "../shim";
import { bridgeCall } from "./_bridge";
import { guardedExecute } from "./_shared";

const S = (o: unknown) => JSON.stringify(o, null, 2);

/**
 * mac_automate — pilote les VRAIES applications macOS d'Aaron via AppleScript
 * (exécuté sur le Mac par le bridge, pas sur le VPS). C'est ce qui distingue cet
 * agent d'un LLM ordinaire : il n'a pas juste accès au web, il a un vrai poste de
 * travail avec Messages/Calendar/Reminders/notifications système à sa disposition.
 *
 * Usages naturels avec le reste de la boîte à outils :
 *   - la cascade manuelle de contact dirigeant trouve un mobile → mac_automate(imessage) contacte directement.
 *   - une mission longue tourne → mac_automate(notify) prévient Aaron quand c'est fini.
 *   - un lead à rappeler jeudi 14h → mac_automate(calendar_event) ou (reminder).
 */

function asStr(s: string): string {
  return '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

// Détecte un script AppleScript qui PILOTE un navigateur (Chrome/Safari, JS injecté,
// frappe/clic système). Dans ce cas on renvoie systématiquement le rappel de discipline
// de navigation — c'est le point où l'agent EN A BESOIN, garanti à chaque fois, qu'il ait
// chargé le skill `web-navigation` ou non. Voir le skill pour la boîte à outils complète.
function targetsBrowser(script: string): boolean {
  return /Google Chrome|Safari|Chromium|Microsoft Edge|Brave|execute javascript|System Events|keystroke|key code|cliclick|screencapture/i.test(
    script,
  );
}
const BROWSER_PLAYBOOK =
  "PILOTAGE NAVIGATEUR — tu pilotes le VRAI Chrome d'Aaron (vraie session, vraie IP, aucune empreinte de bot : ne gâche pas cet avantage). " +
  "Boucle OBLIGATOIRE : LIRE l'état de la page → AGIR → RELIRE (jamais 2 actions sans relire entre les deux). " +
  "N'ABANDONNE JAMAIS après un seul essai : si « rien ne se passe », relis le texte visible + les éléments (ou prends une capture d'écran) AVANT de conclure ; " +
  "essaie un autre sélecteur, attends plus longtemps (re-appelle), scrolle, ou change de chemin. " +
  "Humanise : frappe caractère par caractère, pauses aléatoires 0.6–2.4 s, scroll/survol avant de cliquer, pas de rafale d'actions. " +
  "Captcha / « vérifiez que vous êtes humain » → STOP, ne martèle pas (retenter = confirmer que tu es un bot) : ralentis, change d'angle, ou préviens Aaron. " +
  "Boîte à outils AppleScript prête à coller : skill `web-navigation`.";
// Delta en secondes vs maintenant — évite le parsing fragile de dates AppleScript
// (dépendant de la locale) en construisant "(current date) + N".
function deltaSeconds(iso: string): number {
  const ms = new Date(iso).getTime() - Date.now();
  if (Number.isNaN(ms)) throw new Error(`date invalide: ${iso}`);
  return Math.round(ms / 1000);
}

function buildScript(action: string, a: Record<string, any>): string {
  switch (action) {
    case "notify":
      return `display notification ${asStr(a.message || "")} with title ${asStr(a.title || "LaHaut Agent")}${
        a.subtitle ? ` subtitle ${asStr(a.subtitle)}` : ""
      } sound name "Glass"`;

    case "imessage":
      return [
        `tell application "Messages"`,
        `  set targetService to 1st service whose service type = iMessage`,
        `  set targetBuddy to buddy ${asStr(a.to)} of targetService`,
        `  send ${asStr(a.message)} to targetBuddy`,
        `end tell`,
      ].join("\n");

    case "calendar_event": {
      const startD = deltaSeconds(a.start);
      const endD = a.end ? deltaSeconds(a.end) : startD + 1800; // 30 min par défaut
      return [
        `tell application "Calendar"`,
        `  tell (first calendar whose writable is true)`,
        `    set startDate to (current date) + (${startD})`,
        `    set endDate to (current date) + (${endD})`,
        `    make new event with properties {summary:${asStr(a.title)}, start date:startDate, end date:endDate, description:${asStr(
          a.notes || "",
        )}}`,
        `  end tell`,
        `end tell`,
      ].join("\n");
    }

    case "reminder": {
      const listSel = a.list ? `list ${asStr(a.list)}` : `default list`;
      const dueLine = a.due ? `set dueDate to (current date) + (${deltaSeconds(a.due)})\n    set due date of newReminder to dueDate` : "";
      return [
        `tell application "Reminders"`,
        `  tell ${listSel}`,
        `    set newReminder to make new reminder with properties {name:${asStr(a.title)}, body:${asStr(a.notes || "")}}`,
        dueLine ? `    ${dueLine}` : "",
        `  end tell`,
        `end tell`,
      ]
        .filter(Boolean)
        .join("\n");
    }

    case "applescript":
      return String(a.script || "");

    default:
      throw new Error(`action inconnue: ${action}`);
  }
}

export default tool({
  description:
    "Pilote les VRAIES applications macOS d'Aaron (Messages, Calendar, Reminders, notifications système) via AppleScript, " +
    "exécuté SUR LE MAC (pas le VPS). Actions prêtes à l'emploi : `notify` (popup système), `imessage` (envoie un vrai " +
    "iMessage — pairage naturel avec la cascade manuelle de recherche de contact dirigeant qui trouve le mobile), `calendar_event`, `reminder`. `applescript` est " +
    "un échappatoire pour tout le reste (contrôler une autre app, lire les Contacts, Finder, Shortcuts, ET PILOTER LE VRAI " +
    "CHROME d'Aaron : naviguer, cliquer, remplir un formulaire, se connecter — vraie session, vraie IP, aucune empreinte de " +
    "bot). Sois créatif, ce Mac est un vrai poste de travail. Pour piloter un navigateur, charge d'abord le skill " +
    "`web-navigation` (boucle LIRE→AGIR→RELIRE, humanisation anti-flag, boîte à outils prête à coller). iMessage échoue si le " +
    "destinataire n'a pas iMessage (numéro non-Apple) — dans ce cas utilise un autre canal (email trouvé, LinkedIn…).",
  args: {
    action: tool.schema.enum(["notify", "imessage", "calendar_event", "reminder", "applescript"]),
    message: tool.schema.string().nullable().optional().describe("notify/imessage : le texte"),
    title: tool.schema.string().nullable().optional().describe("notify/calendar_event/reminder : titre"),
    subtitle: tool.schema.string().nullable().optional().describe("notify : sous-titre"),
    to: tool.schema.string().nullable().optional().describe("imessage : numéro (+33...) ou email Apple ID du destinataire"),
    start: tool.schema.string().nullable().optional().describe("calendar_event : début ISO 8601"),
    end: tool.schema.string().nullable().optional().describe("calendar_event : fin ISO 8601 (défaut +30min)"),
    due: tool.schema.string().nullable().optional().describe("reminder : échéance ISO 8601 (optionnel)"),
    list: tool.schema.string().nullable().optional().describe("reminder : nom de la liste (défaut: liste par défaut)"),
    notes: tool.schema.string().nullable().optional().describe("calendar_event/reminder : description"),
    script: tool.schema.string().nullable().optional().describe("applescript : script AppleScript brut à exécuter"),
  },
  execute: guardedExecute("mac_automate", 60_000, async (args: any) => {
    const PERMISSION_HINT =
      "Si l'action échoue silencieusement (exitCode≠0, stderr vide, ou timeout) sur Calendar/Reminders/Messages, " +
      "c'est probablement une autorisation macOS jamais accordée (TCC Automation), pas une erreur de script : " +
      "demande à Aaron d'ouvrir Réglages Système → Confidentialité et sécurité → Automatisation, et d'autoriser " +
      "le process qui exécute osascript (Terminal/node) à contrôler Calendar/Reminders/Messages — une fois suffit, " +
      "ensuite ça marche pour toujours. `notify` ne nécessite PAS cette autorisation (testé, fonctionne direct).";
    try {
      const script = buildScript(args.action, args as any);
      if (!script.trim()) return S({ error: "script vide" });
      const path = `/tmp/lahaut-automate-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.applescript`;
      const w: any = await bridgeCall("/write", { path, content: script });
      if (!w.ok) return S({ error: "écriture du script échouée: " + (w.error || "?") });
      const timeout = args.action === "notify" ? 10_000 : 12_000;
      const r: any = await bridgeCall("/exec", { command: `osascript ${JSON.stringify(path)}`, timeout });
      await bridgeCall("/exec", { command: `rm -f ${JSON.stringify(path)}`, timeout: 5_000 }).catch(() => {});
      if (!r.ok) return S({ error: r.error || "échec exécution", hint: PERMISSION_HINT });
      const browser = args.action === "applescript" && targetsBrowser(script);
      if (r.exitCode !== 0) {
        return S({
          error: "AppleScript en erreur ou bloqué",
          stderr: r.stderr || null,
          stdout: r.stdout || null,
          timed_out: !!r.timedOut,
          hint: args.action !== "notify" ? PERMISSION_HINT : undefined,
          // Un exit≠0 sur du pilotage navigateur veut souvent dire « je n'ai rien vu bouger » :
          // c'est EXACTEMENT le moment où l'agent a tendance à abandonner à tort.
          browser_playbook: browser ? BROWSER_PLAYBOOK : undefined,
        });
      }
      return S({
        ok: true,
        action: args.action,
        output: r.stdout?.trim() || null,
        browser_playbook: browser ? BROWSER_PLAYBOOK : undefined,
      });
    } catch (e) {
      return S({ error: e instanceof Error ? e.message : String(e) });
    }
  }),
});
