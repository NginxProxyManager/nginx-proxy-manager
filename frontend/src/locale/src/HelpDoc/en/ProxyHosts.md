## What is a Proxy Host?

A Proxy Host is the incoming endpoint for a web service that you want to forward.

It provides optional SSL termination for your service that might not have SSL support built in.

Proxy Hosts are the most common use for the Nginx Proxy Manager.

## Status and custom locations

The status column shows whether nginx actually serves the host:

- **Online**: the configuration is active.
- **Warning**: the host is online, but a custom location needs attention: nginx rejected it, so it was set aside (not served), or its forward host cannot be resolved right now (it stays enabled and answers 502 until the name resolves, then works again on its own), or a destination is not reachable. Click the status for details.
- **Error**: nginx did not accept the configuration of this host. It is usually offline; in some cases nginx still runs its previous configuration. Click the status for the reason.
- **Disabled**: the host was switched off.

A broken custom location no longer takes the whole host offline: a location nginx rejects is set aside, the rest of the host stays online, and the editor shows why (fix it and save the host to bring it back). A location whose forward host doesn't resolve is not set aside: it answers 502 until the host resolves, nothing has to be enabled again. Each location can also be switched off on its own.

The forward host fields suggest hosts that were used before and hosts found on the Docker network. To also list Docker containers, set `NPM_DOCKER_DISCOVERY=true` and give NPM access to the Docker API (a socket proxy is recommended, see the documentation). Picking a container with `npm.*` labels fills in the free fields of a new proxy host.
