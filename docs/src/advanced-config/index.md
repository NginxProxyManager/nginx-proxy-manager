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

## Database Configuration

The first time you open the Admin UI, you'll be asked where Nginx Proxy Manager should keep its data:

- **SQLite** keeps everything in a single file in the data folder and needs nothing else.
- **MySQL / MariaDB** and **PostgreSQL** need a database server that you provide, see below.

For MySQL / MariaDB and PostgreSQL you can also turn on SSL, see [Database SSL](#database-ssl).

The connection is tested before anything is saved. Your choice is saved to `/data/db.conf`,
which is only readable by its owner because it contains the database password.

You can skip this screen by setting the database with environment variables instead, as shown below.
Environment variables always take precedence over `db.conf`, and installs that already use
`/data/database.sqlite` or environment variables carry on without seeing this screen.

To start again with a different database, stop the container and delete `/data/db.conf`
(and `/data/database.sqlite` if you chose SQLite), then start it again.

### Using SQLite

To use SQLite without being asked, set the location of the database file within the container:

```yml
    environment:
      DB_SQLITE_FILE: "/data/database.sqlite"
```

Keep the file inside a mounted volume such as `/data`, otherwise it is lost when the container is recreated.

### Using MySQL / MariaDB Database

If you opt for the MySQL configuration you will have to provide the database server yourself.

It's easy to use another docker container for your database also and link it as part of the docker stack, so that's what the following examples
are going to use.

Here is an example of what your `docker-compose.yml` will look like when using a MariaDB container:

```yml
services:
  app:
    image: 'jc21/nginx-proxy-manager:{{VERSION}}'
    restart: unless-stopped
    ports:
      # These ports are in format <host-port>:<container-port>
      - '80:80' # Public HTTP Port
      - '443:443' # Public HTTPS Port
      - '81:81' # Admin Web Port
      # Add any other Stream port you want to expose
      # - '21:21' # FTP
    environment:
      TZ: "Australia/Brisbane"
      # Mysql/Maria connection parameters:
      DB_MYSQL_HOST: "db"
      DB_MYSQL_PORT: 3306
      DB_MYSQL_USER: "npm"
      DB_MYSQL_PASSWORD: "npm"
      DB_MYSQL_NAME: "npm"
      # Optional SSL, see Database SSL below
      # DB_MYSQL_SSL: 'true'
      # DB_MYSQL_SSL_REJECT_UNAUTHORIZED: 'true'
      # DB_MYSQL_SSL_VERIFY_IDENTITY: 'true'
      # Uncomment this if IPv6 is not enabled on your host
      # DISABLE_IPV6: 'true'
    volumes:
      - ./data:/data
      - ./letsencrypt:/etc/letsencrypt
    depends_on:
      - db

  db:
    image: 'linuxserver/mariadb'
    restart: unless-stopped
    environment:
      MYSQL_ROOT_PASSWORD: 'npm'
      MYSQL_DATABASE: 'npm'
      MYSQL_USER: 'npm'
      MYSQL_PASSWORD: 'npm'
      TZ: 'Australia/Brisbane'
    volumes:
      - ./mariadb:/config
```

::: warning
If you set variables for more than one database, `DB_MYSQL_*` takes precedence over `DB_POSTGRES_*`,
and both take precedence over `DB_SQLITE_FILE`. Remove the variables for any database you don't want to use.
:::

To connect to MySQL / MariaDB over SSL, see [Database SSL](#database-ssl).

### Using Postgres database

Similar to the MySQL server setup:

```yml
services:
  app:
    image: 'jc21/nginx-proxy-manager:{{VERSION}}'
    restart: unless-stopped
    ports:
      # These ports are in format <host-port>:<container-port>
      - '80:80' # Public HTTP Port
      - '443:443' # Public HTTPS Port
      - '81:81' # Admin Web Port
      # Add any other Stream port you want to expose
      # - '21:21' # FTP
    environment:
      TZ: "Australia/Brisbane"
      # Postgres parameters:
      DB_POSTGRES_HOST: 'db'
      DB_POSTGRES_PORT: '5432'
      DB_POSTGRES_USER: 'npm'
      DB_POSTGRES_PASSWORD: 'npmpass'
      DB_POSTGRES_NAME: 'npm'
      # Optional SSL, see Database SSL below
      # DB_POSTGRES_SSL: 'true'
      # DB_POSTGRES_SSL_REJECT_UNAUTHORIZED: 'true'
      # DB_POSTGRES_SSL_VERIFY_IDENTITY: 'true'
      # Uncomment this if IPv6 is not enabled on your host
      # DISABLE_IPV6: 'true'
    volumes:
      - ./data:/data
      - ./letsencrypt:/etc/letsencrypt
    depends_on:
      - db

  db:
    image: postgres:17
    environment:
      POSTGRES_USER: 'npm'
      POSTGRES_PASSWORD: 'npmpass'
      POSTGRES_DB: 'npm'
    volumes:
      - ./postgres_data:/var/lib/postgresql/data
```

::: warning

Custom Postgres schema is not supported, as such `public` will be used.

:::

To connect to Postgres over SSL, see [Database SSL](#database-ssl).

### Database SSL

Connections to MySQL / MariaDB and Postgres can be encrypted with SSL (TLS). It is off by default.
SQLite is a local file and doesn't use a network connection, so this doesn't apply to it.

There are three settings, and they mean the same thing for both databases:

| Setting | Default | What it does |
| --- | --- | --- |
| SSL | off | Connect over SSL. When on, the connection fails rather than falling back to an unencrypted one. |
| Check the server certificate is trusted | on | Checks the server certificate is signed by a trusted certificate authority. |
| Check the certificate matches the host | on | Checks the server certificate was issued for the host you connect to. |

The two checks only apply when SSL is on. Turning off the first check also turns off the second:
the connection is still encrypted, but the server's identity isn't checked at all.

#### Setting SSL on the database setup screen

When you choose MySQL / MariaDB or PostgreSQL on the database setup screen, turn on
**Connect using SSL**. The two checks then appear, both turned on. The connection is tested with
these settings before anything is saved.

They are saved to `/data/db.conf` along with the rest of the connection details:

```json
{
  "engine": "postgres",
  "host": "db.example.com",
  "port": 5432,
  "user": "npm",
  "password": "your-database-password",
  "name": "npm",
  "ssl": true,
  "ssl_reject_unauthorized": true,
  "ssl_verify_identity": true
}
```

To change them later, stop the container, edit `ssl`, `ssl_reject_unauthorized` and `ssl_verify_identity`
in `/data/db.conf`, then start it again. If `ssl_reject_unauthorized` or `ssl_verify_identity` is left out,
that check stays on.

#### Setting SSL with environment variables

If you set the database with environment variables, use the variables for your database:

| Setting | MySQL / MariaDB | Postgres |
| --- | --- | --- |
| SSL | `DB_MYSQL_SSL` | `DB_POSTGRES_SSL` |
| Check the server certificate is trusted | `DB_MYSQL_SSL_REJECT_UNAUTHORIZED` | `DB_POSTGRES_SSL_REJECT_UNAUTHORIZED` |
| Check the certificate matches the host | `DB_MYSQL_SSL_VERIFY_IDENTITY` | `DB_POSTGRES_SSL_VERIFY_IDENTITY` |

Set them to `true` or `false`. For example, for a Postgres server with a certificate from a public
certificate authority:

```yml
    environment:
      DB_POSTGRES_HOST: 'db.example.com'
      DB_POSTGRES_PORT: '5432'
      DB_POSTGRES_USER: 'npm'
      DB_POSTGRES_PASSWORD: 'npmpass'
      DB_POSTGRES_NAME: 'npm'
      DB_POSTGRES_SSL: 'true'
```

For Postgres, these settings choose the
[`sslmode`](https://www.postgresql.org/docs/current/libpq-ssl.html#LIBPQ-SSL-PROTECTION):

| SSL | Certificate trusted | Matches host | `sslmode` |
| --- | --- | --- | --- |
| off | | | `disable` |
| on | on | on | `verify-full` |
| on | on | off | `verify-ca` |
| on | off | either | `require` |

#### Self-signed certificates

The server certificate is checked against the certificate authorities trusted by the container.
There is no setting for your own CA certificate yet, so a server with a self-signed certificate,
or one signed by a private CA, fails the first check.

To connect to such a server, turn off **Check the server certificate is trusted**
(`DB_MYSQL_SSL_REJECT_UNAUTHORIZED: 'false'` or `DB_POSTGRES_SSL_REJECT_UNAUTHORIZED: 'false'`).
The connection is still encrypted, but someone able to intercept it could pose as your database server,
so only do this on a network you trust.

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


## Fail2ban

The Docker image includes [fail2ban](https://github.com/fail2ban/fail2ban), which can block IP addresses that
repeatedly fail to log in. It is off by default. To turn it on, set `FAIL2BAN_ENABLED` and give the container
the `NET_ADMIN` capability, which fail2ban needs to add firewall rules:

```yml
    environment:
      FAIL2BAN_ENABLED: 'true'
    cap_add:
      - NET_ADMIN
```

If the capability is missing, fail2ban won't start and the reason is shown in the container log. Everything else
runs as normal.

### Before you turn it on

- **Check that NPM sees real client IP addresses.** Look at the `[Client ...]` value in the files in `/data/logs`. If
  every visitor has the same address, such as your Docker gateway, one ban will block everyone.
- **It can't block visitors who come through Cloudflare or another proxy.** The bans are firewall rules, and the
  firewall only sees the address of the proxy.
- **It doesn't protect the NPM admin login.**

### Jails

| Jail | Bans an IP address for | Enabled |
| --- | --- | --- |
| `nginx-http-auth` | Wrong usernames or passwords for an Access List | Yes |
| `npm-unauthorized` | `401` responses, including those from your own apps | No |
| `npm-botsearch` | `404` responses for commonly scanned paths, such as `/wp-login.php` | No |

Some apps send `401` responses during normal use, so check your access logs before enabling `npm-unauthorized`.

By default an IP address is banned for 10 minutes after 5 failures within 10 minutes. `npm-botsearch` bans after 2.

### Customising

Create `/data/fail2ban/jail.local` to change settings or enable other jails:

```ini
[DEFAULT]
bantime  = 1h
# Never ban these addresses
ignoreip = 127.0.0.1/8 ::1 192.168.1.0/24

[npm-botsearch]
enabled = true
```

You can also add your own `.conf` and `.local` files to `/data/fail2ban/jail.d`, `/data/fail2ban/filter.d` and
`/data/fail2ban/action.d`. Restart the container after adding a file. Fail2ban runs as root, and so do any commands in
these files, so only add files that you trust.

The jails that come with fail2ban are available too, but those that read nginx access logs, such as
`nginx-bad-request`, don't match NPM's log format.

### Managing bans

```bash
# Show the banned addresses for a jail
docker exec <container> fail2ban-client status nginx-http-auth

# Unban an address
docker exec <container> fail2ban-client unban 203.0.113.9
```
