<p align="center">
	<img src="frontend/public/images/logo-text-horizontal.svg" alt="NPM Plus" width="320">
	<br><br>
	<a href="https://github.com/arvage/nginx-proxy-manager/actions/workflows/npm-plus-image.yml">
		<img src="https://img.shields.io/github/actions/workflow/status/arvage/nginx-proxy-manager/npm-plus-image.yml?branch=main&style=for-the-badge&label=build">
	</a>
	<a href="https://github.com/arvage/nginx-proxy-manager/releases/latest">
		<img src="https://img.shields.io/github/v/release/arvage/nginx-proxy-manager?style=for-the-badge&label=release">
	</a>
	<a href="https://github.com/arvage/nginx-proxy-manager/pkgs/container/nginx-proxy-manager">
		<img src="https://img.shields.io/badge/image-ghcr.io-blue.svg?style=for-the-badge&logo=docker&logoColor=white">
	</a>
</p>

# Nginx Proxy Manager — NPM Plus

NPM Plus keeps everything Nginx Proxy Manager does (easy reverse proxying with free SSL, no nginx knowledge
needed) and adds what you need to **run** a proxy in production: a live traffic dashboard, uptime monitoring with
down detection, alerts, IP banning with automatic blocking of scanners and brute-force attempts, and GeoIP with
country blocking.

