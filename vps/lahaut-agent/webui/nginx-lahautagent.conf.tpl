##
## nginx — lahautagent.lahautagency.fr
## UI v2 LaHaut (statique, /opt/lahaut-ui) + API OpenCode via /api/ → 127.0.0.1:4096
## Template : __AUTHB64__ est remplacé au déploiement (base64 user:pass OpenCode).
##

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name lahautagent.lahautagency.fr;
    client_max_body_size 100m;

    ssl_certificate /etc/letsencrypt/live/lahautagent.lahautagency.fr/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/lahautagent.lahautagency.fr/privkey.pem;
    include /etc/letsencrypt/options-ssl-nginx.conf;
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;

    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains; preload" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "no-referrer" always;

    root /opt/lahaut-ui;
    index index.html;

    ## ── webhook Telegram : PAS d'auth (appelé par les serveurs Telegram) ──
    location ^~ /telegram/webhook/ {
        proxy_pass http://127.0.0.1:4097;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Accept-Encoding "";
        proxy_read_timeout 60;
    }

    location = /__agent-tasks {
        return 301 /__agent-tasks/;
    }

    location ^~ /__agent-tasks/ {
        auth_basic "LaHaut Agent Tasks";
        auth_basic_user_file /etc/nginx/.htpasswd-lahautagent;
        proxy_pass http://127.0.0.1:4097;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 3600;
    }

    location ^~ /__agent-memory/ {
        auth_basic "LaHaut Agent Memory";
        auth_basic_user_file /etc/nginx/.htpasswd-lahautagent;
        proxy_pass http://127.0.0.1:4747/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 3600;
        proxy_redirect off;
        proxy_hide_header Content-Security-Policy;
        add_header Content-Security-Policy "default-src 'self' https://unpkg.com https://cdn.jsdelivr.net; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://unpkg.com https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' data: blob:; frame-ancestors 'self';" always;
        sub_filter_once off;
        sub_filter_types application/javascript text/css;
        sub_filter 'href="/' 'href="/__agent-memory/';
        sub_filter 'src="/' 'src="/__agent-memory/';
        sub_filter 'const API_BASE = "";' 'const API_BASE = "/__agent-memory";';
    }

    ## ── API OpenCode (auth navigateur = htpasswd ; auth backend injectée) ──
    location ^~ /api/ {
        auth_basic "LaHaut Agent";
        auth_basic_user_file /etc/nginx/.htpasswd-lahaut-ui;

        proxy_pass http://127.0.0.1:4096/;
        proxy_http_version 1.1;
        proxy_set_header Authorization "Basic __AUTHB64__";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";

        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600;
        proxy_send_timeout 3600;
    }

    ## ── statut du Mac (bridge résidentiel) pour le widget UI ──
    location = /mac/status {
        auth_basic "LaHaut Agent";
        auth_basic_user_file /etc/nginx/.htpasswd-lahaut-ui;

        proxy_pass http://127.0.0.1:19998/status;
        proxy_set_header x-bridge-token "__MACTOKEN__";
        proxy_http_version 1.1;
        proxy_read_timeout 20;
        add_header Cache-Control "no-store" always;
    }

    ## ── tâches planifiées (mode Objectif) — lecture seule ──
    location = /scheduled-tasks.json {
        auth_basic "LaHaut Agent";
        auth_basic_user_file /etc/nginx/.htpasswd-lahaut-ui;

        alias /opt/lahaut-workspace/data/scheduled-tasks.json;
        default_type application/json;
        add_header Cache-Control "no-store" always;
    }

    ## ── ancienne UI mobile ──
    location ^~ /m/ {
        return 301 /;
    }

    ## ── UI v2 (statique) ──
    location / {
        auth_basic "LaHaut Agent";
        auth_basic_user_file /etc/nginx/.htpasswd-lahaut-ui;

        try_files $uri /index.html;
        add_header Cache-Control "no-cache" always;
        add_header X-Content-Type-Options "nosniff" always;
        add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'" always;
    }
}

server {
    listen 80;
    listen [::]:80;
    server_name lahautagent.lahautagency.fr;
    return 301 https://$host$request_uri;
}
