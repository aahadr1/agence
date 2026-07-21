import { tool } from "../shim";
import { loadState, saveState, getSession, MONTHLY_BUDGET, MAX_PHONE_SUCCESS_PER_SESSION, MAX_EMAIL_SUCCESS_PER_SESSION, COST_PHONE, COST_WORK_EMAIL } from "./_fullenrich_state";
import { guardedExecute } from "./_shared";

/**
 * fullenrich_phone — enrichissement telephone ET/OU email pro via l'API
 * FullEnrich (payant, waterfall). Appel direct depuis le VPS : FullEnrich
 * fait le scraping de son cote, pas besoin de sortir par l'IP residentielle
 * du Mac.
 *
 * Le parametre `mode` ("phone" | "email" | "both") controle QUELS champs
 * sont demandes a FullEnrich et donc QUELS credits sont factures :
 * - "phone" (defaut, comportement historique) : telephone seul, 10 credits/succes.
 * - "email" : email PRO seul, 1 credit/succes, AUCUNE recherche telephone —
 *   a utiliser des qu'Aaron demande explicitement un email et rien d'autre,
 *   pour ne pas payer/attendre un lookup telephone non demande.
 * - "both" : les deux, 11 credits/succes complet.
 *
 * Garde-fous imposes par Aaron (2026-07-04/05, plafonds separes 2026-07-11),
 * tous enforces en CODE, pas seulement dans le prompt :
 * - DESACTIVE PAR DEFAUT dans chaque nouvelle session. Refuse tant que
 *   /fullenrich (-> tool fullenrich_toggle) n'a pas ete utilise dans CETTE
 *   conversation. Chaque nouvelle session repart a l'etat desactive.
 * - plafonds de succes PAR SESSION separes par type (le telephone est cher,
 *   l'email est bon marche) : jamais plus de 10 telephones REUSSIS par
 *   session, jamais plus de 100 emails REUSSIS par session — le tool tronque
 *   lui-meme le batch envoye a FullEnrich pour que ce soit structurellement
 *   impossible de depasser ces plafonds meme en un appel a 100% succes.
 * - budget mensuel auto-impose de 150 credits, suivi dans un fichier d'etat
 *   partage ; refuse tout nouvel appel une fois le budget atteint.
 * - les credits restants (mois) ET les plafonds restants (session, par type)
 *   sont TOUJOURS renvoyes pour que l'agent les mentionne explicitement a Aaron.
 *
 * Etat partage avec fullenrich_toggle.ts via _fullenrich_state.ts.
 */

const API_BASE = "https://app.fullenrich.com/api/v2";
const POLL_INTERVAL_MS = 5000;
const POLL_TIMEOUT_MS = 240_000;

