# VPS — LaHaut

**IP VPS** : `46.225.149.251` (Hetzner)  
**App principale** : [https://lahautagency.fr](https://lahautagency.fr) → Next.js `:3000`  
**Call center** : [https://callcenter.lahautagency.fr](https://callcenter.lahautagency.fr) → même Next.js `:3000`  
**UI agent** : [https://lahautagent.lahautagency.fr](https://lahautagent.lahautagency.fr)  

## Architecture

| Chemin | Rôle |
| --- | --- |
| `/opt/agence-app` | Application Next.js principale |
| `/opt/lahaut-agent` | Clone OpenCode (binaire) — **ne pas écraser** |
| `/opt/lahaut-workspace` | Workspace agent (AGENTS.md, tools, skills) |
| `/opt/setup` | nginx, PM2, install scripts |
| `/etc/agence-app.env` | Secrets app Next.js (Supabase, Telnyx, etc.) |
| `/etc/opencode.env` | Secrets (Supabase, Telegram, auth...) |

## Déployer

App Next.js principale + call center :

```bash
./scripts/deploy-next-vps.sh
# ou: npm run deploy:vps
```

Agent OpenCode uniquement :

```bash
./scripts/deploy-opencode-vps.sh
# VPS_HOST=46.225.149.251 par défaut
```

## Usage UI

1. Ouvrir **https://lahautagent.lahautagency.fr**
2. Projet : **`/opt/lahaut-workspace`**
3. Agent : **lahaut** (Tab pour changer)

## Telegram

Le bridge `openleads-telegram` parle a lahaut-harness sur `127.0.0.1:4098`
(depuis la migration du 2026-07-21 — voir `vps/lahaut-harness/README.md`;
`127.0.0.1:4096` reste OpenCode, gardé en secours mais plus dans la boucle)
avec `OPENCODE_DIRECTORY=/opt/lahaut-workspace` et `OPENCODE_AGENT=lahaut`.
lahaut-harness reste la source de verite des discussions; le bridge garde seulement
`/opt/lahaut-workspace/data/telegram-sessions.json` pour mapper un chat Telegram
vers une session OpenCode et `telegram-delivered.json` pour eviter les doublons.
Les updates Telegram arrivent par webhook sur `lahautagent.lahautagency.fr`,
ce qui empeche un ancien long-poller de consommer les messages du bot.

Flux attendu :

- Telegram -> OpenCode : le message est envoye dans la session OpenCode liee.
- Web UI -> Telegram : les messages utilisateur envoyes depuis l'UI OpenCode et
  les reponses assistant sont recopies dans le chat Telegram lie.
- Retour Telegram : le bot continue la meme session OpenCode, donc le contexte
  inclut les messages envoyes via le web.
- Web d'abord -> Telegram : envoyer `/attach <session_id>` au bot pour lier une
  session OpenCode deja creee depuis l'interface web.

Variables requises — **PIÈGE (incident du 2026-07-21)** : `openleads-telegram`
n'a pas de `EnvironmentFile=` comme les services systemd ; son `env` doit être
renseigné **directement dans `/opt/setup/pm2-openleads.ecosystem.json`**
(champ `apps[].env` de l'app `openleads-telegram`), pas dans
`/etc/opencode.env`. Ce fichier repo garde des placeholders vides pour
`TELEGRAM_BOT_TOKEN`/`TELEGRAM_ALLOWED_USER_IDS` — le fichier réellement
déployé sur le VPS doit avoir les vraies valeurs, et `scripts/deploy-opencode-vps.sh`
exclut volontairement ce fichier de son rsync pour ne jamais écraser ce
secret avec le placeholder vide du repo (sinon : bot qui crash-loop avec
`Missing env: TELEGRAM_BOT_TOKEN` au premier restart/autorestart).

- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_ALLOWED_USER_IDS`
- `OPENCODE_URL=http://127.0.0.1:4098` (lahaut-harness)
- `OPENCODE_PUBLIC_URL=https://lahautagent.lahautagency.fr`
- `OPENCODE_DIRECTORY=/opt/lahaut-workspace`
- `OPENCODE_AGENT=lahaut`

Pour appliquer un changement d'env à cette app : **`pm2 restart --update-env`
ne relit PAS ce fichier** (piège connu) — il faut
`pm2 delete openleads-telegram && pm2 start /opt/setup/pm2-openleads.ecosystem.json --only openleads-telegram && pm2 save`.

## Ops

```bash
pm2 status
pm2 logs agence-app --lines 100
pm2 logs openleads --lines 100
pm2 logs openleads-telegram --lines 100
```

## Clés API manquantes sur le VPS

Vérifier `/etc/opencode.env` — ajouter si absent :

- `DEEPSEEK_API_KEY` — modèle principal
- `PAPPERS_API_KEY` — dirigeants / SIREN

`TELEGRAM_BOT_TOKEN` / `TELEGRAM_ALLOWED_USER_IDS` ne vivent **pas** ici pour
`openleads-telegram` — voir la section Telegram ci-dessus (piège du
2026-07-21).

Puis : `pm2 restart openleads --update-env` (pour `openleads` uniquement —
`openleads-telegram` a besoin de `delete && start`, pas `restart`, voir
ci-dessus).
