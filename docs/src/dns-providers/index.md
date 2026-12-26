---
outline: deep
---

# DNS Providers

A DNS challenge proves you control a domain by creating a temporary TXT record with your DNS
provider. Use it to get wildcard certificates (`*.example.com`), or certificates for hosts that
Let's Encrypt cannot reach on port 80.

## How it works in v3

Nginx Proxy Manager v3 issues and renews certificates with [lego](https://go-acme.github.io/lego/),
which is built into the application. Every provider lego supports is available straight away:

- Nothing is downloaded or installed when you pick a provider.
- There are no Python packages, so providers cannot conflict with each other.
- You can use as many different providers in one installation as you like.

Earlier versions used Certbot and installed a separate plugin for each provider. That is gone.
See [Upgrading from v2](#upgrading-from-v2) if you already have DNS certificates.

## Requesting a certificate

1. Go to **SSL Certificates** and add a Let's Encrypt certificate, or open the SSL tab of a host.
2. Turn on **Use DNS Challenge**.
3. Pick your **DNS Provider**. The **Credentials File Content** box fills with a template.
4. Replace each `<placeholder>` with your own value and delete the lines you don't need.
5. Save. The record is created, checked, validated by Let's Encrypt and then removed.

### Credentials format

Write one setting per line, as `NAME = value`:

```ini
# Other settings: https://go-acme.github.io/lego/dns/porkbun/
PORKBUN_API_KEY = pk1_0123456789abcdef
PORKBUN_SECRET_API_KEY = sk1_0123456789abcdef
```

- Lines starting with `#` or `;` are comments.
- Names are not case sensitive, and quotes around a value are removed.
- Each value must fit on one line.

The names are the environment variables from that provider's page in the
[lego DNS provider list](https://go-acme.github.io/lego/dns/). The template only lists the
credentials. The link at its top leads to the provider's other settings, such as `*_TTL`,
`*_PROPAGATION_TIMEOUT` or a custom API URL. Add any of them as extra lines.

Nginx Proxy Manager only accepts the settings listed for the provider you chose. Any other
line is ignored.

::: warning
Credentials are stored in plain text in the Nginx Proxy Manager database. Create an API token
that can only edit DNS records, and only for the zones you need, wherever your provider allows it.
:::

### Propagation Seconds

- **Left empty:** after creating the record, Nginx Proxy Manager asks your zone's authoritative
  nameservers until the record shows up, then asks Let's Encrypt to validate. This suits most
  providers.
- **A number:** Nginx Proxy Manager waits that many seconds and then asks Let's Encrypt to
  validate, without checking the record itself. Use this for providers that are slow to publish
  changes, or whose nameservers answer differently from server to server.

## Provider notes

Settings that point at a file on the server are not accepted, for example `*_FILE`, `*_PATH`,
`AKAMAI_EDGERC` or `AWS_PROFILE`. Give the value itself instead. Most providers work as they do
in the lego documentation. These ones differ:

| Provider | What to know |
| --- | --- |
| Google Cloud | Paste the whole service account key JSON as `GCE_SERVICE_ACCOUNT`, on **one line**. The project is read from the key. |
| Azure DNS | `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` and `AZURE_TENANT_ID` are required. Managed identity and Azure CLI logins are not used. |
| Oracle Cloud | Give the private key as `OCI_PRIVATE_KEY`: the PEM key, base64 encoded. Instance principal authentication is not used. |
| Amazon Lightsail | `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` are required. |

The server's own cloud identity is never used for these providers. Without the check, anyone
who can request a certificate could change DNS records with the server's permissions.

These lego providers are not offered:

- `exec` and `manual`, which run a program or wait for someone at a terminal.
- HyperOne and TransIP, which only read credentials from files on disk.
- Providers lego marks as deprecated, or whose service has shut down. Most have a newer
  replacement in the list.

## Upgrading from v2

Certificates created with v2 keep renewing with the credentials they already have. You don't
need to change anything. Renewals for these providers keep using the v2 Certbot format, such as
`dns_cloudflare_api_token = ...`. The template in the form uses that format too.

Those providers also accept the lego names. A lego name overrides the matching
Certbot setting, which helps when lego needs a value the Certbot plugin never asked for:

| Provider | Change |
| --- | --- |
| Selectel API v2 | lego needs the project ID, not the project name. Add `SELECTELV2_PROJECT_ID = <uuid>`. |
| cPanel | Only API token login is supported. Make sure `cpanel_token` is set. |
| ClouDNS | `dns_cloudns_sub_auth_user` is not supported. Use `dns_cloudns_auth_id` or `dns_cloudns_sub_auth_id`. |
| Azure | With one `dns_azure_zone` line, that zone is used directly. With several, the zone is found automatically. |
| DnsMulti | Existing certificates still renew. For new ones, pick the provider from the list instead. |

### Providers that can't be carried over

Some Certbot plugins have no lego equivalent, or used settings that can't be converted. Renewing
a certificate that uses one of these fails with `Unknown DNS provider` or a missing-credentials
error:

- **No lego provider:** cdmon, CloudXNS, First Domains, FreeDNS, Google Domains, hoster.by,
  Hover, ip-projects.de, Isset, LWS, MC-HOST24, Neostrada, rockenstein, Strato.
- **Settings can't be converted:**
  - ACME-DNS, Oracle Cloud and TransIP pointed at files on disk.
  - Hurricane Electric used the website login.
  - Hurricane Electric DDNS has no domain to pair its password with.
  - DNSPod used a legacy token.

To move one of these certificates, edit it, choose a provider from the list (for example
**Hurricane Electric DNS** or **Tencent Cloud**), enter credentials in the lego format and save.
If your DNS host has no provider at all, consider moving the zone to one that does, or use the
HTTP challenge.

## If a DNS challenge fails

1. Read the error shown in the UI and the container logs (`docker compose logs`). Credential
   values are removed from these messages.
2. Check every value against your provider's page in the
   [lego documentation](https://go-acme.github.io/lego/dns/), and that the token can edit the
   zone for your domain.
3. If the record is created but validation fails, try a **Propagation Seconds** value such as
   `120`.
4. If a provider itself misbehaves, check the [lego issues](https://github.com/go-acme/lego/issues).
   Nginx Proxy Manager picks up fixes when it updates lego.

## For contributors

The provider list comes from the lego version in `backend/go.mod`, so there is nothing to edit
by hand to add a provider. After lego is updated, run:

```bash
cd backend && go generate ./internal/acme
```

The unit tests fail if the generated list is out of date. The v2 Certbot mappings are in
`backend/internal/acme/certbot.go`.
