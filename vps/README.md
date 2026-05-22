# VPS — LaHaut Agent

**IP VPS** : `132.243.242.99` (Hostman)  
**UI agent** : [https://lahautagent.lahautagency.fr](https://lahautagent.lahautagency.fr)  
**Site principal** : [https://lahautagency.fr](https://lahautagency.fr) → Next.js `:3000` (pas OpenCode)

## Architecture

| Chemin | Rôle |
| --- | --- |
| `/opt/lahaut-agent` | Clone OpenCode (binaire) — **ne pas écraser** |
| `/opt/lahaut-workspace` | Workspace agent (AGENTS.md, tools, skills) |
| `/opt/setup` | nginx, UI inject, systemd, install script |
| `/etc/opencode.env` | Secrets (Supabase, Telegram, auth…) |

## Déployer

```bash
./scripts/deploy-opencode-vps.sh
# VPS_HOST=132.243.242.99 par défaut
```

## Usage UI

1. Ouvrir **https://lahautagent.lahautagency.fr**
2. Projet : **`/opt/lahaut-workspace`**
3. Agent : **lahaut** (Tab pour changer)

## Ops

```bash
sudo systemctl status lahaut-agent
sudo journalctl -u lahaut-agent -f
```

## Clés API manquantes sur le VPS

Vérifier `/etc/opencode.env` — ajouter si absent :

- `DEEPSEEK_API_KEY` — modèle principal
- `PAPPERS_API_KEY` — dirigeants / SIREN

Puis : `sudo systemctl restart lahaut-agent`
