# Deploy Guide

Target: Ubuntu 24.04 VPS.

## One-time VPS provisioning

Already done on 173.208.138.73. Node 20, PostgreSQL 16, nginx, PM2,
UFW, fail2ban, key-only SSH. Redo on a fresh box by running the same
apt install list plus:

```bash
sudo systemctl mask apt-daily.timer apt-daily-upgrade.timer   # avoid apt-lock war
sudo ufw allow 22,80,443/tcp && sudo ufw enable
```

## Postgres role + database

```bash
sudo -u postgres createuser --pwprompt roi_dashboard
sudo -u postgres createdb -O roi_dashboard roi_dashboard
```

Grants:

```bash
sudo -u postgres psql -d roi_dashboard -c "GRANT ALL ON SCHEMA public TO roi_dashboard;"
```

## Repo clone + secrets

```bash
cd /home/administrator
git clone git@github.com:arch0615/Ads-GAM-ROI-Dashboard-.git roi-dashboard
cd roi-dashboard/backend
cp .env.example .env
# Then edit .env — DB creds, JWT_SECRET, GOOGLE_ADS_* and GAM_*.
```

Generate `JWT_SECRET`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## First install + migrate + build

```bash
cd /home/administrator/roi-dashboard
(cd backend && npm ci --omit=dev)
(cd backend && npm run migrate)
(cd frontend && npm ci && npm run build)
```

## PM2 boot

```bash
cd /home/administrator/roi-dashboard
pm2 start ecosystem.config.js
pm2 save
pm2 startup systemd -u administrator --hp /home/administrator
# then run the su-c command it prints
```

## Nginx

```bash
sed 's/{{DOMAIN}}/roi.example.com/g' deploy/nginx.conf.template \
  | sudo tee /etc/nginx/sites-available/roi-dashboard >/dev/null
sudo ln -sfn /etc/nginx/sites-available/roi-dashboard /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

## HTTPS

```bash
sudo certbot --nginx -d roi.example.com
```

The certbot plugin rewrites the server block to add TLS and 301
redirect from 80 → 443, and installs the renewal cron.

## Google Ads OAuth callback

In Google Cloud Console → APIs & Services → Credentials → the OAuth
2.0 Client ID used for this app → add to Authorized redirect URIs:

```
https://roi.example.com/api/oauth/google-ads/callback
```

Set `GOOGLE_ADS_REDIRECT_URI` in `.env` to the same value and
`pm2 reload roi-api --update-env`.

## Auto-deploy from CI

`.github/workflows/deploy.yml` handles push-to-main. Required GitHub
Actions secrets:

```
VPS_HOST         173.208.138.73
VPS_USER         administrator
DEPLOY_SSH_KEY   private key whose public half is in
                 /home/administrator/.ssh/authorized_keys on the VPS
```

## Sanity checks

```bash
curl -s http://127.0.0.1:4000/health           # -> ok
curl -s http://127.0.0.1:4000/health/db        # -> {"ok":true}
pm2 list                                       # roi-api online
sudo -u postgres psql -d roi_dashboard -c "\dt"# lists your tables
```
