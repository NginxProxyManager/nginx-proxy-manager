<p align="center">
	<img src="https://nginxproxymanager.com/github.png">
	<br><br>
	<a href="https://github.com/arvage/nginx-proxy-manager/actions/workflows/npm-plus-image.yml">
		<img src="https://img.shields.io/github/actions/workflow/status/arvage/nginx-proxy-manager/npm-plus-image.yml?branch=develop&style=for-the-badge&label=build">
	</a>
	<img src="https://img.shields.io/badge/based%20on-NPM%202.17.1-green.svg?style=for-the-badge">
	<a href="https://github.com/arvage/nginx-proxy-manager/pkgs/container/nginx-proxy-manager">
		<img src="https://img.shields.io/badge/image-ghcr.io-blue.svg?style=for-the-badge&logo=docker&logoColor=white">
	</a>
</p>

# Nginx Proxy Manager — NPM Plus

This is a fork of [Nginx Proxy Manager](https://github.com/NginxProxyManager/nginx-proxy-manager). It keeps
everything NPM does (easy reverse proxying with free SSL, no nginx knowledge needed) and adds what you need to
**run** a proxy in production: a live traffic dashboard, uptime monitoring with down detection, alerts, and IP
banning with automatic blocking of scanners and brute-force attempts.

It runs in the same single container and data volume, and it's a drop-in replacement for an existing NPM install.

- [What's new in NPM Plus](#whats-new-in-npm-plus)
- [Quick Setup](#quick-setup)
- [Upgrading an existing NPM install](#upgrading-an-existing-npm-install)
- [Technical details (NPM-PLUS.md)](NPM-PLUS.md)

## What's new in NPM Plus

All new pages are for admins only and live under **Monitoring** and **Security** in the top menu.

### Dashboard overview

Monitor health, requests per second, error rate, active bans and a 15-minute traffic chart, at a glance.

![Dashboard](assets/npm-plus/dashboard.png)

### Live traffic

Watch requests as they happen across every proxy host:

- Requests per second split by status code (2xx / 3xx / 4xx / 5xx), plus average response time
- Bandwidth, error rate and unique visitors
- Top hosts, top client IPs and top paths. Click a host to filter, or ban an IP in one click
- A live feed of recent requests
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

- **Ban any IP or network** (CIDR) for 1 hour up to permanently, from the Security page or straight from
  the traffic dashboard
- **Auto-ban** (fail2ban-style) blocks clients that probe for exploits (`/.env`, `/.git/`,
  `/wp-login.php` …) or trigger too many errors within a time window
- Repeat offenders get longer bans automatically
- **Whitelist**, plus a switch that never auto-bans private networks, so you can't lock yourself out from the LAN
- Bans are enforced by nginx itself: banned clients get `403` before they reach your app, and streams are covered too

![Banned IPs](assets/npm-plus/security-bans.png)

![Auto-ban settings](assets/npm-plus/security-settings.png)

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

![Notification channel](assets/npm-plus/notification-channel.png)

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
2. Create a `docker-compose.yml` file similar to this:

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

3. Bring up your stack:

```bash
docker compose up -d
```

4. Log in to the Admin UI on port `81`: [http://127.0.0.1:81](http://127.0.0.1:81)

The first start can take a little while because keys are generated.

### Image tags

| Tag | Built from |
| --- | --- |
| `latest` | the `develop` branch |
| `<branch-name>` | the latest commit on that branch, e.g. `feature-npm-plus` |
| `sha-<commit>` | one specific commit |

If the package is private, run `docker login ghcr.io` first with a GitHub token that has the `read:packages` scope.

## Upgrading an existing NPM install

1. **Back up** your `data` and `letsencrypt` folders.
2. Change `image:` in your compose file to `ghcr.io/arvage/nginx-proxy-manager:latest`.
3. Run `docker compose pull && docker compose up -d`.

On first start NPM Plus adds its own database tables and regenerates your host configs once so they pick up the
ban check and traffic feed. Your existing hosts, certificates, users and settings are not changed.

**Behind another proxy or a CDN?** Make sure the real client IP reaches NPM; Cloudflare and private networks are
trusted out of the box. Otherwise every request appears to come from the front proxy, and auto-ban will ban that
proxy.

**Hosting WordPress?** Remove `/wp-login.php` and `/xmlrpc.php` from **Security → Auto-ban & whitelist →
Exploit / scanner paths**, or your own login attempts may count against you.

**Going back to upstream:** restore the `data` backup from step 1, then switch `image:` back. Host configs written by
NPM Plus use nginx settings that only exist in this image, so the stock image can't load them as-is.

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
   - [Amazon Route53](https://github.com/jc21/route53-ddns)
   - [Cloudflare](https://github.com/jc21/cloudflare-ddns)
4. Use Nginx Proxy Manager as your gateway to forward to your other web-based services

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
- To pull in upstream releases:

```bash
git remote add upstream https://github.com/NginxProxyManager/nginx-proxy-manager.git
git fetch upstream && git merge upstream/develop
```

## Credits and support

NPM Plus is built on [Nginx Proxy Manager](https://github.com/NginxProxyManager/nginx-proxy-manager) by
[jc21](https://github.com/jc21) and [its contributors](https://github.com/NginxProxyManager/nginx-proxy-manager/graphs/contributors),
released under the MIT license. If NPM is useful to you, consider
[buying jc21 a coffee](https://www.buymeacoffee.com/jc21).

- Problems with NPM Plus features (traffic, monitors, notifications, security):
  [open an issue on this fork](https://github.com/arvage/nginx-proxy-manager/issues)
- Core NPM questions: [upstream discussions](https://github.com/NginxProxyManager/nginx-proxy-manager/discussions)
  or [r/nginxproxymanager](https://reddit.com/r/nginxproxymanager). Please don't report NPM Plus issues upstream.
