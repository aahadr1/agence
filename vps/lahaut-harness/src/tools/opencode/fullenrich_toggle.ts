import { tool } from "../shim";
import { loadState, saveState, getSession, MONTHLY_BUDGET, MAX_PHONE_SUCCESS_PER_SESSION, MAX_EMAIL_SUCCESS_PER_SESSION } from "./_fullenrich_state";

/**
 * fullenrich_toggle — bascule (active/desactive) l'acces a fullenrich_phone
 * pour LA SESSION EN COURS uniquement. Appele par la commande /fullenrich.
 * Chaque nouvelle conversation repart desactivee par defaut — c'est
 * fullenrich_phone qui refuse tant que ce toggle n'a pas ete active ici.
 */
export default tool({
  description:
    "Bascule l'acces a fullenrich_phone (ON si OFF, OFF si ON) pour la session en cours. " +
    "N'appelle ce tool QUE si Aaron a explicitement tape /fullenrich — jamais de ta propre initiative.",
  args: {},
  async execute(_args, context): Promise<string> {
    const state = loadState();
    const session = getSession(state, context.sessionID);
    session.enabled = !session.enabled;
    state.sessions[context.sessionID] = session;
    saveState(state);

    return JSON.stringify({
      success: true,
      fullenrich_enabled: session.enabled,
      message: session.enabled
        ? "FullEnrich ACTIVE pour cette session. Tu peux maintenant utiliser fullenrich_phone."
        : "FullEnrich DESACTIVE pour cette session. Reviens a l'OSINT gratuit par defaut.",
      credits_remaining_this_month: Math.max(0, MONTHLY_BUDGET - state.credits_used),
      session_phone_remaining: Math.max(0, MAX_PHONE_SUCCESS_PER_SESSION - session.phone_success_count),
      session_email_remaining: Math.max(0, MAX_EMAIL_SUCCESS_PER_SESSION - session.email_success_count),
    }, null, 2);
  },
});
