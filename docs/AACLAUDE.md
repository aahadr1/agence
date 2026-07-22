# Claude Code sur l’iMac — `/aaclaude`

`https://lahautagency.fr/aaclaude` est une interface privée vers le **vrai CLI Claude Code installé sur l’iMac**, avec le dossier `agence-main` comme répertoire de travail. Elle ne parle jamais directement au navigateur :

```text
navigateur authentifié → Next.js sur le VPS → tunnel SSH reverse → bridge localhost de l’iMac → Claude Code
```

Le bridge n’écoute que sur `127.0.0.1`. Le tunnel SSH existant publie lui aussi le port uniquement sur `127.0.0.1` du VPS. Aucun port entrant ne doit être ouvert sur le Wi‑Fi de l’iMac.

## Fonctions

- nouvelles conversations, liste et navigation entre les conversations ;
- transcript persistant localement sur l’iMac dans `~/.lahaut-bridge/claude-control.json` ;
- reprise via l’identifiant de session natif de Claude Code ;
- choix du modèle pour le prochain tour (`Haiku`, `Sonnet`, `Opus` ou défaut) ;
- streaming SSE du texte, des étapes de raisonnement, des appels d’outil, du statut et du coût/usage final ;
- arrêt d’une tâche en cours ;
- Claude lancé avec les permissions complètes explicitement demandées, dans `agence-main`.

## Installation sur l’iMac

Réinstalle le bridge pour copier le module de contrôle et le relancer :

```zsh
cd /Users/aaron/Downloads/agence-main
./mac-mcp/install-mac.sh
```

Ce script conserve le token existant et le synchronise avec le VPS. Vérifie ensuite localement :

```zsh
curl -H "x-bridge-token: $(cat ~/.lahaut-bridge/token)" http://127.0.0.1:19998/claude/status
```

## Configuration du VPS

Dans l’environnement du processus Next (`/etc/agence-app.env` ou la configuration PM2 réellement utilisée), configure :

```dotenv
AACLAUDE_BRIDGE_URL=http://127.0.0.1:19998
AACLAUDE_BRIDGE_TOKEN=<contenu de ~/.lahaut-bridge/token>
AACLAUDE_ALLOWED_USER_ID=<ton UUID Supabase>
```

`AACLAUDE_ALLOWED_EMAIL` peut remplacer l’UUID. L’interface refuse catégoriquement de démarrer tant qu’aucune de ces deux restrictions n’est définie. C’est indispensable : une session Claude avec permissions complètes ne doit jamais être utilisable par tous les membres de l’application.

Déploie ensuite seulement les fichiers concernés sur le VPS et redémarre l’application Next. Le script global `scripts/deploy-next-vps.sh` synchronise tout le dépôt ; ne l’utilise pas sur un arbre de travail contenant des changements non vérifiés.

## Limites honnêtes

La surface couvre le travail conversationnel Claude Code (sessions, messages, outils, streaming, changement de modèle, interruption, coût). Les dialogues interactifs propres à un terminal local — sélecteur TUI, raccourcis IDE, OAuth affiché dans un terminal — ne peuvent pas être reproduits à l’identique dans un navigateur. Les confirmations macOS d’Automatisation restent également propres à macOS.
