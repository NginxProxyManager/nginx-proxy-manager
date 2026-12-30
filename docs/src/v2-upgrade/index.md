---
outline: deep
---

# Upgrade from v2

Your hosts, certificates, users, access lists and settings all carry over to v3. For most installs the
upgrade is a backup and two image tag changes.

The exception is certificates that use a **DNS challenge**. v3 requests these in a new way, and a few DNS
providers from v2 are no longer supported. [Check yours](#dns-providers-that-need-attention) before you start.

::: warning Follow the steps in order
v3 can only take over a database that the latest v2 release has already updated. Going straight to v3 from
an older v2 release won't work.
:::

## What's different in v3

| | v2 | v3 |
| --- | --- | --- |
| Backend | Node.js | Go, as a single program |
| Let's Encrypt certificates | Certbot | [lego](https://go-acme.github.io/lego/), built in |
| DNS providers | About 90, each a Certbot plugin installed when you first use it | More than 200, all built in |
| First-time database setup | Environment variables | A setup screen, or environment variables |
| Encrypted database connections | MySQL / MariaDB | MySQL / MariaDB and Postgres |
| Certificate key types | RSA 2048 and ECDSA | RSA 2048, 3072 and 4096, ECDSA P-256 and P-384 |
| Fail2ban | Not included | Included, [off by default](/advanced-config/#fail2ban) |

These stay the same:

- The `/data` and `/etc/letsencrypt` volumes, and ports `80`, `81` and `443`.
- Your database, whether that's SQLite, MySQL / MariaDB or Postgres, and its environment variables.
- Your [custom Nginx configurations](/advanced-config/#custom-nginx-configurations).

## Why upgrade

- **DNS challenges are more reliable.** v2 downloaded a Python package for each DNS provider, which could fail
  to install or conflict with another provider's package. v3 downloads nothing, and you can use any mix of
  providers.
- **More DNS providers.** Over 150 providers that v2 didn't have are ready to use.
- **Fewer moving parts.** The image no longer needs Node.js, Python or Certbot to run.

## Before you start

### Check your platform

v3 images are built for `amd64` and `arm64`. 32-bit ARM (`armv7`) support ended with v2.14, so move to a 64-bit
operating system first if you're still using it.

### Check your DNS certificates

In the v2 Admin UI, open **Certificates** and look at the **Provider** column. DNS certificates show the
provider's ID after "Let's Encrypt", for example `Let's Encrypt – cloudflare`.

Compare them with [DNS providers that need attention](#dns-providers-that-need-attention). If yours isn't
listed there, it keeps renewing with the credentials it already has.

An affected certificate doesn't stop you upgrading. It keeps working in v3 until it expires, but it can't be
renewed. If one expires soon, renew it in v2 first to give yourself more time.

## Back up your data

A full backup is your only way back to v2, so don't skip it. You need:

- the `data` folder, which holds your settings, custom certificates and the SQLite database
- the `letsencrypt` folder, which holds your Let's Encrypt certificates
- a database dump, if you use MySQL / MariaDB or Postgres
- your `docker-compose.yml`, and any `.env` or secrets files it uses

The commands below assume the layout from the [setup instructions](/setup/), with a service called `app`, a
database service called `db`, and both folders next to `docker-compose.yml`. Change the names to match yours,
and run them from that folder.

::: warning Keep backups private
They contain private keys, password hashes and DNS provider credentials.
:::

### 1. Stop Nginx Proxy Manager

This makes sure nothing changes during the backup. Your sites are offline until you start it again.

```bash
docker compose stop app
```

### 2. Dump the database

Skip this step if you use SQLite, as the database is a file in the `data` folder. If you're not sure, you're using
SQLite unless your `docker-compose.yml` sets `DB_MYSQL_*` or `DB_POSTGRES_*`.

::: code-group

```bash [MariaDB]
docker compose exec -T db sh -c \
  'mariadb-dump --single-transaction -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE"' \
  > npm-v2-database.sql
```

```bash [MySQL]
docker compose exec -T db sh -c \
  'mysqldump --single-transaction --no-tablespaces -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE"' \
  > npm-v2-database.sql
```

```bash [Postgres]
docker compose exec -T db sh -c \
  'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' \
  > npm-v2-database.sql
```

:::

These read the login details from the database container's own environment variables. If your database runs
somewhere else, use its usual backup tool.

Check that the file contains your data before you go on. This should print at least one line:

```bash
grep proxy_host npm-v2-database.sql | head -n 3
```

### 3. Copy the files

```bash
sudo tar -czpf npm-v2-files.tar.gz data letsencrypt docker-compose.yml
```

Add any `.env` or secrets files to the end of that command. Then check that the archive can be read:

```bash
sudo tar -tzf npm-v2-files.tar.gz > /dev/null && echo "Backup OK"
```

Copy the backup files to another machine or disk if you can.

## Upgrade

### 1. Update to the latest v2

v3 needs the database as v2.17 or later leaves it. Do this step even if you think you're up to date. It
does no harm if you are.

Set the image tag to `2` in `docker-compose.yml`:

```yml
services:
  app:
    image: 'jc21/nginx-proxy-manager:2'
```

Then pull and start it:

```bash
docker compose pull app
docker compose up -d
```

Open the Admin UI, log in, and check that the version at the bottom of the page is **v2.17.0** or later. The
database is updated while v2 starts, so don't go on until you can log in.

### 2. Update to v3

Change the image tag to `3`:

```yml
services:
  app:
    image: 'jc21/nginx-proxy-manager:3'
```

Then pull and start it:

```bash
docker compose pull app
docker compose up -d
```

v3 recognises the v2 database and takes it over the first time it starts. You don't need to change your volumes
or environment variables. If you set `SKIP_CERTBOT_OWNERSHIP`, you can remove it, as it no longer does anything.

### 3. Check everything works

1. Look for errors in the log:

   ```bash
   docker compose logs app
   ```

2. Log in to the Admin UI with your usual account and check that the version at the bottom of the page starts with
   **v3**.
3. Check that your hosts are all listed and show as **Online**.
4. Visit a few of your sites, including any that use an access list or a custom Nginx configuration.
5. If you have streams, connect to one.
6. Under **Certificates**, renew one certificate for each DNS provider you use. This shows now, rather than weeks from
   now, whether its credentials still work.

If something is wrong, see [Troubleshooting](#troubleshooting), or [go back to v2](#going-back-to-v2).

### 4. Replace unsupported DNS certificates

If you have certificates from the [list below](#dns-providers-that-need-attention), replace them before they expire.
A certificate's provider and credentials can't be edited, so you create a new one and switch your hosts to it. See
[Replacing a certificate](/dns-providers/#replacing-a-certificate) for the steps.

v3 tries to renew certificates 30 days before they expire. Until you replace an unsupported one, you'll see
`certificate renewal failed` in the log during that time.

## DNS providers that need attention

The ID is what the **Provider** column shows. Every provider that isn't listed here keeps working without
changes.

### No longer supported

lego has no equivalent for these:

| Provider | ID |
| --- | --- |
| cdmon | `cdmon` |
| CloudXNS | `cloudxns` |
| First Domains | `firstdomains` |
| FreeDNS | `freedns` |
| Google Domains | `googledomains` |
| hoster.by | `hosterby` |
| Hover | `hover` |
| ip-projects.de | `ip-projects` |
| Isset | `isset` |
| LWS | `lws` |
| MC-HOST24 | `mchost24` |
| Neostrada | `neostrada` |
| rockenstein AG | `rockenstein` |
| Strato | `strato` |
| TransIP | `transip` |

To replace a certificate that uses one of these, you can:

- use the HTTP challenge, if your server can be reached on port 80 and you don't need a wildcard certificate, or
- move the domain's DNS to a [provider that is supported](https://go-acme.github.io/lego/dns/).

### Supported, but you need a new certificate

These providers work in v3 but need different credentials from the ones v2 stored. Create a new certificate with the
provider and settings shown:

| Provider in v2 | ID | What to use in v3 |
| --- | --- | --- |
| ACME-DNS | `acmedns` | **Joohoi's ACME-DNS**. Registration files on disk can't be used, so it needs a storage server address. |
| DNSPod | `dnspod` | **Tencent Cloud**, with a secret ID and key. |
| Hurricane Electric | `he` | **Hurricane Electric DNS**, with a dynamic DNS key instead of your website login. |
| Hurricane Electric - DDNS | `he-ddns` | **Hurricane Electric DNS**, with each domain and its key. |
| NodeRings | `noderings` | **NodeRings**, with `NODERINGS_TOKEN` in place of `dns_noderings_token`. |
| Oracle Cloud Infrastructure DNS | `oci` | **Oracle Cloud**, with the key itself instead of a path to a config file. |

These three only need a new certificate if you used the setting described:

| Provider | ID | Affected if |
| --- | --- | --- |
| ClouDNS | `cloudns` | You used `dns_cloudns_sub_auth_user`. Use `dns_cloudns_auth_id` or `dns_cloudns_sub_auth_id`. |
| cPanel | `cpanel` | You used a password. Use `cpanel_token`. |
| Selectel API v2 | `selectelv2` | Always, as v3 needs the project ID. Add `SELECTELV2_PROJECT_ID`. |

See [DNS Providers](/dns-providers/) for how to enter credentials in v3.

## Troubleshooting

### The Admin UI doesn't load after upgrading to v3

Check the log with `docker compose logs app`. If it says:

```
this database is from an older Nginx Proxy Manager release and is missing migrations ...
```

then the database wasn't updated by the latest v2 first. v3 stopped before changing any of your data. Set
the image tag back to `2` and follow the [upgrade steps](#upgrade) from step 1.

### v3 asks you to set up a database

v3 couldn't find your existing database. Don't complete the setup screen, as that would start a new, empty
install. Check that `docker-compose.yml` still has the same `/data` volume and `DB_*` environment variables
that you used with v2.

### A certificate won't renew

If the error is `Unknown DNS provider`, or says that credentials are missing, look for the provider under
[DNS providers that need attention](#dns-providers-that-need-attention). For anything else, see
[If a DNS challenge fails](/dns-providers/#if-a-dns-challenge-fails).

## Going back to v2

To go back, restore the backup rather than only changing the image tag. Anything you changed after making
the backup is lost.

1. Stop Nginx Proxy Manager, move the v3 files out of the way, and restore the v2 ones:

   ```bash
   docker compose stop app
   mkdir npm-v3-files
   sudo mv data letsencrypt docker-compose.yml npm-v3-files/
   sudo tar -xzpf npm-v2-files.tar.gz
   ```

2. If you use MySQL / MariaDB or Postgres, replace the database with your dump. **This deletes the current Nginx Proxy
   Manager database**, so check that you have the dump first.

   ::: code-group

   ```bash [MariaDB]
   docker compose exec -T db sh -c \
     'mariadb -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" -e "DROP DATABASE $MYSQL_DATABASE; CREATE DATABASE $MYSQL_DATABASE"'
   docker compose exec -T db sh -c \
     'mariadb -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE"' < npm-v2-database.sql
   ```

   ```bash [MySQL]
   docker compose exec -T db sh -c \
     'mysql -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" -e "DROP DATABASE $MYSQL_DATABASE; CREATE DATABASE $MYSQL_DATABASE"'
   docker compose exec -T db sh -c \
     'mysql -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE"' < npm-v2-database.sql
   ```

   ```bash [Postgres]
   docker compose exec -T db sh -c \
     'dropdb -U "$POSTGRES_USER" "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
   docker compose exec -T db sh -c \
     'psql -q -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < npm-v2-database.sql
   ```

   :::

3. Check that the image tag in the restored `docker-compose.yml` is the v2 one you were using, not `latest`. Then
   start it:

   ```bash
   docker compose up -d
   ```

Once v2 is working again, you can delete `npm-v3-files`.
