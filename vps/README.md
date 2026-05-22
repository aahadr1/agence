# VPS — LaHaut Agent

OpenCode headless sur `/opt/lahaut-agent` (port 4096), exposé via nginx sur [lahautagency.fr](https://lahautagency.fr).

## Structure

```
vps/lahaut-agent/          # Workspace OpenCode (AGENTS.md, tools, skills, agents)
vps/setup/                 # nginx, UI inject, systemd, install script
scripts/deploy-opencode-vps.sh
.github/workflows/deploy-lahaut-agent.yml
```

## Déploiement

**GitHub Actions** (recommandé) — push sur `main` avec changements dans `vps/` :

```bash
git push origin main
# ou manuel : gh workflow run deploy-lahaut-agent.yml
```

**SSH local** :

```bash
./scripts/deploy-opencode-vps.sh
```

Le script `vps/setup/install-lahaut-agent.sh` installe Bun, OpenCode, Playwright Chromium, nginx, systemd `lahaut-agent.service`.

## Configuration VPS

Fichier env : `/etc/lahaut-agent.env` (ou legacy `/etc/opencode.env`).

Variables critiques :

| Variable | Usage |
| --- | --- |
| `DEEPSEEK_API_KEY` | Modèle principal |
| `PAPPERS_API_KEY` | Dirigeants / SIREN |
| `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` + `AGENT_USER_ID` | `save_lead` |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` | Scraping Maps / PJ |

Template : `vps/lahaut-agent/env.example`

## Usage UI

1. Ouvrir **https://lahautagency.fr**
2. Projet : **`/opt/lahaut-agent`**
3. Agent : **lahaut** (Tab pour changer)

## Ops

```bash
sudo systemctl status lahaut-agent
sudo journalctl -u lahaut-agent -f
curl -s http://127.0.0.1:4096/global/health
```

## Refus de l'agent

Le wrap UI ne contrôle pas le LLM. La config `AGENTS.md` + agent `lahaut` + tools (Pappers, Maps, PJ) cadre la prospection B2B. Si refus persistant : vérifier le modèle (DeepSeek) et les clés API dans `/etc/lahaut-agent.env`.
