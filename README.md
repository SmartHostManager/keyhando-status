# KeyHando status

A static, bilingual status page built and hosted independently of the services it monitors. GitHub Actions performs public checks, stores a compact snapshot in Git, builds the page and deploys it to GitHub Pages. There is no database, application server, tracking, or runtime package dependency. Node.js 20 or later is required; the workflow uses Node 22.

## Local use

```sh
npm test
npm run preview
python -m http.server 8080 --directory preview
```

Alternatively, run `node scripts/build.mjs --sample` to generate the preview without npm. On Windows, use `npm.cmd` if PowerShell blocks `npm.ps1`. If a sandbox prevents the test runner from spawning workers, Node versions that support it can run the same suite with `node --test --test-isolation=none`.

Open <http://localhost:8080/> for French or <http://localhost:8080/en/> for English. The preview uses sample data, including a degraded day and a resolved incident. It does not perform network checks. `npm run build` builds the real data into `site/`; `npm run check` probes configured public URLs and updates `data/`. Serve generated files over HTTP for the browser to fetch the current status.

The light and dark logo SVGs, Poppins 600 Latin and Latin Extended fonts, and their license were copied unchanged from `web/site/assets/brand/` and `web/site/assets/fonts/` on the `claude/site-v4-lot6-2026-12` branch of `keycafe-saas`. The page makes no external font request.

## Monitoring and storage

The workflow is scheduled four times an hour (minutes 7, 22, 37 and 52) and on manual dispatch, but GitHub Actions schedules are best effort: under the earlier five-minute schedule, runs were 3 to 9 hours apart. The page therefore promises no frequency; the displayed last-check time is what matters, and this service is not a substitute for paging or a contractual availability monitor.

What the page says is what was measured (22/12/2026). Under each component: the rate of successful checks, their counts, and the real period ("since December 17, 2026", or "over 90 days" once 90 days hold data). A component without measures shows "No data" and no percentage. In `status.config.json`: `hidden: true` removes a component from the page and from the probes (its code and its stored days are kept; use it for a service not open to customers in production); `since: YYYY-MM-DD` starts a component's displayed history that day, for a component whose measured address changed (set it to the day after the change is published, so no day mixes two addresses); `also: [{url, expectedStatuses}]` lists further addresses that must all answer for the component to pass. The pages carry `noindex, nofollow` and `robots.txt` has the rules of the website (one payment review robot allowed, every other robot closed, no sitemap); GitHub Pages cannot send an `X-Robots-Tag` header. A single failed check does not change a healthy component; two consecutive failures mean degraded, and three or more mean outage. Requests time out after ten seconds. The API, site, customer area and guest link use public endpoints. The cabinet component combines its configured public supplier feeds and takes their worst reported state. Email notifications have no public probe: they are treated as operational unless an open incident overrides them. This does not verify email delivery.

The workflow restores `data/` from the `status-data` branch, performs checks, builds the page and replaces that branch with a **single parentless commit** containing only the latest `data/` snapshot. It never rewrites `main`. A force-with-lease prevents an unexpected concurrent branch change from being silently overwritten; workflow concurrency also serializes runs. Do not protect `status-data` against force pushes or write to it manually. The first run creates it. GitHub may retain unreachable old objects temporarily before garbage collection, so a single reachable commit is not a guarantee of immediate physical storage reclamation.

`data/current.json` contains the current state and only today's raw results. `data/daily/YYYY-MM.json` contains per-component daily check counts, failures, worst latency and state, with records kept for 90 days. Missing days are displayed as no data rather than inferred uptime. The data branch is generated output; application code, configuration and incident files live on `main`. Do not commit credentials or private endpoints: this is a public repository.

## Incidents and maintenance

Create `incidents/YYYY-MM-DD-short-slug.md` on `main`. Use UTF-8 and this front matter format. Component IDs must match `status.config.json`; updates should have ISO 8601 UTC timestamps. The latest update determines whether an incident is open, and an open incident overrides the affected components' automatic state. Resolve it with a final `resolved` update. `impact` is `minor`, `major`, or `maintenance`; use `maintenance` for planned work. The next scheduled or manually dispatched run publishes the change.

```md
---
title_fr: Interruption de l'espace client
title_en: Customer area interruption
components: [app]
impact: minor
updates:
  - at: 2026-12-17T09:00:00Z
    state: investigating
    message_fr: Nous recherchons la cause du problème.
    message_en: We are investigating the issue.
  - at: 2026-12-17T10:00:00Z
    state: resolved
    message_fr: Le service fonctionne normalement.
    message_en: Service is operating normally.
---
```

Allowed update states are `investigating`, `identified`, `monitoring`, and `resolved`. For planned maintenance, add `scheduled_at: 2026-12-20T09:00:00Z` to the front matter. Before that time, it appears as planned maintenance without overriding component state; once it begins, it overrides the affected components until resolved. Keep both languages current. The incident title and messages are public. Do not put secrets, private URLs, customer information or supplier names in incidents.

## Publish after review

No repository, DNS record or cloud resource is created by this project. After review, the lead should:

1. Create a **public** GitHub repository, push `main`, and leave this workflow on the default branch. Do not use a repository name that exposes private information.
2. In repository Settings → Actions → General, allow GitHub Actions and grant the workflow token read and write repository permissions. The workflow needs `contents: write` for the generated data branch. Leave force pushes available for `status-data`.
3. In Settings → Pages, choose **GitHub Actions** as the source. The deployment job requires `pages: write` and `id-token: write`; the latter is required by the official Pages deployment action for its OIDC token. Approve or configure the `github-pages` environment if the repository uses deployment protection rules.
4. Configure `status.keyhando.com` as the custom domain in Pages settings. Create a DNS CNAME record named `status` pointing to the GitHub Pages host `<account-or-organization>.github.io` (not to a repository path). Allow DNS and certificate provisioning to finish, then enable HTTPS in Pages. The `CNAME` file alone does not configure the custom domain in GitHub.
5. Review `status.config.json`, especially the API origin and prelaunch targets. The API bases follow the environment-specific relay configuration in the source project's `tests/keyhando-infra.test.ts`; the health path is defined in `src/server/health/handler.ts`. Verify that the health route is actually deployed and reachable through each relay: the existence of the route in source does not establish its deployment. In Actions, run **Monitor and publish status** on `main` with **Run workflow**. Confirm the run creates `status-data`, deploys successfully, and that both language pages, feed links and the reported check time work on the custom domain.

GitHub Pages and Actions must remain available for this independent status page to update and be served.

## Switch to production

In `status.config.json`, verify the `production` URLs for every HTTP component, including the API relay origin and health path, then set the top-level `prelaunch` flag to `false`. Commit the change to `main` and dispatch the workflow or wait for the next scheduled run. Confirm the deployed page reflects the production endpoints. Set the flag back to `true` if the prelaunch endpoints should be monitored again. Switching targets retains the existing daily history, so interpret the launch day's aggregate accordingly.

## Add a cabinet manufacturer

For another compatible public Statuspage v2 summary feed, add an object to the `cabinets` component's `sources` array in `status.config.json` with its public `url` and the exact `components` names returned by that feed. The worst state across all configured sources determines the cabinet state. Review the feed and component names, run the tests, then dispatch a workflow and inspect the output. Do not add credentials or private URLs. A source with a different format, or the planned internal integration-health source, requires additional probe code; the latter is a TODO and is not implemented.

## Email subscriptions

Email subscription is intentionally not available yet. TODO: connect the site's forms API and expose the subscription button only when that integration exists. Atom feeds provide subscriptions in the meantime: `/feed.xml` in French and `/en/feed.xml` in English.
