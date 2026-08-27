# Ads × GAM ROI Dashboard

A web dashboard that cross-references Google Ads spend with Google Ad
Manager revenue via UTM parameters to calculate real ROI at every
level — campaign, ad group, creative, and placement.

## What it does

Connects to Google Ads and Google Ad Manager, pulls spend and revenue,
matches them by the UTM tags already set on your campaigns, and shows
what's actually profitable.

Built for advertisers who run traffic across multiple Google Ads
accounts (MCCs) and multiple GAM networks.

## Features

- **Multi-user** with Admin / Owner / employee roles
- **Multi-MCC + multi-GAM** support from day one
- **Auto-sync** Google Ads + GAM throughout the day
- **Financial calendar** — daily spend / revenue / profit / ROI, with
  filters by site, account, campaign, period
- **Placement Cleanup** — find bad placements by ROI and negate them
  in Google Ads via the API
- **Traffic Manager** — rule-based automation (pause bad campaigns,
  adjust budgets) with a preview-first "dry-run" mode

## Attribution model

Every Google Ads campaign uses this UTM pattern on the final URL:

```
utm_source=google
utm_campaign={campaignid}
utm_adgroup={adgroupid}
utm_content={creative}
utm_placement={campaignid}_{placement}
```

The dashboard matches Ads spend to GAM revenue by these IDs (not
names) so campaign renames never break attribution.

Primary metric: **ROI = (revenue − spend) / spend**. Not ROAS.

## Stack

- **Frontend**: React + Vite
- **Backend**: Node.js + Express
- **Database**: PostgreSQL
- **Process manager**: PM2
- **Reverse proxy**: nginx

## Repository layout

```
backend/          Express server, API routes, sync workers
backend/migrations/  SQL schema migrations, applied in order
frontend/         React SPA
.github/workflows/   Auto-deploy on push to main
ecosystem.config.js  PM2 process definitions
```

## Local development

Requirements: Node.js 20+, PostgreSQL 16+, npm.

```bash
# Backend
cd backend
npm install
cp .env.example .env      # then edit credentials
npm run migrate           # applies migrations
npm run dev

# Frontend
cd frontend
npm install
npm run dev
```

## Deployment

Push to `main` triggers `.github/workflows/deploy.yml`, which SSHes
into the production VPS, pulls, installs, and reloads PM2. Details in
that workflow file.
