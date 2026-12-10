---
outline: deep
---

# Advanced Configuration

## Running processes as a user/group

By default, the services (nginx etc) will run as `root` user inside the docker container.
You can change this behaviour by setting the following environment variables.
Not only will they run the services as this user/group, they will change the ownership
on the `data` and `letsencrypt` folders at startup.

```yml
services:
  app:
    image: 'jc21/nginx-proxy-manager:{{VERSION}}'
    environment:
      PUID: 1000
      PGID: 1000
    # ...
```

This may have the side effect of a failed container start due to permission denied trying
to open port 80 on some systems. The only course to fix that is to remove the variables
and run as the default root user.

## Best Practice: Use a Docker network

For those who have a few of their upstream services running in Docker on the same Docker
host as NPM, here's a trick to secure things a bit better. By creating a custom Docker network,
you don't need to publish ports for your upstream services to all of the Docker host's interfaces.

Create a network, ie "scoobydoo":

```bash
docker network create scoobydoo
```

Then add the following to the `docker-compose.yml` file for both NPM and any other
services running on this Docker host:

```yml
networks:
  default:
    external: true
    name: scoobydoo
```

Let's look at a Portainer example:

```yml
services:

  portainer:
    image: portainer/portainer
    privileged: true
    volumes:
      - './data:/data'
      - '/var/run/docker.sock:/var/run/docker.sock'
    restart: unless-stopped

networks:
  default:
    external: true
    name: scoobydoo
```

Now in the NPM UI you can create a proxy host with `portainer` as the hostname,
and port `9000` as the port. Even though this port isn't listed in the docker-compose
file, it's "exposed" by the Portainer Docker image for you and not available on
the Docker host outside of this Docker network. The service name is used as the
hostname, so make sure your service names are unique when using the same network.

## Docker Healthcheck

The `Dockerfile` that builds this project does not include a `HEALTHCHECK` but you can opt in to this
feature by adding the following to the service in your `docker-compose.yml` file:

```yml
healthcheck:
  test: ["CMD", "/usr/bin/check-health"]
  interval: 10s
  timeout: 3s
```

## Docker File Secrets

This image supports the use of Docker secrets to import from files and keep sensitive usernames or passwords from being passed or preserved in plaintext.

You can set any environment variable from a file by appending `__FILE` (double-underscore FILE) to the environmental variable name.

```yml
secrets:
  # Secrets are single-line text files where the sole content is the secret
  # Paths in this example assume that secrets are kept in local folder called ".secrets"
  DB_ROOT_PWD:
    file: .secrets/db_root_pwd.txt
  MYSQL_PWD:
    file: .secrets/mysql_pwd.txt

services:
  app:
    image: 'jc21/nginx-proxy-manager:{{VERSION}}'
    restart: unless-stopped
    ports:
      # Public HTTP Port:
      - '80:80'
      # Public HTTPS Port:
      - '443:443'
      # Admin Web Port:
      - '81:81'
    environment:
      # These are the settings to access your db
      DB_MYSQL_HOST: "db"
      DB_MYSQL_PORT: 3306
      DB_MYSQL_USER: "npm"
      # DB_MYSQL_PASSWORD: "npm"  # use secret instead
      DB_MYSQL_PASSWORD__FILE: /run/secrets/MYSQL_PWD
      DB_MYSQL_NAME: "npm"
      # If you would rather use Sqlite, remove all DB_MYSQL_* lines above
      # Uncomment this if IPv6 is not enabled on your host
      # DISABLE_IPV6: 'true'
    volumes:
      - ./data:/data
      - ./letsencrypt:/etc/letsencrypt
    secrets:
      - MYSQL_PWD
    depends_on:
      - db

  db:
    image: 'linuxserver/mariadb'
    restart: unless-stopped
    environment:
      MYSQL_ROOT_PASSWORD__FILE: /run/secrets/DB_ROOT_PWD
      MYSQL_DATABASE: 'npm'
      MYSQL_USER: 'npm'
      MYSQL_PASSWORD__FILE: /run/secrets/MYSQL_PWD
      TZ: 'Australia/Brisbane'
    volumes:
      - ./mariadb:/config
    secrets:
      - DB_ROOT_PWD
      - MYSQL_PWD
```