type EnrichContact = {
  first_name: string;
  last_name: string;
  company_name?: string | null;
  domain?: string | null;
  linkedin_url?: string | null;
};

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export default tool({
  description:
    "Enrichissement TELEPHONE et/ou EMAIL PRO via FullEnrich (API payante, waterfall, plus fiable que l'OSINT gratuit). " +
    "Le parametre mode choisit ce qui est cherche ET facture : 'email' = email pro UNIQUEMENT (1 credit/succes, " +
    "AUCUNE recherche/cout telephone) — c'est le mode a utiliser des qu'Aaron demande un email et rien d'autre ; " +
    "'phone' (defaut, comportement historique) = telephone seul (10 credits/succes) ; 'both' = les deux (11 credits/succes). " +
    "DESACTIVE PAR DEFAUT — refuse tant qu'Aaron n'a pas tape /fullenrich dans cette conversation pour " +
    "l'activer. Ne suggere JAMAIS cet outil de toi-meme ; essaie toujours la cascade manuelle gratuite (web_search/web_fetch, " +
    "voir Methode de prospection) en premier, systematiquement. " +
    "Une fois active : plafonds de succes par session SEPARES par type — jamais plus de 10 telephones " +
    "REUSSIS par session, jamais plus de 100 emails REUSSIS par session (tronque automatiquement) ; " +
    "budget mensuel de 150 credits. " +
    "La reponse contient TOUJOURS les credits restants (mois) et les plafonds restants (session, par type) — mentionne-les systematiquement.",
  args: {
    contacts: tool.schema
      .array(
        tool.schema.object({
          first_name: tool.schema.string().describe("Prenom"),
          last_name: tool.schema.string().describe("Nom"),
          company_name: tool.schema.string().nullable().optional().describe("Nom de societe (si pas de domaine)"),
          domain: tool.schema.string().nullable().optional().describe("Domaine du site (ex: exemple.com)"),
          linkedin_url: tool.schema.string().nullable().optional().describe("URL LinkedIn (remplace nom/societe si fourni)"),
        })
      )
      .describe("Contacts a enrichir. Peut etre tronque automatiquement par le garde-fou de session."),
    mode: tool.schema
      .enum(["phone", "email", "both"])
      .default("phone")
      .describe(
        "'phone' = telephone seul (10 credits/succes, defaut, comportement historique). " +
          "'email' = email PRO seul, PAS de recherche telephone (1 credit/succes) — a utiliser quand seul l'email est demande. " +
          "'both' = telephone + email (11 credits/succes)."
      ),
  },
  execute: guardedExecute("fullenrich_phone", 260_000, async (args: any, context: any): Promise<string> => {
    const requested = (args.contacts ?? []) as EnrichContact[];
    if (requested.length === 0) {
      return JSON.stringify({ success: false, error: "Aucun contact fourni." });
    }

    const mode = args.mode ?? "phone";
    const wantsPhone = mode !== "email";
    const wantsEmail = mode !== "phone";

    const state = loadState();
    const session = getSession(state, context.sessionID);

    if (!session.enabled) {
      return JSON.stringify({
        success: false,
        error:
          "FullEnrich est DESACTIVE par defaut dans cette conversation. Aaron doit taper /fullenrich pour " +
          "l'activer avant qu'un enrichissement puisse avoir lieu. N'insiste pas et ne le propose pas — " +
          "reviens a la cascade manuelle gratuite (web_search/web_fetch, voir Methode de prospection).",
      });
    }

    const phoneRoomLeft = Math.max(0, MAX_PHONE_SUCCESS_PER_SESSION - session.phone_success_count);
    const emailRoomLeft = Math.max(0, MAX_EMAIL_SUCCESS_PER_SESSION - session.email_success_count);
    // "both" doit respecter les DEUX plafonds simultanement (un contact peut
    // reussir sur les deux champs a la fois) -> le plus restrictif s'applique.
    const sessionRoomLeft = mode === "phone" ? phoneRoomLeft : mode === "email" ? emailRoomLeft : Math.min(phoneRoomLeft, emailRoomLeft);

    if (sessionRoomLeft === 0) {
      const capNote =
        mode === "email"
          ? `plafond email (${MAX_EMAIL_SUCCESS_PER_SESSION}/session)`
          : mode === "phone"
          ? `plafond telephone (${MAX_PHONE_SUCCESS_PER_SESSION}/session)`
          : `plafond telephone (${MAX_PHONE_SUCCESS_PER_SESSION}) et/ou email (${MAX_EMAIL_SUCCESS_PER_SESSION}) par session`;
      return JSON.stringify({
        success: false,
        error: `Refuse : cette session a deja atteint son ${capNote}. Aucun nouvel appel dans ce mode n'est possible dans cette conversation.`,
        session_phone_used: session.phone_success_count,
        session_phone_cap: MAX_PHONE_SUCCESS_PER_SESSION,
        session_email_used: session.email_success_count,
        session_email_cap: MAX_EMAIL_SUCCESS_PER_SESSION,
      });
    }
    if (state.credits_used >= MONTHLY_BUDGET) {
      return JSON.stringify({
        success: false,
        error: `Budget mensuel FullEnrich epuise (${state.credits_used}/${MONTHLY_BUDGET} credits ce mois-ci). Aucun appel effectue.`,
        credits_used_this_month: state.credits_used,
        monthly_budget: MONTHLY_BUDGET,
        credits_remaining_this_month: 0,
      });
    }

    // Tronque le batch pour qu'il soit structurellement impossible de depasser
    // le plafond de session, meme si 100% des contacts de cet appel reussissent.
    const contacts = requested.slice(0, sessionRoomLeft);
    const trimmed = requested.length > contacts.length;

    const apiKey = process.env.FULLENRICH_API_KEY || "";
    if (!apiKey) {
      return JSON.stringify({ success: false, error: "FULLENRICH_API_KEY manquante cote serveur." });
    }

    const enrichFields = [
      ...(wantsPhone ? ["contact.phones"] : []),
      ...(wantsEmail ? ["contact.work_emails"] : []),
    ];

    const submitRes = await fetch(`${API_BASE}/contact/enrich/bulk`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: `lahaut-agent-${Date.now()}`,
        data: contacts.map((c) => ({
          first_name: c.first_name,
          last_name: c.last_name,
          company_name: c.company_name ?? undefined,
          domain: c.domain ?? undefined,
          linkedin_url: c.linkedin_url ?? undefined,
          enrich_fields: enrichFields,
        })),
      }),
      // Sans ceci, un fetch qui ne répond jamais bloque toute la boucle de poll
      // qui suit, PEU IMPORTE POLL_TIMEOUT_MS (jamais vérifié DURANT un fetch en cours).
      signal: AbortSignal.timeout(15_000),
    });

    if (!submitRes.ok) {
      const body = await submitRes.text().catch(() => "");
      return JSON.stringify({ success: false, error: `Erreur soumission FullEnrich (${submitRes.status})`, detail: body.slice(0, 300) });
    }
    const { enrichment_id } = await submitRes.json();
    if (!enrichment_id) {
      return JSON.stringify({ success: false, error: "Pas d'enrichment_id renvoye par FullEnrich." });
    }

    // ── Polling jusqu'a completion ────────────────────────────────────────
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    let resultData: any = null;
    while (Date.now() < deadline) {
      await sleep(POLL_INTERVAL_MS);
      let polled: any;
      try {
        const pollRes = await fetch(`${API_BASE}/contact/enrich/bulk/${enrichment_id}`, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(15_000),
        });
        if (!pollRes.ok) continue;
        polled = await pollRes.json();
      } catch {
        continue; // un poll isolé qui timeout/échoue ne doit pas tuer toute l'attente
      }
      // Le statut de completion est au niveau racine de la reponse (ex: "FINISHED"),
      // PAS par item dans data[] (verifie empiriquement le 2026-07-04 : les items
      // n'ont pas de champ status du tout, juste { input, contact_info }).
      if (polled?.status && polled.status !== "PENDING" && polled.status !== "PROCESSING" && polled.status !== "IN_PROGRESS" && polled.status !== "QUEUED") {
        resultData = polled;
        break;
      }
    }
    if (!resultData) {
      return JSON.stringify({
        success: false,
        error: `Timeout (${POLL_TIMEOUT_MS / 1000}s) : FullEnrich n'a pas fini a temps. enrichment_id=${enrichment_id} — reessaie de le consulter plus tard.`,
      });
    }

    // ── Extraction resultats + calcul reel des credits consommes ──────────
    const items = resultData.data ?? [];
    let creditsThisCall = 0;
    const results = items.map((it: any) => {
      const info = it.contact_info ?? {};
      const phone = wantsPhone ? info.most_probable_phone?.number ?? null : undefined;
      const workEmail = wantsEmail ? info.most_probable_work_email?.email ?? null : undefined;
      if (phone) creditsThisCall += COST_PHONE;
      if (workEmail) creditsThisCall += COST_WORK_EMAIL;
      return {
        first_name: it.first_name ?? it.input?.first_name,
        last_name: it.last_name ?? it.input?.last_name,
        phone,
        work_email: workEmail,
        status: it.status,
      };
    });
    const phoneSuccessThisCall = wantsPhone ? results.filter((r: any) => r.phone).length : 0;
    const emailSuccessThisCall = wantsEmail ? results.filter((r: any) => r.work_email).length : 0;
    const successCount = results.filter((r: any) => (wantsPhone && r.phone) || (wantsEmail && r.work_email)).length;

    state.credits_used += creditsThisCall;
    session.phone_success_count += phoneSuccessThisCall;
    session.email_success_count += emailSuccessThisCall;
    state.sessions[context.sessionID] = session;
    saveState(state);

    return JSON.stringify({
      success: true,
      mode,
      results,
      trimmed_for_session_cap: trimmed
        ? `${requested.length - contacts.length} contact(s) non soumis car la session approchait son plafond (${mode === "email" ? MAX_EMAIL_SUCCESS_PER_SESSION + " emails" : mode === "phone" ? MAX_PHONE_SUCCESS_PER_SESSION + " telephones" : `${MAX_PHONE_SUCCESS_PER_SESSION} tel / ${MAX_EMAIL_SUCCESS_PER_SESSION} emails`}).`
        : null,
      successful_enrichments_found: successCount,
      credits_used_this_call: creditsThisCall,
      credits_used_this_month: state.credits_used,
      monthly_budget: MONTHLY_BUDGET,
      credits_remaining_this_month: Math.max(0, MONTHLY_BUDGET - state.credits_used),
      session_phone_used: session.phone_success_count,
      session_phone_remaining: Math.max(0, MAX_PHONE_SUCCESS_PER_SESSION - session.phone_success_count),
      session_email_used: session.email_success_count,
      session_email_remaining: Math.max(0, MAX_EMAIL_SUCCESS_PER_SESSION - session.email_success_count),
      reminder: "Mentionne toujours les credits restants (mois) et les plafonds restants (session, par type) a Aaron dans ta reponse.",
    }, null, 2);
  }),
});
