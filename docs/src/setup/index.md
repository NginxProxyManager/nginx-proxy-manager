---
outline: deep
---

# Full Setup Instructions

## Running the App

Create a `docker-compose.yml` file:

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

      # Uncomment this if you want to change the location of
      # the SQLite DB file within the container
      # DB_SQLITE_FILE: "/data/database.sqlite"

      # Uncomment this if IPv6 is not enabled on your host
      # DISABLE_IPV6: 'true'

    volumes:
      - ./data:/data
      - ./letsencrypt:/etc/letsencrypt
```

Then:

```bash
docker compose up -d
```

## Choosing a Database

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

## Using MySQL / MariaDB Database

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
Please note, that `DB_MYSQL_*` environment variables will take precedent over `DB_SQLITE_*` variables. So if you keep the MySQL variables, you will not be able to use SQLite.
:::

To connect to MySQL / MariaDB over SSL, see [Database SSL](#database-ssl).

## Using Postgres database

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

## Database SSL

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

### Setting SSL on the database setup screen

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

### Setting SSL with environment variables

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

### Self-signed certificates

The server certificate is checked against the certificate authorities trusted by the container.
There is no setting for your own CA certificate yet, so a server with a self-signed certificate,
or one signed by a private CA, fails the first check.

To connect to such a server, turn off **Check the server certificate is trusted**
(`DB_MYSQL_SSL_REJECT_UNAUTHORIZED: 'false'` or `DB_POSTGRES_SSL_REJECT_UNAUTHORIZED: 'false'`).
The connection is still encrypted, but someone able to intercept it could pose as your database server,
so only do this on a network you trust.

## Running on Raspberry PI / ARM devices

The docker images support the following architectures:
- amd64
- arm64

::: warning
`armv7` is no longer supported in version 2.14+. This is due to Nodejs dropping support for armhf. Please
use the `2.13.7` image tag if this applies to you.
:::

The docker images are a manifest of all the architecture docker builds supported, so this means
you don't have to worry about doing anything special and you can follow the common instructions above.

Check out the [dockerhub tags](https://hub.docker.com/r/jc21/nginx-proxy-manager/tags)
for a list of supported architectures and if you want one that doesn't exist,
[create a feature request](https://github.com/NginxProxyManager/nginx-proxy-manager/issues/new?assignees=&labels=enhancement&template=feature_request.md&title=).

Also, if you don't know how to already, follow [this guide to install docker and docker-compose](https://manre-universe.net/how-to-run-docker-and-docker-compose-on-raspbian/)
on Raspbian.

## Initial Run

After the app is running for the first time, the following will happen:

1. JWT keys will be generated and saved in the data folder
2. If no database has been set with environment variables, you'll be asked to choose one in the Admin UI
3. The database will initialize with table structures
4. A default admin user will be created

This process can take a couple of minutes depending on your machine.