It runs in the same single container and data volume, and it's a drop-in replacement for an existing NPM install.
See the feature tour on the [NPM Plus website](https://arvage.github.io/nginx-proxy-manager/).

### Highlights

| Feature | What you get |
| --- | --- |
| [**Live traffic dashboard**](#live-traffic) | Requests/sec by status code, response times, bandwidth, top hosts, IPs and paths, live request feed |
| [**Uptime monitors**](#uptime-monitors-down-detector) | Down detection for proxy hosts, URLs and TCP ports, with uptime % and response-time history |
| [**Notifications**](#notifications) | Alerts by email, Telegram, Teams, Slack, Discord, ntfy, Gotify, Pushover or webhook |
| [**IP banning and auto-ban**](#security-ip-banning-and-auto-ban) | Manual bans (403 or drop the connection, on every host or chosen ones) plus fail2ban-style blocking of ~90 known scanner paths and brute force, enforced by nginx |
| [**GeoIP and country blocking**](#security-ip-banning-and-auto-ban) | Country, city and network owner for every banned and live IP; block or allow whole countries |
| [**Access list rule comments**](#access-list-rule-comments) | A note on every allow/deny line, so you know why each address is there |
| [**Dashboard overview**](#dashboard-overview) | Monitor health, traffic, error rate and active bans at a glance |
| **Own releases** | NPM Plus has its own version numbers; the app's "Update available" notice follows [this repo's releases](https://github.com/arvage/nginx-proxy-manager/releases) |

- [What's new in NPM Plus](#whats-new-in-npm-plus)
- [Quick Setup](#quick-setup)
- [Upgrading an existing NPM install](#upgrading-an-existing-npm-install)
- [Moving from jc21/mariadb-aria to the official MariaDB image](#moving-from-jc21mariadb-aria-to-the-official-mariadb-image)
- [Technical details (NPM-PLUS.md)](NPM-PLUS.md)

## What's new in NPM Plus

All new pages are for admins only and live under **Monitoring** and **Security** in the top menu.

### Dashboard overview

Monitor health, requests per second, error rate, active bans and a 15-minute traffic chart, at a glance.

![Dashboard](assets/npm-plus/dashboard.png)

### Live traffic

Watch requests as they happen across every proxy host:

- Requests per second split by status code (2xx / 3xx / 4xx / 5xx), plus average response time, on charts that
  scroll smoothly in real time. The server pushes a new point every second (Server-Sent Events), and the page
  falls back to updating every 2 seconds if a proxy in between holds the stream back
- Bandwidth, error rate and unique visitors
- Top hosts, top client IPs and top paths. Click a host to filter, or ban an IP in one click
- A live feed of recent requests. The tables freeze while your pointer is over them, so you can ban an IP without
  chasing it
- **Exclusions** keep internal traffic (for example RustDesk heartbeats) off the dashboard, matched by client
  IP/network, domain or path. Auto-ban still checks excluded requests
- With GeoIP on, every client IP shows its country flag (hover for city and network owner), on every system
  including Windows
- Time windows from 1 minute to 1 hour

![Live traffic](assets/npm-plus/traffic.png)

### Uptime monitors (down detector)

- Monitor the **server behind a proxy host**, its **public URL**, any **HTTP(S) URL**, or any **TCP port**
  (databases, mail, SSH …)
- **Monitor all proxy hosts** adds a monitor for every proxy host in one click
- Status, recent-check heartbeat bar, 24-hour and 30-day uptime, and response time
- Configurable interval, timeout, accepted status codes, required keyword and failures-before-alert
- History view with response-time chart and a list of failed checks

![Uptime monitors](assets/npm-plus/monitors.png)

![Monitor history](assets/npm-plus/monitor-history.png)

### Security: IP banning and auto-ban

- **Ban any IP or network** (CIDR) from the Security page or straight from the traffic dashboard, with a choice of:
  - **Duration:** 1 hour, 6 hours, 1 day, 7 days, 30 days, permanent, or a custom length
  - **Response:** a `403 Forbidden` page, or **drop the connection** (nginx `444`) so scanners get nothing back
  - **Scope:** every host and stream, or only the proxy hosts you pick
- **Auto-ban** (fail2ban-style) blocks clients that probe for exploits or trigger too many errors within a time
  window. About 90 known scanner paths are built in (`/.env`, `/.git/`, `/wp-login.php`, `${jndi:`, path traversal,
  router and VPN exploits …), checked against the decoded URI too. Bans last a day by default
- Repeat offenders get longer bans automatically
- **Whitelist**, plus a switch that never auto-bans private networks, so you can't lock yourself out from the LAN
- Bans are enforced by nginx itself: banned clients get `403` (or a dropped connection) before they reach your app,
  and streams are covered too
- **GeoIP** (optional, **Security → GeoIP**): every banned IP and every client on Live Traffic shows its country,
  city and network owner, the ban dialog shows where an address is before you ban it, and ban notifications include
  the location (`{{data.location}}`, `{{data.country}}` …). Uses the free [DB-IP Lite](https://db-ip.com) databases
  with no account, or [MaxMind GeoLite2](https://www.maxmind.com/en/geolite2/signup) if you add your account ID and
  license key. Lookups run on your server; the databases (about 150 MB) are downloaded into `/data/geoip` and kept
  up to date automatically. It's off until you turn it on.
- **Country blocking** (needs GeoIP): block the countries you pick, or allow only the countries you pick, on every
  proxy, redirection and 404 host, with a 403 or a dropped connection. The whitelist and your LAN always get through,
  and IP bans are checked first. Streams (TCP/UDP) aren't covered by country rules.

![Banned IPs](assets/npm-plus/security-bans.png)

![Auto-ban settings](assets/npm-plus/security-settings.png)

![GeoIP and country blocking](assets/npm-plus/security-geoip.png)

### Notifications

Get alerted when a monitor goes down or recovers, when an IP is banned, or when a certificate is about to
expire (which usually means Let's Encrypt renewal is failing).

| Channel | |
| --- | --- |
| Email (SMTP) | Office 365, Gmail, any SMTP server |
| Telegram | Bot token + chat ID |
| Microsoft Teams | Teams Workflows webhook |
| Slack, Discord | Incoming webhooks |
| ntfy, Gotify, Pushover | Push notifications to your phone |
| Webhook | JSON POST, optionally signed with HMAC-SHA256 |

Each channel picks which events it receives, and every channel has a **Send test** button.

**Custom message format.** Open **Customize message format** on a channel to change what it sends:

- **Email:** choose HTML (a styled layout by default) or plain text, and set your own subject and body. An HTML
  body can be your own markup. Emails always include a plain-text version as well.
- **Other channels:** set your own title and message.

Templates use placeholders: `{{title}}`, `{{message}}`, `{{event}}`, `{{severity}}`, `{{time}}`, `{{details}}`
(all event details, one per line) and `{{data.<key>}}` for a single detail, such as `{{data.ip}}`,
`{{data.reason}}` or `{{data.name}}`. Leave a field empty to keep the default. Values are escaped in HTML
emails, so request data such as a hostname can't add markup.

```text
Subject: [{{severity}}] {{title}}
Body:    <h2>{{title}}</h2><p>{{message}}</p><p style="color:#888">{{time}}</p>
```

![Notification channel](assets/npm-plus/notification-channel.png)

### Access list rule comments

Every allow/deny line in an access list's **Rules** tab has a comment box, so a list like `10.0.0.0/8`,
`203.0.113.10`, `192.0.2.0/24` says *Office LAN*, *Admin VPN gateway*, *Old vendor range*. Comments are shown
in the UI only and are never written into the nginx config.

![Access list rule comments](assets/npm-plus/access-list-comments.png)

## Everything from Nginx Proxy Manager

- Beautiful and Secure Admin Interface based on [Tabler](https://tabler.github.io/)
- Easily create forwarding domains, redirections, streams, and 404 hosts without knowing anything about Nginx
- Free SSL using Let's Encrypt or provide your own custom SSL certificates
- Access Lists and basic HTTP Authentication for your hosts
- Advanced Nginx configuration available for super users
- User management, permissions, and audit log (NPM Plus actions are logged too)

> `armv7` is not supported. Images are built for `amd64` and `arm64`.

## Quick Setup

1. [Install Docker](https://docs.docker.com/install/)
2. Create a `docker-compose.yml`. Pick one of the two options below.
3. Bring up your stack: `docker compose up -d`
4. Log in to the Admin UI on port `81`: [http://127.0.0.1:81](http://127.0.0.1:81). The first start can take a
   little while because keys are generated.

### Option A: built-in database (SQLite), one container

Simplest setup. The database is a file inside `./data`, so backing up that folder backs up everything.

```yml
services:
  app:
    image: 'ghcr.io/arvage/nginx-proxy-manager:latest'
    restart: unless-stopped
    ports:
      - '80:80'
      - '81:81'
      - '443:443'
    volumes:
      - ./data:/data
      - ./letsencrypt:/etc/letsencrypt
```

### Option B: MariaDB, two containers

Uses the official [`mariadb`](https://hub.docker.com/_/mariadb) image. Change every password before the first start.

```yml
services:
  app:
    image: 'ghcr.io/arvage/nginx-proxy-manager:latest'
    restart: unless-stopped
    ports:
      - '80:80'
      - '81:81'
      - '443:443'
    environment:
      DB_MYSQL_HOST: 'db'
      DB_MYSQL_PORT: 3306
      DB_MYSQL_USER: 'npm'
      DB_MYSQL_PASSWORD: 'change-me-npm'
      DB_MYSQL_NAME: 'npm'
    volumes:
      - ./data:/data
      - ./letsencrypt:/etc/letsencrypt
    depends_on:
      db:
        condition: service_healthy

  db:
    image: 'mariadb:10.11'
    restart: unless-stopped
    environment:
      MARIADB_ROOT_PASSWORD: 'change-me-root'
      MARIADB_DATABASE: 'npm'
      MARIADB_USER: 'npm'
      MARIADB_PASSWORD: 'change-me-npm'   # must match DB_MYSQL_PASSWORD above
      MARIADB_AUTO_UPGRADE: '1'           # upgrades MariaDB's system tables when you change the image version
    volumes:
      - ./mariadb:/var/lib/mysql
    healthcheck:
      test: ['CMD', 'healthcheck.sh', '--connect', '--innodb_initialized']
      interval: 10s
      timeout: 5s
      retries: 5
```

`mariadb:10.11` is a long-term support release maintained until February 2028. Newer long-term releases (`11.8`,
`12.3`) also exist. With `MARIADB_AUTO_UPGRADE` set, moving up later is a one-line image change after a backup.

### Image tags

| Tag | What it is |
| --- | --- |
| `latest` | the newest [release](https://github.com/arvage/nginx-proxy-manager/releases). **Use this in production.** |
| `1.2.3`, `1.2`, `1` | a specific release, or the newest release in that minor/major series |
| `develop` | the latest commit on the `develop` branch. **Staging only**: see [Staging server](#staging-server) |
| `<branch-name>` | the latest commit on another branch, e.g. `feature-access-list-comments` |
| `sha-<commit>` | one specific commit |

If the package is private, run `docker login ghcr.io` first with a GitHub token that has the `read:packages` scope.

## Upgrading an existing NPM install

NPM Plus is a drop-in replacement: same container, same `data` volume, same database. It needs a few extra
database tables, which are created automatically on first start.

### 1. Back up everything

```bash
cd /path/to/your/compose/folder
sudo docker compose stop app
sudo tar czf npm-backup-$(date +%F).tar.gz data letsencrypt
```

**Using MySQL/MariaDB** (a `db` service in your compose file)? Back up the database too. It lives in its own
volume, not in `data`:

```bash
sudo docker compose exec -T db sh -c 'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --all-databases' > npm-db-$(date +%F).sql
```

If `mysqldump` isn't found, use `mariadb-dump`. If it complains about the password, see
[Finding the database root password](#finding-the-database-root-password).
The default SQLite database (`data/database.sqlite`) is already covered by the `tar` command.

### 2. Switch the image and start

In `docker-compose.yml`, change the `app` service image to `ghcr.io/arvage/nginx-proxy-manager:latest`, then:

```bash
sudo docker compose pull
sudo docker compose up -d
sudo docker compose logs -f app
```

### 3. Check the database upgrade

On first start NPM Plus upgrades the NPM database (adds its tables and the access list comment column) and
regenerates your host configs once. In the log you should see:

```
[Migrate  ] › ℹ  info      [npm_plus] Migrating Up...
[Migrate  ] › ℹ  info      [access_list_client_comment] Migrating Up...
...
NPM Plus: regenerated 10 host config(s)
Backend PID … listening on port 3000 ...
```

Your existing hosts, certificates, users and settings are not changed. If a host's config fails nginx's test it is
set aside and marked offline, exactly as when saving a host. Hosts that couldn't be regenerated are retried on the
next start.

### 4. MariaDB: upgrade its system tables (if you see `Incorrect definition of table mysql.…`)

If your `db` container was first created with an older MariaDB version, its log fills with errors like:

```
[ERROR] Incorrect definition of table mysql.column_stats: expected column 'hist_type' ...
[ERROR] Incorrect definition of table mysql.event: expected column 'definer' ...
```

These come from MariaDB itself, not NPM, and have nothing to do with NPM Plus, but it's a good time to fix them.
Run this once with the stack up, then restart the database:

```bash
sudo docker compose exec db sh -c 'mariadb-upgrade -uroot -p"$MYSQL_ROOT_PASSWORD"'
sudo docker compose restart db
```

On older images the tool is called `mysql_upgrade`. If root has no password inside the container,
`sudo docker compose exec db mariadb-upgrade -uroot` also works.

#### Finding the database root password

It's set on the `db` service in your compose file:

```bash
grep -n -i "ROOT_PASSWORD" docker-compose.yml          # MYSQL_ROOT_PASSWORD: 'npm'
sudo docker compose exec db env | grep -i root_password  # what the running container actually uses
```

If you see `MYSQL_ROOT_PASSWORD__FILE: /run/secrets/...`, the password is in the secrets file listed under
`secrets:` at the bottom of the compose file.

### 5. Things to check

**Behind another proxy or a CDN?** Make sure the real client IP reaches NPM; Cloudflare and private networks are
trusted out of the box. Otherwise every request appears to come from the front proxy, and auto-ban will ban that
proxy.

**Admin UI behind another reverse proxy?** If something other than NPM Plus proxies port 81, turn off response
buffering for `/api/traffic/stream` (in nginx: `proxy_buffering off;`) so the Traffic charts update live. Without it
they still work, updating every 2 seconds.

**Hosting WordPress?** Remove `/wp-login.php` and `/xmlrpc.php` from **Security → Auto-ban & whitelist →
Exploit / scanner paths**, or your own login attempts may count against you. The same goes for any other listed path
your own apps use, such as `/adminer` or Tomcat's `/manager/html`.

**Running a test copy next to production?** Certificate renewals will fail on the copy (Let's Encrypt reaches the
production server), and monitors/notifications configured on both will send duplicate alerts.

### Going back to the stock image

Restore the backups from step 1 (the `data` folder and, for MySQL/MariaDB, the SQL dump), then switch `image:` back.
Host configs written by NPM Plus use nginx settings that only exist in this image, so the stock image can't load
them as-is.

## Moving from `jc21/mariadb-aria` to the official MariaDB image

Many NPM installs use the `jc21/mariadb-aria` database image. You can switch to the
official `mariadb` image without losing data by exporting the database and importing it into a fresh one. Your old
database folder isn't touched, so you can switch back at any time.

`jc21/mariadb-aria` runs MariaDB 10.11 with the Aria storage engine, so `mariadb:10.11` is the closest match. This
procedure was tested end to end: an NPM Plus database built on an Aria-only MariaDB 10.11 was dumped, restored,
converted to InnoDB, and NPM Plus then started on it with logins, hosts, access lists (including comments),
monitors, bans and notification channels intact.

**1. Stop NPM so nothing writes during the export** (the database keeps running):

```bash
sudo docker compose stop app
```

**2. Export the NPM database** (`npm` is your `DB_MYSQL_NAME`):

```bash
sudo docker compose exec -T db sh -c 'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --databases npm --routines --triggers --single-transaction' > npm-db.sql
ls -lh npm-db.sql && tail -1 npm-db.sql     # should end with "-- Dump completed on ..."
```

If `mysqldump` isn't found use `mariadb-dump`. If the password is rejected, see
[Finding the database root password](#finding-the-database-root-password).

**3. Optional: convert the tables to InnoDB**, the official image's default engine. Aria also works fine in the
official image, so you can skip this.

```bash
sed -e 's/ENGINE=Aria/ENGINE=InnoDB/g' -e 's/ PAGE_CHECKSUM=1//g' -e 's/ TRANSACTIONAL=[01]//g' npm-db.sql > npm-db-innodb.sql
```

**4. Edit the `db` section of your `docker-compose.yml`.** Your compose file has two services: `app` (NPM Plus) and
`db` (the database). Only `db` changes, in three places:

- `image:` becomes `mariadb:10.11`, MariaDB's own image on Docker Hub
- the volume points at a **new, empty** folder, `./mariadb`, so your old `./mysql` folder stays as a backup
- a `healthcheck` is added, so Docker can tell when the database is ready

Keep your passwords, database name and user exactly as they are. The `app` service and its `DB_MYSQL_*` settings
don't change at all.

Before (typical `jc21/mariadb-aria` setup; your passwords will differ):

```yml
  db:
    image: 'jc21/mariadb-aria:latest'
    restart: unless-stopped
    environment:
      MYSQL_ROOT_PASSWORD: 'npm'
      MYSQL_DATABASE: 'npm'
      MYSQL_USER: 'npm'
      MYSQL_PASSWORD: 'npm'
      MARIADB_AUTO_UPGRADE: '1'
    volumes:
      - ./mysql:/var/lib/mysql
```

After:

```yml
  db:
    image: 'mariadb:10.11'                # was jc21/mariadb-aria
    restart: unless-stopped
    environment:
      MARIADB_ROOT_PASSWORD: 'npm'        # same values as before, new MARIADB_ names
      MARIADB_DATABASE: 'npm'
      MARIADB_USER: 'npm'
      MARIADB_PASSWORD: 'npm'
      MARIADB_AUTO_UPGRADE: '1'
    volumes:
      - ./mariadb:/var/lib/mysql          # new folder; was ./mysql
    healthcheck:
      test: ['CMD', 'healthcheck.sh', '--connect', '--innodb_initialized']
      interval: 10s
      timeout: 5s
      retries: 5
```

If your passwords come from secret files (`MYSQL_ROOT_PASSWORD__FILE: /run/secrets/...`), keep those lines and the
`secrets:` section, and rename the variables the same way (`MARIADB_ROOT_PASSWORD_FILE`, `MARIADB_PASSWORD_FILE`;
note the official image uses a single underscore before `FILE`).

Optionally, make the `app` service wait until the database is healthy by changing its `depends_on` to:

```yml
    depends_on:
      db:
        condition: service_healthy
```

**5. Start only the new database and import:**

```bash
sudo docker compose down
sudo docker compose up -d db
sudo docker compose ps db                   # wait until it shows "healthy"
sudo docker compose exec -T db sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD"' < npm-db.sql   # or npm-db-innodb.sql
```

Using secret files? Use `-p"$(cat "$MARIADB_ROOT_PASSWORD_FILE")"` in place of `-p"$MARIADB_ROOT_PASSWORD"`.

**6. Start NPM and check:**

```bash
sudo docker compose up -d
sudo docker compose logs -f app
```

The log should show `Using MySQL configuration` and reach `Backend PID … listening on port 3000` with no
migrations to run. Log in and check your hosts and certificates.

**Rolling back:** stop the stack, put the old `db` service (image and `./mysql` volume) back in the compose file and
start it again. Keep `npm-db.sql` and the old folder until you're happy with the new setup.

## Configuration

Everything is configured in the UI. A few optional environment variables:

| Variable | Default | |
| --- | --- | --- |
| `NPM_TRAFFIC_ENABLED` | `true` | Set to `false` to turn off live traffic collection (auto-ban depends on it) |
| `NPM_MONITOR_RETENTION_DAYS` | `30` | How long uptime check history is kept |
| `NPM_UPDATE_REPO` | `arvage/nginx-proxy-manager` | GitHub repo whose releases the "Update available" notice checks |

See [NPM-PLUS.md](NPM-PLUS.md) for how it works, the API endpoints and the files it adds to the image.

## Hosting your home network

1. Your home router will have a Port Forwarding section somewhere. Log in and find it
2. Add port forwarding for ports 80 and 443 to the server hosting this project
3. Configure your domain name details to point to your home, either with a static ip or a service like
   - DuckDNS
   - Amazon Route53
   - Cloudflare
4. Use Nginx Proxy Manager as your gateway to forward to your other web-based services

## Releases

NPM Plus has its own version numbers. The version shown in the app
footer comes from the release, and the "Update available" notice compares it with the newest release on
[this repo's Releases page](https://github.com/arvage/nginx-proxy-manager/releases).

### Making a release

Day-to-day work lands in **`develop`**, which is staging. **`main`** is production and the repo's default branch:
it only moves forward when a release is cut, every release is published from it, and it only accepts changes
through a pull request with passing checks.

1. **Merge everything you want to ship into `develop`** and wait for the GitHub Action to go green.
2. **Test it on staging**: on your [staging server](#staging-server), run `docker compose pull && docker compose up -d`
   and check the changes.
3. **Bump `.version`** on `develop` to the new number (for example `1.1.0`). Use
   [semantic versioning](https://semver.org): `1.0.1` for fixes, `1.1.0` for new features, `2.0.0` for changes
   that need manual steps on upgrade.
4. **Open a pull request from `develop` into `main`** and merge it once the checks pass.
5. On GitHub go to **Releases → Draft a new release**:
   - **Choose a tag:** type `v1.1.0` (with the `v`, matching `.version`) and pick **Create new tag on publish**
   - **Target:** `main`
   - **Title:** `v1.1.0`
   - **Release notes:** write what's new, fixes, API changes and upgrade steps (or "no manual steps") in
     plain language, then click **Generate release notes** to add the list of merged pull requests below them
   - Leave **Set as a pre-release** unticked for a normal release
6. Click **Publish release**.

Publishing starts the **NPM Plus image** action, which runs the tests and pushes
`ghcr.io/arvage/nginx-proxy-manager:1.1.0`, `:1.1`, `:1` and `:latest` (pre-releases skip `latest`). It takes
about 7 minutes. Installs on `latest` pick it up with `docker compose pull && docker compose up -d`, and every
install sees "Update available: v1.1.0" in its footer within 15 minutes.

The release tag must look like `v1.2.3`, or the build stops. If it doesn't match `.version`, the build still
uses the tag's version and shows a warning, so bump `.version` in your next pull request.

### Staging server

Run a second NPM Plus on a separate test server or VM to try what's on `develop` before it's released. It uses
the `develop` image, which is rebuilt about 5 minutes after every merge into `develop`.

```yml
services:
  app:
    image: 'ghcr.io/arvage/nginx-proxy-manager:develop'
    restart: unless-stopped
    ports:
      - '80:80'
      - '81:81'
      - '443:443'
    volumes:
      - ./data:/data
      - ./letsencrypt:/etc/letsencrypt
```

To update staging after a merge: `docker compose pull && docker compose up -d`.

- **Use test domains** such as `app.staging.example.com`, pointed at the staging server. Never point production
  domains at it.
- **Certificates:** staging's Let's Encrypt certificates count toward the same weekly limits as production's for
  the same registered domain, so keep the number of staging hosts small.
- **Alerts:** send staging's notifications to a separate channel, so a staging monitor going down isn't mistaken for
  production.
- **Testing an upgrade on real data:** restore a copy of production's `data` folder (and its database dump, for
  MariaDB). On that copy, certificate renewals will fail because the domains point at production, and its monitors
  and notifications will duplicate production's, so pause them first.
- The footer shows the version from `.version` on `develop`, so staging can show a version that hasn't been
  released yet.

## Development

```bash
# backend
cd backend && yarn install && yarn lint && node --test test/*.test.js

# frontend
cd frontend && yarn install && yarn lint && yarn locale-compile && yarn vitest run && yarn build

# image
docker build -f docker/Dockerfile -t npm-plus .
```

- Work on a branch and open a pull request into `develop`.
- Every push runs the **NPM Plus image** GitHub Action: lint, tests, frontend build, then a multi-arch image
  published to GHCR.

## Credits and support

NPM Plus is built on [Nginx Proxy Manager](https://github.com/NginxProxyManager/nginx-proxy-manager) by
[jc21](https://github.com/jc21) and [its contributors](https://github.com/NginxProxyManager/nginx-proxy-manager/graphs/contributors),
released under the MIT license. If NPM is useful to you, consider
[buying jc21 a coffee](https://www.buymeacoffee.com/jc21).

GeoIP data: [IP Geolocation by DB-IP](https://db-ip.com) (CC BY 4.0), or GeoLite2 data created by
[MaxMind](https://www.maxmind.com) when you use your own MaxMind license key.

- Problems with NPM Plus features (traffic, monitors, notifications, security):
  [open an issue on this fork](https://github.com/arvage/nginx-proxy-manager/issues)
- Core NPM questions: [upstream discussions](https://github.com/NginxProxyManager/nginx-proxy-manager/discussions)
  or [r/nginxproxymanager](https://reddit.com/r/nginxproxymanager). Please don't report NPM Plus issues upstream.
