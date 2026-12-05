# NPM Plus

Screenshots and a feature tour are in the [README](README.md#whats-new-in-npm-plus).

NPM Plus adds security, monitoring and alerting to the standard Nginx Proxy Manager features. The new pages are
visible to admins only.

| Page | What it does |
| --- | --- |
| **Monitoring → Live Traffic** | Real-time requests/sec by status class, response time, error rate, bandwidth, top hosts / client IPs / paths, and a live request feed with one-click IP banning (the tables freeze while the pointer is over them). Windows: 1m to 1h. Charts scroll continuously with data pushed every second over Server-Sent Events (see [Live updates](#live-updates)). **Exclusions** hide internal traffic such as heartbeats by client IP/network, domain or path; auto-ban still checks it. |
| **Monitoring → Uptime Monitors** | Checks proxy-host upstreams (or their public URL), any HTTP(S) URL, or a TCP port. Shows status, recent checks, 24h/30d uptime and latency, plus history charts. **Monitor all proxy hosts** creates a monitor for every proxy host in one click. |
| **Monitoring → Notifications** | Alert channels: Email (SMTP), Telegram, Discord, Slack, Microsoft Teams (Workflows), ntfy, Gotify, Pushover, or a signed JSON webhook. Events: monitor down, monitor recovered, IP banned, certificate expiring. Each channel can customize its message with `{{placeholder}}` templates (email: HTML or text, subject, body; others: title, message), rendered by `backend/lib/plus/notification-template.js`. |
| **Security** | Manual IP/CIDR ban list with expiry, plus fail2ban-style **auto-ban**: banned when there are too many error responses or exploit-path probes (`/.env`, `/wp-login.php`, `/.git/` …) in a time window. Repeat offenders get longer bans. Whitelist and private-network bypass are included. |
| **Security → GeoIP** | Optional. Downloads DB-IP Lite (default, no account) or MaxMind GeoLite2 (account ID + license key) city and ASN databases into `/data/geoip`, refreshes them when out of date (checked every 6 h), and adds a `geo` object (country, region, city, ASN, organisation) to bans, Live Traffic top IPs / recent requests and ban notifications. The `.mmdb` reader is `backend/lib/plus/mmdb.js` (reads from disk on demand, no dependency). |
| **Security → GeoIP → Country blocking** | Block listed countries, or allow only listed countries, with 403 or 444. Enforced by nginx's GeoIP2 module (in the base image, loaded by the s6 prepare script unless `root_top.conf` already loads it) reading `/data/geoip/city.mmdb`. Generated files: `/data/nginx/security/geoip.conf` and `block.conf` (`backend/lib/plus/block-config.js`). |
| **Access Lists → Rules** | A comment on every allow/deny line (stored in `access_list_client.comment`, shown in the UI only, never written to nginx config). |
| **Hosts → Delete** | The delete dialog for proxy, redirection and 404 hosts and streams offers to delete the host's SSL certificate too (`src/modules/HostCertificate.tsx`). The backend keeps a certificate that another host still uses. |
| **Dashboard** | Shows monitor health, req/s, error rate, active bans and a 15-minute traffic chart. |

## How it works

```
             ┌──────────── nginx ────────────┐
 client ───► │ geo $npm_banned → 403 if set  │ ───► upstream
             │ access_log syslog:udp:5140    │
             └───────────────┬───────────────┘
                             │ JSON per request (UDP, never blocks nginx)
                             ▼
             ┌──────────── backend ──────────┐
             │ traffic collector (in memory) │──► Live Traffic API
             │ auto-ban engine ──────────────┼──► /data/nginx/security/banned.geo + nginx reload
             │ uptime scheduler ─────────────┼──► monitor / monitor_check tables
             │ notifier ◄── events ──────────┼──► Telegram, Teams, email, …
             └───────────────────────────────┘
```

- **No extra containers.** Everything runs inside the existing NPM image and backend process.
- **Bans are enforced by nginx itself** through a `geo` map, so a banned client gets `403` before it reaches
  your upstream. Stream hosts use a `deny` list. Ban changes are batched into a single `nginx -s reload`.
- **Traffic data stays in memory** (per-second buckets for 1 hour, plus the last 50,000 requests). Nothing
  new is written to disk, and the existing per-host log files are unchanged.
- **Upgrade safe.** The new tables are created by one additive migration (`20261129120000_npm_plus.js`).
  Existing host configs are regenerated once on first start so they pick up the new snippet.

### Live updates

The Traffic page and the dashboard chart get their data from `GET /api/traffic/stream`, a Server-Sent Events
stream that sends the `/api/traffic/live` object once a second.

- **Backend** (`backend/routes/plus.js`): checks permission before opening the stream, ticks just after each
  second boundary, and ends the stream after 5 minutes so the client reconnects with a current token.
  `Cache-Control: no-transform` keeps `compression()` from buffering it; `X-Accel-Buffering: no` turns off nginx
  buffering, and the admin server passes that header on (`proxy_pass_header` in `production.conf.template`), so an
  NPM Plus proxy host in front of port 81 streams too.
- **Series** (`backend/internal/traffic.js`): only complete buckets aligned to the step (1 s for windows up to 5m,
  3/6/12 s for 15m/30m/1h), plus a few before the window. A point never changes once sent. `totals` and `rps`
  are summed per second over the exact window.
- **Client** (`useTrafficLive` in `frontend/src/hooks/usePlus.ts`): reads the stream with `fetch` (to send the
  `Authorization` header) and writes each event into the React Query cache. It polls every 2 seconds instead while
  the stream is down or no event has arrived for 3 seconds, backs off reconnects up to 30 seconds, and closes the
  stream while the tab is hidden or updates are paused.
- **Chart** (`frontend/src/components/Plus/TimeChart.tsx`): time-based x-axis. Data is drawn once per update and
  placed with an SVG transform that a `requestAnimationFrame` loop moves every frame, so it scrolls without
  re-rendering; y-scale changes ease in. The right edge runs one bucket plus 3.5 s behind the server clock
  (`liveTrafficChart`), so new points are loaded before they scroll in. It holds still while hovered or paused and
  doesn't animate with `prefers-reduced-motion`. Stacked lines are drawn last layer first, so an empty layer
  never colors the top edge.
- **Another reverse proxy in front of port 81** (not NPM Plus) may buffer the stream. The charts then fall back
  to 2-second polling; `proxy_buffering off;` for `/api/traffic/stream` restores live updates.

### Files touched in the image

| File | Change |
| --- | --- |
| `docker/rootfs/etc/nginx/nginx.conf` | includes `conf.d/include/npm-plus.conf` (http) and `/data/nginx/security/stream.conf` (stream) |
| `docker/rootfs/etc/nginx/conf.d/include/npm-plus.conf` | `npm_traffic` log format, `$npm_ban_raw` geo map, includes the generated `geoip.conf` and `block.conf` (`$npm_country_action`, `$npm_block`, legacy `$npm_banned`) |
| `docker/rootfs/etc/nginx/conf.d/default.conf` | declares `$npm_host_ref` |
| `backend/templates/_npm_plus.conf` | sets `$npm_host_ref`, returns 444/403 from `$npm_block`, traffic feed; included by proxy, redirection and 404 host templates |
| `docker/rootfs/.../prepare/20-paths.sh` | creates `/data/nginx/security` and default ban/country files; writes `/etc/nginx/modules/npm-plus-geoip2.conf` to load the GeoIP2 module unless `root_top.conf` already does |

## Configuration

| Env var | Default | Meaning |
| --- | --- | --- |
| `NPM_TRAFFIC_ENABLED` | `true` | Set `false` to turn off the live traffic collector (auto-ban depends on it). |
| `NPM_MONITOR_RETENTION_DAYS` | `30` | How long uptime check history is kept. |
| `NPM_UPDATE_REPO` | `arvage/nginx-proxy-manager` | GitHub repo whose releases the footer's "Update available" notice checks. No releases means no notice. |

Releases and image tags are described in the [README](README.md#releases).

The collector listens on `udp://127.0.0.1:5140` inside the container. This port is not exposed.

### Auto-ban defaults

- 40 responses with status 400/401/403/404/405/444 **or** 5 exploit-path requests within 60 seconds results in a one-day ban
- Repeat bans double in length, up to 7 days
- About 90 built-in exploit/scanner paths: secrets and VCS folders (`/.env`, `/.git/`, `/.ssh/` …), database dumps,
  WordPress/PHP probes, webshells, Log4Shell (`${jndi:`), path traversal, Java consoles, router/VPN appliance CVEs and
  more. They are matched against the raw and the URL-decoded URI, so encoded probes (`%2e%2e%2f`) are caught too.
- Upgrading keeps your list: new built-in paths are added once, paths you removed stay removed, and a ban length left
  at the old 60-minute default moves to one day.
- Private networks (10/8, 172.16/12, 192.168/16, 100.64/10, loopback, ULA) are never auto-banned
- Whitelist: `127.0.0.1`, `::1`

If you host WordPress, remove `/wp-login.php` and `/xmlrpc.php` from the exploit paths list. Do the same for any
other listed path your own apps use (for example `/adminer`, `/manager/html` or `/solr/admin/`).

> If NPM sits behind another proxy or a CDN, make sure the real client IP reaches nginx (NPM already trusts
> Cloudflare/CloudFront ranges and private networks). Otherwise every request appears to come from the
> front proxy, and that proxy is the IP that gets banned.

## API

All endpoints need an admin token (`Authorization: Bearer …`).

| Method | Path | |
| --- | --- | --- |
| GET/POST | `/api/security/bans` | list / create `{ ip, reason, duration_minutes, response: 403\|444, hosts: [proxy host ids] }` (0 minutes = permanent, no hosts = everywhere) |
| DELETE | `/api/security/bans/:id` | unban |
| GET/PUT | `/api/security/settings` | auto-ban rules and whitelist |
| GET | `/api/security/stats` | counts |
| GET/POST | `/api/monitors` | list (with uptime and heartbeats) / create |
| GET/PUT/DELETE | `/api/monitors/:id` | |
| GET | `/api/monitors/:id/checks?hours=24` | history |
| POST | `/api/monitors/:id/check` | run a check now |
| POST | `/api/monitors/sync-proxy-hosts` | add a monitor for every proxy host |
| GET/POST | `/api/notifications/channels` | secrets are masked as `********` in responses |
| PUT/DELETE | `/api/notifications/channels/:id` | send `********` back to keep a stored secret |
| POST | `/api/notifications/channels/:id/test`, `/api/notifications/channels/test` | send a test message |
| GET/PUT | `/api/notifications/settings` | `{ cert_expiry_days }` |
| GET | `/api/traffic/live?window=300&host=` | live statistics (window: 60, 300, 900, 1800, 3600) |
| GET | `/api/traffic/stream?window=300&host=` | the same statistics pushed once a second (Server-Sent Events); ends after 5 minutes so the client reconnects |
| GET/PUT | `/api/traffic/settings` | exclusion list `{ exclude_ips, exclude_hosts, exclude_paths }` |
| GET | `/api/traffic/overview` | monitor summary for the dashboard |
| GET/PUT | `/api/geoip/settings` | `{ enabled, provider: dbip\|maxmind, maxmind_account_id, maxmind_license_key }` plus database status |
| POST | `/api/geoip/update` | download the databases now (runs in the background) |
| GET | `/api/geoip/lookup?ip=` | location of one address |

The endpoints are described in the OpenAPI schema (`backend/schema`, tags `security`, `monitors`,
`notifications` and `traffic`), served at `/api/schema`.

## Building and running

The `NPM Plus image` GitHub Action tests every push and publishes
`ghcr.io/<owner>/nginx-proxy-manager`: `X.Y.Z`, `X.Y`, `X` and `latest` for releases, plus branch-name and
`sha-` tags for every build.

```yaml
services:
  npm:
    image: ghcr.io/arvage/nginx-proxy-manager:latest
    restart: unless-stopped
    ports: ["80:80", "443:443", "81:81"]
    volumes:
      - ./data:/data
      - ./letsencrypt:/etc/letsencrypt
```

Existing NPM installs: point the `image:` at NPM Plus and recreate the container. Your data volume is
migrated in place.

Local build:

```bash
cd frontend && yarn install && yarn locale-compile && yarn build && cd ..
docker build -f docker/Dockerfile -t npm-plus .
```

## Known limits / next steps

- Traffic statistics reset when the backend restarts (they are kept in memory by design).
- Country flags are SVGs from `country-flag-icons` (the language picker's set), not emoji, because Windows has no
  flag emoji.
- Rolling back to the stock image needs a restore of the pre-upgrade `data` backup (or a config
  regeneration), because generated host configs reference `$npm_banned` and the `npm_traffic` log format.
- New UI strings are translated into English, Estonian, Vietnamese, Portuguese and Brazilian Portuguese. Other
  languages show English for now.
- Ideas: per-host rate limits, a public status page, CrowdSec bouncer integration.
