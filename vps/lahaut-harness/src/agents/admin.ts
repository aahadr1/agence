/**
 * Admin coding agent — the official Claude Code preset, not a scraped
 * GitHub system prompt. This preserves the maintained Claude Code harness
 * (planning, file edits, bash, subagents…) while appending only the
 * LaHaut-specific operational rules on top.
 */
import type { Options } from "@anthropic-ai/claude-agent-sdk";

const REPO_DIR = process.env.LAHAUT_ADMIN_REPO_DIR ?? "/opt/lahaut-agent";

const ADMIN_APPEND = `
Tu opères sur l'infrastructure LaHaut (VPS Hetzner, services systemd/pm2, ce
repo). Irreversible ops (déploiement, redémarrage de service en prod,
modification nginx, suppression de données) doivent rester visibles à
l'utilisateur avant exécution — ne bypass jamais les permissions par défaut
sur Bash pour ce type de commande. Consulte docs/ et vps/README.md avant de
modifier l'infra.
`.trim();

export function buildAdminOptions(resume?: string): Options {
  return {
    cwd: REPO_DIR,
    systemPrompt: {
      type: "preset",
      preset: "claude_code",
      append: ADMIN_APPEND,
    },
    tools: { type: "preset", preset: "claude_code" },
    permissionMode: "default", // Bash and other write-capable tools still ask — never bypassPermissions here
    resume,
  };
}
