# Page Architecture

React SPA. React Router v6. Every route below `/` requires an
authenticated session. `/login` is the only public route.

## Route map

```
/login                                    Login form
/                                         Redirect → /calendar
/calendar                                 Financial calendar (default)
/campaigns                                Campaigns list
/campaigns/:campaignId                    Campaign detail (tabs: overview, ad groups, creatives, placements, history)
/placements                               Placement Cleanup
/traffic-manager                          Rules + review queue
/traffic-manager/rules/new                Create rule
/traffic-manager/rules/:id                Edit rule
/integrations                             Google Ads + GAM connection list
/integrations/google-ads/callback         OAuth landing (shows connect result)
/settings/users                           User management (admin+)
/settings/profile                         Change own password
```

## Layout shell

- **Header**: brand, tenant switcher (visible when the user belongs
  to more than one tenant), user menu (email → profile / sign out).
- **Sidebar** (collapsible on narrow screens): Calendar, Campaigns,
  Placements, Traffic Manager, Integrations, Settings.
- **Main**: page content.

All roles see the same sidebar; admin-only pages return 403 from the
API when a viewer opens them, and the UI hides the *edit/create*
controls when `activeRole === 'employee'`.

## Page notes

### Login

- Email + password form.
- Redirects to the requested URL after auth (from
  `location.state.from`).

### Calendar

- Filters at top: date range presets (Today, Yesterday, Last 7d,
  Last 30d, custom), google_account, campaign search box.
- Grid: rows = days, cols = KPI (spend, revenue, profit, ROI). Row
  click → detail modal listing the campaigns that contributed.
- Bottom KPI strip: totals across the visible window.

### Campaigns

- Table with the columns Julio requested (from the screenshot he
  sent):
  Health · Start spend · Age · Last action · Spend · Revenue · Profit
  · ROI · Match rate · Pause action · Conv. rate · History action ·
  Impressions · CPM · CPA (editable) · Restart button · URL ·
  Uses-URL count.
- Per-row inline edit for target CPA.
- Column personalization panel (show/hide, drag to reorder, save as
  a named view).
- Server-side pagination for tenants with 500+ campaigns.

### Campaign detail

- Header: name, status, budget, target CPA, quick actions.
- Tabs:
  1. **Overview** — daily spend / revenue / ROI chart + summary
     numbers.
  2. **Ad groups** — table with per-ad-group metrics.
  3. **Creatives** — grid of creatives with per-creative ROI.
  4. **Placements** — URLs / domains with metrics; negate button.
  5. **History** — chronological list of actions.

### Placement Cleanup

- Threshold form (min spend, ROI cutoff, days).
- Candidates table sorted worst ROI first.
- Bulk select + Negate.
- Actions log below.
- Auto-mode toggle (admin+) with an explainer.

### Traffic Manager

- Two tabs:
  1. **Rules** — list of rules with ON / OFF / DRY-RUN state.
  2. **Review queue** — proposed actions from dry-run rules with
     Apply / Dismiss per row.
- New/edit rule form uses a JSON editor for the trigger + a
  structured action selector (Pause / Adjust budget / Notify).

### Integrations

- Two cards: Google Ads, Google Ad Manager.
- Ads card: list of connected accounts + *Connect account* button
  (opens OAuth). Per-account: *Sync now*, *Disconnect*.
- GAM card: list of connected networks + *Add network* button
  (opens upload form for the service-account JSON + network code).

### Settings

- **Users** (admin+): table with role + last login. Invite modal.
  Row actions: change role, reset password, remove.
- **Profile**: change own password.

## State management

- React Context for auth (already in `src/context/AuthContext.jsx`).
- Data-fetching pattern: page-local `useEffect` + `fetch` via
  `src/lib/api.js`. No global data cache library today — the API
  surface is small enough that keeping it stupid works. If we hit
  cross-page cache pain we swap in TanStack Query later.
