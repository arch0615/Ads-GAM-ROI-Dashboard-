# Use Cases

Workflows the system supports, framed as user stories.

## 1. First-time setup

1. Owner receives login credentials (seeded from env on first boot).
2. Signs in, lands on empty dashboard.
3. Goes to **Integrations → Google Ads** and clicks *Connect account*.
4. Redirected to Google OAuth consent screen. Approves.
5. Back on our site, callback exchanges the code for a
   `refresh_token`. If the account is an MCC, all child serving
   accounts are discovered and inserted into `google_accounts`.
6. Goes to **Integrations → Google Ad Manager** and uploads the
   service-account JSON downloaded from Google Cloud Console. Enters
   the network code.
7. Clicks *Sync now* on both. First sync backfills ~30 days.
8. Financial calendar and campaigns list start showing data.

## 2. Daily review

1. Any team member signs in.
2. Sees the tenant switcher (if member of more than one tenant).
3. Financial calendar defaults to the last 7 days. Filters:
   site, account, campaign, custom date range.
4. Grid cells show spend / revenue / profit / ROI per day; clicking
   a cell drills into per-campaign detail.
5. Bottom KPIs: total spend, total revenue, total profit, blended ROI.

## 3. Campaign review

1. From the calendar, click a campaign row to open its detail page.
2. See daily spend/revenue/ROI trend chart.
3. Table of ad groups → creatives → placements, each with its own ROI.
4. Change target CPA inline (writes to Google Ads via the API).
5. Restart button re-enables a paused campaign.
6. History tab lists every action taken on this campaign with
   timestamp and actor.

## 4. Placement Cleanup

1. Owner or admin opens **Placement Cleanup**.
2. Sees a table of URLs from `gam_url_revenue` with ROI < threshold,
   sorted worst-first. Threshold configurable per tenant.
3. Selects one or many URLs and clicks *Negate*.
4. System writes negative-keyword criteria at the Google Ads campaign
   level via the API.
5. Each negation is logged in `placement_actions` for audit.
6. Toggle *Auto-mode ON* to let the system negate placements below
   the ROI threshold automatically on every sync. Auto-mode is
   tenant-scoped and off by default.

## 5. Traffic Manager

1. Admin opens **Traffic Manager**.
2. Existing rules listed with their state (ON/OFF/DRY-RUN).
3. Create a rule via a form:
   - **Trigger**: e.g. `campaign.roi_7d < -20% AND campaign.spend_7d > $50`
   - **Action**: pause the campaign, or lower budget by X%, or notify
   - **Mode**: OFF / DRY-RUN / LIVE
4. Rules evaluate on every sync completion.
5. **DRY-RUN** mode: proposed actions are inserted into `rule_runs`
   as `proposed`, not executed. Admin reviews and clicks *Apply*
   to run them.
6. **LIVE** mode: actions execute automatically and are recorded in
   `rule_runs` as `applied`.
7. Every rule run keeps an audit trail: rule id, trigger snapshot,
   action taken, actor (`rule:<id>` or the user who applied it),
   result.

## 6. Multi-tenant / multi-account

- One user can belong to multiple tenants at different roles.
- Tenant switcher in the header.
- Every API request carries `?tenant_id=` or `:tenantId` in the path.
- Adding new MCCs / GAM networks is a normal Integrations flow — no
  code change.

## 7. Auto-sync

- Background scheduler runs on a cron.
- Every N minutes: for each connected Google Ads account, pull spend
  metrics for today + the previous 3 days (backfill window). For each
  GAM network, pull campaign revenue + URL revenue for the same
  window.
- Sync results write to `sync_state` so the UI can badge freshness.

## 8. User management (owner / admin only)

1. **Settings → Users** shows the tenant's users.
2. Owner or admin invites a new user by email + role. If the email is
   new, they set an initial password; if it already exists on the
   platform, the user is attached to this tenant at the given role.
3. Change role: bumps rank. Cannot demote the last owner.
4. Reset password: bcrypt hash rewritten.
5. Remove: unlinks from tenant. Cannot remove yourself or the last
   owner.

## Non-goals for MVP

- ROAS metric (Julio explicitly rejected — ROI only).
- GAM pricing intelligence / Match Rate analysis (phase 2).
- Facebook/Meta or Analytics integration.
- Mobile app.