## Disabling IPv6

On some Docker hosts IPv6 may not be enabled. In these cases, the following message may be seen in the log:

> Address family not supported by protocol

The easy fix is to add a Docker environment variable to the Nginx Proxy Manager stack:

```yml
    environment:
      DISABLE_IPV6: 'true'
```

## Disabling IP Ranges Fetch

By default, NPM fetches IP ranges from CloudFront and Cloudflare during application startup. In environments with limited internet access or to speed up container startup, this fetch can be disabled:

```yml
    environment:
      IP_RANGES_FETCH_ENABLED: 'false'
```

## Custom Nginx Configurations

If you are a more advanced user, you might be itching for extra Nginx customizability.

NPM has the ability to include different custom configuration snippets in different places.

You can add your custom configuration snippet files at `/data/nginx/custom` as follow:

 - `/data/nginx/custom/root_top.conf`: Included at the top of nginx.conf
 - `/data/nginx/custom/root.conf`: Included at the very end of nginx.conf
 - `/data/nginx/custom/http_top.conf`: Included at the top of the main http block
 - `/data/nginx/custom/http.conf`: Included at the end of the main http block
 - `/data/nginx/custom/events.conf`: Included at the end of the events block
 - `/data/nginx/custom/stream.conf`: Included at the end of the main stream block
 - `/data/nginx/custom/server_proxy.conf`: Included at the end of every proxy server block
 - `/data/nginx/custom/server_redirect.conf`: Included at the end of every redirection server block
 - `/data/nginx/custom/server_stream.conf`: Included at the end of every stream server block
 - `/data/nginx/custom/server_stream_tcp.conf`: Included at the end of every TCP stream server block
 - `/data/nginx/custom/server_stream_udp.conf`: Included at the end of every UDP stream server block
 - `/data/nginx/custom/server_dead.conf`: Included at the end of every 404 server block

Every file is optional.


## X-FRAME-OPTIONS Header

You can configure the [`X-FRAME-OPTIONS`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/X-Frame-Options) header
value by specifying it as a Docker environment variable. The default if not specified is `deny`.

```yml
  ...
  environment:
    X_FRAME_OPTIONS: "sameorigin"
  ...
```

## Customising logrotate settings

By default, NPM rotates the access- and error logs weekly and keeps 4 and 10 log files respectively.
Depending on the usage, this can lead to large log files, especially access logs.
You can customise the logrotate configuration through a mount (if your custom config is `logrotate.custom`):

```yml
  volumes:
    ...
    - ./logrotate.custom:/etc/logrotate.d/nginx-proxy-manager
```

