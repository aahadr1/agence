import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { dirname } from "path";

/**
 * Etat partage entre fullenrich_phone.ts (usage) et fullenrich_toggle.ts
 * (commande /fullenrich). Un fichier JSON unique, scope par sessionID pour
 * le toggle active/desactive ET les plafonds de succes/session, plus un
 * compteur mensuel global (credits) pour le budget.
 *
 * Les plafonds de session sont SEPARES par type (telephone vs email) car
 * leur cout et leur usage divergent enormement : le telephone est cher et
 * rare (10 credits/succes) donc reste plafonne bas, l'email est bon marche
 * (1 credit/succes) et Aaron peut vouloir en chercher beaucoup en une seule
 * session (demande explicite du 2026-07-11).
 */

export const MONTHLY_BUDGET = 150;
export const MAX_PHONE_SUCCESS_PER_SESSION = 10;
export const MAX_EMAIL_SUCCESS_PER_SESSION = 100;
export const COST_PHONE = 10;
export const COST_WORK_EMAIL = 1;

const STATE_FILE = "/root/lahaut-shared/fullenrich-state.json";

export type SessionState = { enabled: boolean; phone_success_count: number; email_success_count: number };
export type State = { month: string; credits_used: number; sessions: Record<string, SessionState> };

function currentMonth(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function loadState(): State {
  try {
    const raw = JSON.parse(readFileSync(STATE_FILE, "utf8"));
    if (raw.month === currentMonth()) return { month: raw.month, credits_used: raw.credits_used ?? 0, sessions: raw.sessions ?? {} };
  } catch {}
  return { month: currentMonth(), credits_used: 0, sessions: {} };
}

export function saveState(state: State) {
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

export function getSession(state: State, sessionID: string): SessionState {
  const s = state.sessions[sessionID] as any;
  if (!s) return { enabled: false, phone_success_count: 0, email_success_count: 0 };
  // Migration douce depuis l'ancien schema (un seul `success_count` partage
  // avant la separation phone/email du 2026-07-11) : on le rapatrie sur le
  // compteur telephone, seul plafond qui existait a l'epoque.
  return {
    enabled: !!s.enabled,
    phone_success_count: s.phone_success_count ?? s.success_count ?? 0,
    email_success_count: s.email_success_count ?? 0,
  };
}
