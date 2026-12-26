---
outline: deep
---

# Certbot

Nginx Proxy Manager v3 no longer uses Certbot or installs DNS plugins. Certificates are issued
with lego, which is built in and supports every DNS provider in the list.

See [DNS Providers](/dns-providers/) for how to set up a DNS challenge, and for what changes
when you upgrade from v2.