For reference, the default configuration can be found [here](https://github.com/NginxProxyManager/nginx-proxy-manager/blob/develop/docker/rootfs/etc/logrotate.d/nginx-proxy-manager).

## Traffic stats

Nginx Proxy Manager can show live traffic stats for the proxy hosts you choose, in a [GoAccess](https://goaccess.io)
report. It is off by default, and GoAccess runs in its own container next to Nginx Proxy Manager, so nothing changes
if you don't use it.

1. Switch the stats on and add the GoAccess container to your stack:

   ```yml
   services:
     app:
       image: 'jc21/nginx-proxy-manager:{{VERSION}}'
       environment:
         STATS_ENABLED: 'true'
       volumes:
         - ./data:/data
         - ./letsencrypt:/etc/letsencrypt
       # ...
     goaccess:
       image: 'allinurl/goaccess:1.13.1'
       restart: unless-stopped
       depends_on:
         - app
       entrypoint: ['/bin/sh', '/data/stats/goaccess.sh']
       network_mode: 'none'
       volumes:
         - ./data/logs:/data/logs:ro
         - ./data/nginx/proxy_host:/data/nginx/proxy_host:ro
         - ./data/stats:/data/stats
   ```

   The folders on the left must be the ones Nginx Proxy Manager uses for `/data`. Keep `network_mode: 'none'`:
   the GoAccess container only shares files with Nginx Proxy Manager, so it needs no network, and what it reads
   from your logs can't leave it.

2. Edit a proxy host and switch on **Traffic Stats** in the Details tab.
3. Open **Stats** from the host's menu. The report updates live, follows the theme of the admin UI and goes by the
   first domain name of the host.

Admins also get a **Stats** page in the menu, after **Logs**. It shows the report of any host that has the stats
switched on, without leaving the admin UI, and **Open in new tab** gives the report a page of its own.

The first report takes a moment: GoAccess has to pick up the change and read the host's log first, up to a minute
on a busy host. Until then the page says the stats are being prepared and reloads by itself.

With `STATS_ENABLED` on, Nginx Proxy Manager writes the
[script](https://github.com/NginxProxyManager/nginx-proxy-manager/blob/develop/docker/rootfs/usr/share/nginx-proxy-manager/stats/goaccess.sh)
the GoAccess container runs to `data/stats/goaccess.sh` on every start, so it always matches your version. Every
10 seconds the script starts GoAccess for the hosts that have the report switched on, and stops it for the others.
Each report keeps its statistics in its own folder in `data/stats`, named after the host id or after the report,
so they survive restarts and log rotation.

### Reports over all hosts

The **Stats** page also offers five reports that are not about one proxy host. Each is off until an admin picks
it on the page and switches it on:

| Report | What it reads |
| --- | --- |
| Proxy Hosts | The log of every proxy host, including the ones without **Traffic Stats** |
| Redirection Hosts | The log of every redirection host |
| 404 Hosts | The log of every 404 host |
| Default Site | `default-host_access.log`: requests for a name no host answers to, once **Default Site** in the settings is anything but the Congratulations page |
| Unmatched Requests | `fallback_http_access.log`: the same requests while **Default Site** is the Congratulations page |

Each one that is on is one more GoAccess process reading every log in its row, so on a busy install switch on
only the ones you look at.

While a report has no log entry to read, the page says "No log entries yet" in its place, as the **Logs** page
does, and opens the report by itself once there is one. This goes for the report of a proxy host that has had no
request yet too.

**Include rotated logs** makes a report start from the logs that were already rotated (`*.log.1`, `*.log.2.gz`
and so on) instead of from the current one only. It applies to every report, but only when the report is built,
which takes longer the more history there is: GoAccess can't tell which of their lines a report that already has
statistics has counted.

**Rebuild**, next to **Open in new tab**, builds the report on the page again from its logs, the rotated ones too
when they are included. Use it after checking **Include rotated logs** to bring the history into a report that
already has statistics. The statistics of the report are deleted first, so anything older than the oldest log
logrotate has kept is lost. Until the report is built again, it says the stats are being prepared.

The page keeps these choices in `data/stats/reports.conf`, which the GoAccess container reads.

### GoAccess options

GoAccess reads `~/.goaccessrc` before its command line, for every report. Mount a file there to leave your own
traffic out, add the country, city and ASN panels, and more:

```yml
services:
  goaccess:
    image: 'allinurl/goaccess:1.13.1'
    restart: unless-stopped
    depends_on:
      - app
    entrypoint: ['/bin/sh', '/data/stats/goaccess.sh']
    network_mode: 'none'
    environment:
      # "Last Updated" and the clock of the report in your time zone instead of UTC
      TZ: 'Europe/London'
    volumes:
      - ./data/logs:/data/logs:ro
      - ./data/nginx/proxy_host:/data/nginx/proxy_host:ro
      - ./data/stats:/data/stats
      - ./goaccessrc:/root/.goaccessrc:ro
      - ./geoip:/geoip:ro
```

And next to it, `goaccessrc`:

```
# Leave out your own traffic: one IP or one range a line, no CIDR
exclude-ip 192.168.0.1-192.168.255.254
exclude-ip 203.0.113.7

# The country, city and ASN panels
geoip-database /geoip/GeoLite2-City.mmdb
geoip-database /geoip/GeoLite2-ASN.mmdb
geoip-database /geoip/GeoLite2-Country.mmdb

# Operating systems by the names people know: Windows 10, not Windows NT 10.0
real-os true

# Keep the last 90 days, so that the statistics don't grow without end
keep-last 90

# Time distribution in 10-minute steps instead of hours
hour-spec min

# Read the logs with 2 threads, up to the CPUs the container has
jobs 2

# 20 rows a panel in the report instead of 10
html-prefs {"perPage":20}
```

- The GeoIP databases are MaxMind's free [GeoLite2](https://dev.maxmind.com/geoip/geolite2-free-geolocation-data)
  ones. The GoAccess container has no network, so download them into `geoip` yourself, and again from time to time
  to keep them current. GoAccess doesn't start when one of them is missing, and then no report is built: leave the
  `geoip-database` lines out until the files are there.
- Leave out the options the script already sets: the log formats, where the report is written and where the
  statistics are kept.
- GoAccess reads `goaccessrc` when it starts, so restart the GoAccess container after changing it. Options only
  apply to the log lines GoAccess reads from then on: to read the logs of a report again with them, use
  **Rebuild** on the **Stats** page.
- Without `html-prefs`, a report shows 10 rows a panel and, inside the **Stats** page, each chart above its table
  (`"layout":"vertical"`). What `html-prefs` sets comes first, in the **Stats** page and in a tab of its own, before
  these and before what is saved in the browser, apart from the theme, which follows the admin UI. It only changes
  how the report looks: restarting the GoAccess container is enough, no **Rebuild** needed.
- Every option is in the [GoAccess manual](https://goaccess.io/man).

### Who can see a report

The report of a proxy host: the users who can see that host, so admins and the users it is shared with. The
reports over all hosts, and the **Stats** page: admins only, as they show the traffic of every user's hosts.

A browser can't send your session with a page it opens, so **Stats** asks the API for a ticket and puts it in a
cookie for `/stats/`. The ticket is not your session. It lasts an hour and opens nothing but the reports of the
hosts you can see, because a browser sends a cookie to every port of a hostname, and so to any other service that
shares the hostname of the admin UI.

Nginx Proxy Manager checks the ticket with the API each time it serves a report or opens its live updates, so a
report closes for a user once the host is no longer shared with them. Live updates that are already open keep
coming until that tab is closed.

The live updates are only opened for a page of the admin UI itself. A browser would otherwise let a page of any
other service on the same domain open them with your cookie and read them.

### Turning it off

Switch a report off, on its proxy host or on the **Stats** page, and GoAccess stops for it within 10 seconds. Its
statistics stay in its folder in `data/stats` until you delete that folder. To turn the stats off altogether, remove `STATS_ENABLED`
and the GoAccess container.

### Troubleshooting

- **The stats stay on "Preparing the stats"**: GoAccess hasn't written the report. Check that the GoAccess container
  is running and look at its logs. A report from a bookmark also stays there while it has no log to read.
- **403 Forbidden**: the ticket has expired, the report is switched off, or you can't see it. Open the report again
  from the host's menu or from the **Stats** page.
- **The report doesn't update**: check the logs of the GoAccess container.
- **The report stays on its loading screen behind another reverse proxy**: the live updates are refused when the
  address in your browser is not the host the request arrives for. Have that proxy pass the `Host` header on, or
  set `X-Forwarded-Host`.

## Enabling the geoip2 module

To enable the geoip2 module, you can create the custom configuration file `/data/nginx/custom/root_top.conf` and include the following snippet:

```
load_module /usr/lib/nginx/modules/ngx_http_geoip2_module.so;
load_module /usr/lib/nginx/modules/ngx_stream_geoip2_module.so;
```

## Auto Initial User Creation

Setting these environment variables will create the default user on startup, skipping the UI first user setup screen:

```yml
    environment:
      INITIAL_ADMIN_EMAIL: my@example.com
      INITIAL_ADMIN_PASSWORD: mypassword1
```

## Disable Nginx Resolver

On startup, we generate a resolvers directive for Nginx unless this is defined:

```yml
    environment:
      DISABLE_RESOLVER: true
```

In this configuration, all DNS queries performed by Nginx will fall to the `/etc/hosts` file
and then the `/etc/resolv.conf`.


## Changing the Admin UI port from 81 to something else

First, add an env var to your docker compose file:
```yml
    environment:
      NPM_ADMIN_PORT: '8000'
```

And you'll probably want to expose that port as well

```yml
    ports:
      - '8000:8000'
```

Then you'll be able to access admin UI at `http://localhost:8000`
