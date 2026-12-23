---
outline: deep
---

# Custom Locations

A proxy host can send some paths to other upstreams with custom locations. This page explains how NPM keeps a
broken or unreachable custom location from taking the whole host, or nginx, offline, and what the statuses in the
UI mean.

## How a location reaches its upstream

nginx has to turn the upstream host name into an IP address. NPM renders each custom location in one of two ways:

- **Dynamic** (the default): the host name goes into a variable and nginx looks it up through its
  [resolver](/advanced-config/#disable-nginx-resolver) on each request, caching the answer for 10 seconds. If the container behind it
  is stopped, removed or renamed, only that location answers `502 Bad Gateway` until the name resolves again. nginx
  keeps running, and the location picks up a new container IP without a reload.
- **Static**: the host name is written into the config as it is. nginx looks it up once, when the config is loaded.
  Before this change every custom location worked this way, and one unresolvable name made nginx reject the whole
  configuration.

NPM picks the mode for each location every time it writes the host's config:

| Upstream | Mode |
| --- | --- |
| IP address | static |
| Name listed in `/etc/hosts`, for example from `extra_hosts` or `host.docker.internal` | static, because nginx's resolver doesn't read `/etc/hosts` |
| Name that nginx's resolver knows | dynamic |
| Name that only the system resolver knows, for example through a search domain in `/etc/resolv.conf` | static |
| Name that doesn't resolve at all | dynamic, with status **unresolved**. A location that has to be static for one of the reasons below answers `502` itself instead, if nginx can't resolve the name either |
| An nginx variable, for example `$backend` with `set $backend app;` in the advanced configuration, or `app-$stage` (only locations saved before v2.17, the API no longer accepts a `$` in a forward host) | static, written as it is: nginx already resolves it per request |
| Location whose forward path contains an nginx variable, for example `/api/$arg_id` or `$request_uri` | static, written as it is: nginx already resolves it per request (a name that doesn't resolve still shows **unresolved**) |
| Location whose configuration could work differently in the dynamic mode, see below | static |
| `NPM_LOCATION_DYNAMIC_DNS=false`, or the resolver is disabled (`DISABLE_RESOLVER`) | static |

Both modes forward requests the same way: the request path, forward path, query string and redirects from the
upstream are handled exactly as before. To do this, the dynamic mode adds a `set $npm_loc_<n>_host` line, a
`proxy_redirect` line and, with a forward path, a `rewrite ... break` line, which changes `$uri` and the captures
(`$1`) for everything that runs after it.

### When a location stays static

Those lines, and nginx's resolver, can change what your own configuration does: a Lua handler that denies a path would
see the forwarded path, `limit_except` and `break` skip the added lines, and so on. So a location is only dynamic when
NPM knows that everything in its configuration works the same in both modes. All of these must be true:

- The advanced configuration of the location only has settings for headers (`proxy_set_header`, `add_header`,
  `proxy_hide_header`, `more_set_headers`, ...), timeouts, buffering, body size, `gzip`, `proxy_ssl_*`, `proxy_cache`,
  `allow` / `deny`, `auth_basic` and `auth_request`. Any other directive, for example `if`, `set`, `rewrite`, `location`,
  `error_page`, `limit_except`, `resolver`, `proxy_redirect` or a Lua handler, keeps the location static.
- The same holds for what the location inherits from the host's advanced configuration, from
  `/data/nginx/custom/server_proxy.conf`, `http.conf` and `http_top.conf`, and from `/etc/nginx/conf.d/*.conf`. Lines that
  a location doesn't inherit are fine there: `server` and `location` blocks, `set`, `if`, `return`, `rewrite`, `ssl_*`,
  `map`, `limit_req_zone`, ...
- NPM can read every file these include. It reads them as nginx does: relative paths from `/etc/nginx/`, wildcards
  (but not character classes such as `[[:alpha:]]`), includes inside included files. A missing file, a FIFO, a socket
  or a file larger than 4 MB counts as unreadable.
- With a forward path, those settings only use variables that the rewrite can't change, such as `$host`, `$scheme`,
  `$remote_addr`, `$request_uri`, `$args`, `$http_*`, `$arg_*` and `$cookie_*` (not `$uri`, `$1` or a variable of your
  own), and the path and forward path have no `%`, `$`, `?`, `#` or characters outside of ASCII.

Every other location is written with the literal name, exactly as before this change, as long as the name resolves. When
it doesn't, a literal name would make nginx reject the whole configuration, and the dynamic mode could skip a check of
the path. NPM then writes a placeholder that answers `502` for the location (status **unresolved**) and puts the real
location back once the name resolves, see [Location statuses](#location-statuses).

NPM picks the mode when it writes the host's config. After changing an included file or a file in
`/data/nginx/custom/` or `/etc/nginx/conf.d/`, save the hosts that use it again.

### Paths of cached assets

With **Cache Assets** and a forward path, the nested location for assets (see [Cache Assets](#cache-assets)) needs that
rewrite in both modes: nginx doesn't allow a path in `proxy_pass` there. A check that runs after it would see the
**forwarded** path, for example `/x/private/a.css` instead of `/u/private/a.css`. So NPM only sends the assets to the
location's own upstream when it knows that nothing can see the difference:

- The settings of the location, and those it inherits, are the ones listed above for the dynamic mode, or
  `proxy_redirect`, `proxy_next_upstream`, `resolver`, `sub_filter` or a cache setting listed under
  [Cache Assets](#cache-assets) (not `proxy_store`). They only use the variables listed above, or one that a `set`
  line of the location outside of an `if` sets.
- Written directly in the location, those settings may also use `$uri` and `$document_uri`: the asset location reads
  them from a copy made before the rewrite.
- `set`, `if`, `return`, `rewrite` and `limit_except` in the location are fine, they run before the rewrite or with the
  same path. In an included file, `limit_except` is not.
- NPM can read every included file.

Otherwise, for example with a Lua handler in the host's advanced configuration, the assets work as they did before this
change: they come from the host's main upstream, with their original path and without the forward path. The access list,
`auth_request`, `auth_basic` and Lua handlers of the location and the host apply to them, but the location's own `set`,
`if`, `return` and `rewrite` lines, its `limit_except` and its header lines (`proxy_set_header`, `add_header`) don't. To
get the assets from the location's upstream, remove the setting that prevents it, the forward path (the upstream then gets the full path), or
switch off Cache Assets for the host.

The rewrite also has limits of its own, for assets that go to the location's upstream:

- A `break;` in the advanced configuration, and `limit_except` for the methods it restricts, skip the rewrite: the asset
  is requested from the upstream with its original path.
- `%2F`, `%3F`, `%24`, encoded control characters and bytes that aren't UTF-8 in the forward path reach the upstream
  encoded twice (`%252F`). Other percent-encoding, such as `%20` or `%C3%A9`, is sent as it is.
- With a `?` in the forward path, the client's query string is appended with `&`.

A forward path with an nginx variable is written into the config exactly as before too
(`proxy_pass http://app:8080/api/$arg_id;`). nginx sends such a URI as it is: `/a/foo?id=42` on location `/a/` reaches
the upstream as `/api/42`, without the rest of the path and without the query string. With "Cache Assets" the nested
asset location uses the same `proxy_pass`, so `/a/app.css?id=5` reaches the upstream as `/api/5` too (cached).

The same applies to a regular-expression or named location with a forward path: nginx only accepts a URI there when
it contains a variable, for example `~ ^/api/(.*)$` with forward path `/v1/$1`, which sends `/api/users/7` to the
upstream as `/v1/users/7`. Such a location is written as it is.

A forward host with an nginx variable, such as `$backend` or `app-$stage`, is written into the config exactly as before
(`proxy_pass http://$backend:8080;`), without the extra lines, also with `NPM_LOCATION_DYNAMIC_DNS=false`. NPM doesn't
check or monitor such an upstream. With "Cache Assets" its assets use the same `proxy_pass`.
Since v2.17 the API refuses a `$` in a forward host, so this only applies to locations saved before. A forward path
can still use variables such as `$1` or `$request_uri`, but not the braced form (`${name}`): the API refuses braces.

To go back to the old literal rendering for every location:

```yml
    environment:
      NPM_LOCATION_DYNAMIC_DNS: 'false'
```

Existing hosts are written again with the new setting when NPM restarts (unless `NPM_RECONCILE_ON_START=false`).

### Cache Assets

With "Cache Assets" enabled, assets (`.css`, `.js`, images, fonts) under a custom location are fetched from that
location's own upstream and cached. Before, they were fetched from the host's main upstream, past the location's
advanced configuration. This holds for prefix locations (`/api/`, `^~ /api/`). In a regular-expression location the
host-level asset location, which comes first in the server block, still takes the assets to the host's main upstream,
as before. Exact (`= /x`) and named (`@x`) locations have no asset caching of their own. With a forward path, some
settings keep the assets at the host's main upstream too, see [Paths of cached assets](#paths-of-cached-assets).

NPM puts a nested asset location into the custom location. nginx doesn't run the `set`, `if`, `return` and `rewrite`
lines of a location in a location nested in it, so the asset location repeats the whole location: its advanced
configuration (at the same place, before the proxy directives), access list, headers and proxy settings, plus the
cache settings. Assets go through the same checks and rewrites as every other request of the location, for example
`if ($http_x_token != secret) { return 403; }`, a `set` inside an `if`, or a `rewrite`.

- `location` blocks in the advanced configuration are not repeated (nginx doesn't allow a prefix location inside the
  asset location). They still work for the location as before; as before, an asset request such as
  `/api/inner/app.css` goes to the asset location rather than to a nested `location /api/inner/` (unless that one is
  `^~` or `=`, or a nested regular-expression location matches first).
- A cache setting that the advanced configuration sets itself (`expires`, `proxy_cache`, `proxy_cache_key`,
  `proxy_read_timeout`, `proxy_connect_timeout`, `if_modified_since`, `proxy_ignore_headers`,
  `proxy_cache_use_stale`, `access_log`) replaces NPM's value for the assets too, for example `proxy_cache off;` turns
  caching off for the location's assets. So does `proxy_store` (nginx doesn't allow it together with `proxy_cache`):
  the assets are stored like the location's other responses, not cached.
- A `proxy_redirect` in the advanced configuration of the location or the host applies to the assets as well.

An advanced configuration with an `include` (for example Authelia's `include /snippets/proxy.conf;` and
`include /snippets/authelia-authrequest.conf;`) is not repeated as a whole: nginx rejects a second copy of the
included file in the asset location when it sets one of the cache settings above (`"expires" directive is duplicate`)
or contains a `location` block. The asset location then repeats the advanced configuration without the list settings
`proxy_set_header`, `add_header`, `more_set_headers` / `more_set_input_headers`, `allow` / `deny`, `error_page`, `auth_request_set`, `limit_req`,
`limit_conn`, `set_real_ip_from`, `proxy_redirect`, `proxy_pass_header`, `proxy_cookie_*`, `proxy_cache_bypass`,
`proxy_no_cache`, `sub_filter`, `valid_referers`, `mirror`, `error_log`, `index`, `*_types`. It sets no
headers or access rules of its own, so it inherits these from the location, those from included
files too (`auth_request` of Authelia or authentik, the access list). Every other line is repeated as without an `include`:
`set`, `if`, `return`, `rewrite`, `set_by_lua_block`, `set_if_empty` and the other `set_*` directives, Lua handlers,
`auth_basic`, `limit_except` blocks. Each `include` line is replaced by the `set`, `if`, `return`, `rewrite`, `break`
and `set_*` lines of the included file, so a guard in a snippet applies to the assets too. An `include` NPM can't read
is kept as it is. Two things differ from the location itself:

- The cache settings of the asset location replace those of an included file for the assets (an `expires 7d;` in the
  included file doesn't apply to them, NPM's `expires @30m;` does). A cache setting written directly in the advanced
  configuration still applies, and so do `proxy_cache_bypass` and `proxy_no_cache` of an included file.
- The asset location hides headers of its own (`proxy_hide_header Last-Modified;` and others), so a
  `proxy_hide_header` in an included file doesn't apply to the assets. One written directly in the advanced
  configuration does.

## Location statuses

After every save, NPM reports a status for each custom location. The UI shows it on the location, and the API returns
it in `meta.nginx_locations` of the proxy host:

| Status | Meaning | What nginx does |
| --- | --- | --- |
| `ok` | The location is active. | Proxies to the upstream. |
| `unresolved` | The upstream name, or a name written in the location's advanced configuration, doesn't resolve right now, for example because the container is stopped. | Answers `502` for this location until the name resolves. The rest of the host works. |
| `quarantined` | nginx rejected the location, or NPM knows it would. The message says why, for example an unknown directive in its advanced configuration, a forward path without an nginx variable on a regular-expression or named location (nginx rejects that URI; a capture such as `/v1/$1` or `$request_uri` works), or a forward path with spaces, quotes, `;`, `{`, `}`, `#` or `\` (nginx variables such as `$1` are fine). | Answers `503` for this path. If nginx rejects even that placeholder, for example because the path itself is invalid, the location is left out. |
| `disabled` | You switched the location off. | The location isn't in the config. Requests fall through to the host's other locations. |

Some nginx errors name no line, for example `unknown "x" variable` for a misspelled variable (nginx checks variables
after reading all files). Then NPM replaces the host's custom locations with placeholders to find the one that causes
it and quarantines only that one. If the error stays with every location replaced, it comes from the host itself and the
save fails as described below. The same happens for an error in a file that a location includes (nginx names the file,
for example `/snippets/app.conf:3`): NPM replaces the locations that include files, and an error that stays with all of
them replaced (for example in a file that nginx itself includes) fails the save.

Fix the cause and save the host again to bring a quarantined location back. An unresolved location comes back by
itself: NPM looks up the names of unresolved locations every 30 seconds and writes the host again when one resolves.
A dynamic location already works before that, one with a placeholder (its `mode` in the API is `null`) from then on.

Location paths that nginx itself rejects as duplicates are rejected when you save: the same exact path (`= /x`)
twice, or the same prefix path twice (`/x` and `^~ /x` count as the same). Regular-expression (`~`, `~*`) and named
(`@name`) locations may repeat; nginx uses the first one that matches.

## When nginx rejects a host

If nginx rejects the configuration of the host itself, for example because of an error in the host's advanced
configuration, the save fails with an error that names the problem and its line. **The previous configuration stays
active**, and so do the host's previous settings:

- a new host isn't created
- a change to an existing host isn't saved
- a host you try to enable stays disabled (when only the final nginx reload fails, the new config is in place and the
  host stays enabled)

When a new host asks for a new Let's Encrypt certificate, NPM first checks that nginx accepts the host without SSL.
If it doesn't, the host is not created and no certificate is requested, so a failed attempt doesn't leave an unused
certificate behind (and doesn't count against Let's Encrypt's rate limits).

The API answers `400` with the details:

```json
{
  "error": {
    "code": 400,
    "message": "Advanced configuration: unknown directive \"proxy_passs\" (line 3).",
    "details": {
      "kind": "nginx_config",
      "scope": "host",
      "host_type": "proxy_host",
      "host_id": 12,
      "file": "/data/nginx/proxy_host/12.conf",
      "line": 31,
      "location_index": null,
      "location_path": null,
      "nginx_output": "nginx: [emerg] unknown directive \"proxy_passs\" in /data/nginx/proxy_host/12.conf:31",
      "hint": "Check the spelling of the directive. If it comes from an nginx module, that module may not be available.",
      "hint_code": "unknown_directive",
      "area": "host_advanced",
      "relative_line": 3,
      "detail": "Unknown directive \"proxy_passs\"."
    }
  }
}
```

`scope` is `host` when this host's own configuration was rejected, and `global` when a file NPM doesn't manage was
rejected, for example one of your [custom configuration files](/advanced-config/#custom-nginx-configurations).

`message` is English. The UI words the error in its own language from the other fields: `area` and `relative_line`
say where it is (`host_advanced`: the host's advanced configuration, `location` / `location_advanced`: the custom
location `location_path`, or its advanced configuration), `reason` marks special cases (`conflict`,
`regenerated_conflict`, `too_many_broken_hosts`, `redacted`), `detail` is the humanised nginx error on its own and
`hint_code` names the hint. `detail` is shown as it is, it is not translated.

### Other broken hosts

nginx always checks the whole configuration. When the config file of *another* host breaks the check, for example
because a certificate file was deleted, NPM no longer refuses every change. NPM first checks the configuration again
without the host being saved. If the other host's file passes then, the change being saved is at fault (for example
the same `listen ... default_server` as another host, which nginx reports at the second definition, or an `include`
of another host's file): the save fails with scope `host` and the other host is not touched. Only a host whose file
fails on its own is repaired or taken out:

- an enabled host is regenerated from the database first (without a reload, with its own custom locations
  quarantined if needed). That fixes files written by older versions and files that were changed behind NPM's back.
- only if the regenerated config still fails at host level (or the host is disabled), its file is moved to
  `<id>.conf.err` (which nginx ignores) and the host is shown as offline, with `nginx_err` starting with
  `Disabled automatically:`

Some errors don't name a config file at all, for example
`open() "/data/logs/proxy-host-5_access.log" failed (13: Permission denied)` or a missing certificate. Such an error
is blamed on the host being saved when its new config mentions the path. Otherwise the candidates are the hosts
whose config mentions the path (any directive). A mention alone is never enough: a candidate is only repaired or
taken out when the check still fails without the host being saved, **and** the error goes away when the candidate is
taken out as well. When several hosts mention the path, for example hosts that share a certificate that went
missing, and no single one of them makes the error go away, they are taken out together: if the error goes away
then, each of them is regenerated and, if it still fails, taken out. If nothing passes that test, the save fails
with scope `global`.

Regenerating another host never disables it because of the change being saved: when the regenerated config only
fails together with the new config of the host being saved (for example both claim `listen ... default_server`),
the save fails with scope `host` as a conflict and the other host keeps its file.

At most 10 rounds of repairs run per save or reload (each one blocks other saves while it runs). After that the
save fails with scope `global` and the message `Too many broken host configs to repair in one go`, and all other hosts
keep the files and the status they had: regenerate all host configs (restart NPM, or run
`/app/scripts/regenerate-config` in the container, which has no such limit), then try again.

Save the affected host again once the cause is fixed.

### Upstreams that don't resolve

nginx looks up every upstream name that is written out in a config (`proxy_pass http://authentik:9000;`) when it loads
the config, and rejects all of it when one can't be resolved, for example because that container is stopped for a
moment. The next save, delete or reload then handles all hosts that name it in one go, without counting towards the 10
rounds of repairs, so that other hosts can still be changed:

- A custom location that uses the name answers `502`, the rest of its host stays online (status **unresolved**, see
  [Location statuses](#location-statuses)).
- A host whose own advanced configuration names it, or a stream to it, goes offline
  (`host "authentik" could not be resolved`). Saving such a host fails, and the other hosts are left alone.

Both come back without a save: NPM looks up the name every 30 seconds for as long as it takes, and writes the hosts
again when it resolves.

When a file that isn't a host's names the upstream, for example a snippet, no host is taken offline and the save fails
with scope `global`.

To keep a host online while an upstream in its advanced configuration is down, use a variable: nginx then looks the name
up for each request, and only answers `502` for that location. Write no path after the port, nginx then passes the
request's own path on.

```nginx
location /outpost.goauthentik.io {
    set $authentik authentik;
    proxy_pass http://$authentik:9000;
}
```

Requesting a certificate takes the hosts that use its domains out of nginx until the request is done. When nginx can't
load them again afterwards, for example because `/data/nginx/custom/http.conf` broke in the meantime, they are shown as
offline with the reason. NPM tries them again after 30 seconds, 2 minutes and 5 minutes, and they also come back with
the next reload nginx accepts. When only those hosts include the broken file, their configs are moved to
`<id>.conf.err` so other hosts can still be saved; after the last try, save them again once the file is fixed. A
certificate that was issued is kept.

### File directives in advanced configuration

Advanced configuration is trusted nginx configuration. Whoever may edit a host's advanced configuration can do
anything nginx and its modules can, so only give that permission to people you trust with the whole proxy. NPM checks
a few file directives to catch accidental and obvious damage to other hosts. **This check is not a security
boundary.** Other ways to write files are not covered: Lua, `root` or `alias` with `dav_methods`, and `proxy_store`,
`fastcgi_store`, `uwsgi_store` and `scgi_store`.

These are rejected with `400` (a validation error naming the directive):

- `access_log` / `error_log` writing into a configuration file nginx reads: any file in `/data/nginx/proxy_host/`,
  `redirection_host/`, `dead_host/`, `stream/`, `default_host/` or `temp/`, any `.conf` file elsewhere in
  `/data/nginx/` (for example `/data/nginx/custom/http.conf`), anything in `/etc/nginx/conf.d/`, and `.conf`,
  `.types` or `*_params` files in `/etc/nginx/`.
- `include` of a file in one of the generated directories above, also through a wildcard
  (`/data/nginx/*/1.conf`, `/data/nginx/proxy_hos[t]/1.conf`).
- For both: paths through `/proc/` or `/dev/fd/` (for example `/proc/self/root/...`), and in `access_log` a path
  whose fixed part before a variable could still lead to one of the files above (`/data/nginx/$name`).
- `access_log` paths that end with a variable when the fixed part is in `/data/nginx/` or `/etc/nginx/` or ends
  with `/` (`/data/nginx/custom/$http_x`, `/data/logs/$http_x`). Variables are filled in from the request and
  nginx doesn't strip `/` or `..` from them, so any client could pick the file: a header such as
  `X: /../proxy_host/1.conf` would append log lines to another host's config. Give the path a fixed ending
  instead, for example `/data/logs/$host.log`.
- `access_log` paths with a variable from the request (`$http_*`, `$arg_*`, `$cookie_*`, `$uri`, `$args`, regex
  captures such as `$1`, ...: anything but `$host`, `$server_name`, `$server_port`, `$server_addr`, `$remote_addr`,
  `$remote_port`, `$scheme`, `$status`, `$request_method`, `$msec`, `$pid` and `$connection`) that start with it
  (`$http_x`, `$http_x.log`, `$host$http_x`), don't end with a fixed file name extension after it
  (`/data/logs$http_x`, `/data/logs/$http_x.d/access`, `/data/logs/$http_x.conf`, `/data/logs/$http_x.npm-aside`), or have `..` after a
  variable. A variable that is `set` in the same advanced configuration counts as each value it is set to
  (`set $log /data/logs/$host.log; access_log $log;` is fine, `set $log $http_x; access_log $log;` is not); any
  other variable counts as one the request fills in.

Allowed are, for example: logs in `/data/logs/` or `/data/nginx/custom/*.log`, relative log paths such as
`logs/custom.log` (nginx resolves them in `/etc/nginx/nginx/`), `off`, `stderr`, `syslog:`, `/dev/stdout`,
`/data/logs/$http_x.log`, `root`, `alias` and `include` of your own snippets (`/data/nginx/custom/*.conf`,
`/snippets/*.conf`, `conf.d/include/*.conf`).

The directives are read the way nginx reads them: a quote or `#` in the middle of a word (`a"b`, `/#/x`) does not
start a string or a comment. The body of a `*_by_lua_block` directive is read as Lua, the way ngx_lua reads it
(strings, long brackets and `--` comments), and is not checked for directives. Hosts saved earlier keep working; the
check runs when a host is created or saved.

## Testing a configuration before saving

Every host dialog (proxy, redirection, 404 and stream) has a **Test** button next to **Save**. It checks the
settings in the form the way a save would, without saving anything:

- the same validation as a save: required fields, duplicate location paths, forbidden file directives, domain
  names used by another host
- nginx checks the generated configuration (`nginx -t`). Nothing is written to the database, nginx is not
  reloaded and no other host is changed. A new host is checked under a temporary file name that is removed again.
  A disabled host is checked as it would run once enabled; it stays disabled.
- the forward host and every enabled custom location (proxy hosts), or the forwarding host (TCP streams), are
  checked for DNS and a TCP connection, like the live check next to the fields. Only the first 20 targets of a
  host are checked this way; nginx still checks all of its locations.

The result is shown in the dialog: **Configuration OK** with the status of each custom location and whether the
targets are reachable, the error a save would fail with (switching to the custom location it is about), or the
custom locations nginx would disable. When the config file of another host is broken, the test checks without it
and tells you that saving would repair or disable that host (see [Other broken hosts](#other-broken-hosts)).

In the API this is `POST /api/nginx/proxy-hosts/test` (also `redirection-hosts`, `dead-hosts` and `streams`) with
the same body as creating a host. Add `id` to test changes to an existing host: like an update, the body is merged
over the stored host. A configuration nginx rejects is not an error here, the answer is `200` with `ok: false`:

```json
{
  "ok": false,
  "nginx_online": false,
  "nginx_err": "Advanced configuration: unknown directive \"proxy_passs\" (line 3).",
  "nginx_details": { "kind": "nginx_config", "scope": "host", "line": 31, "hint": "..." },
  "nginx_locations": [],
  "upstreams": [],
  "warnings": []
}
```

`ok` is `true` when nginx accepts the configuration as entered: the host would be online and no custom location
would be quarantined. Unresolved locations and unreachable targets don't fail the test, they are listed in
`nginx_locations` and `upstreams` (same fields as `POST /api/upstreams/check`, plus `location_index` and `path`).
An invalid body still answers `400`. Testing needs the permission to create hosts of that type, or to edit them
when `id` is given, and is limited to 30 tests per minute per user. The targets a test checks count towards the
same limit of 60 checked targets per minute as `POST /api/upstreams/check`. When that is used up, nginx is still
tested, but the targets are listed with `code: "rate_limited"` instead of being checked, and `warnings` says when
to try again.

## Status in the API

Every host type (proxy, redirection, 404 and stream) has these server-owned keys in `meta`. NPM ignores them in
requests and sets them when it writes the host's config:

| Key | Description |
| --- | --- |
| `nginx_online` | `false` only when the host's config is not active in nginx |
| `nginx_err` | Why the host is offline, otherwise `null` |
| `nginx_details` | The structured details of the failure (same shape as `error.details` above), otherwise `null`. `unresolved_host` is the upstream name NPM waits for, see above |
| `nginx_checked_at` | When the config was last written |
| `nginx_locations` | Proxy hosts only: one entry per custom location, `{ index, path, status, mode, code, params, message }`. `code` says why a location isn't `ok` (`empty_path`, `empty_host`, `invalid_host`, `invalid_path`, `unbalanced_braces`, `regex_forward_path`, `named_forward_path`, `unresolved`, `rejected`, `omitted`; more may be added), `params` holds its values (`host`, or nginx's error as `detail`), `message` is the same in English |

## Startup

Three steps keep one broken host from stopping nginx, every site, and the admin UI, when the container starts:

1. Before nginx starts, the container checks the configuration with `nginx -t`, as the user nginx runs as
   (`PUID`/`PGID`). It moves the host config file named in the error (warnings don't count) to `<id>.conf.err` and
   checks again, until nginx accepts the configuration. Many errors don't name a host config, for example a missing
   certificate, a log file nginx can't open, an unknown variable or an error in a snippet the host includes. For
   these the check is repeated with only some of the host configs until it is clear which one causes the error, for
   5 minutes at most. A broken snippet takes every host that includes it offline. When an upstream can't be resolved,
   all hosts whose config names it, or includes the snippet that does, are moved at once, because every check waits
   for DNS. When the error is there without any host (for example in `/data/nginx/custom/http.conf`), nothing is moved
   and nginx can't start until you fix it. This never stops the container from starting. Files left as
   `<id>.conf.npm-aside` by an interrupted check are put back first (or deleted when the `.conf` exists).
2. A few seconds after the backend is up, it regenerates host configs that are missing, were moved to `.err`, or were
   written by an older version (custom locations with the static form only). Then it reloads nginx once. Hosts that
   still fail are shown as offline with the reason.
3. Right after a host reboot, upstream containers may not be resolvable yet. NPM looks up the names of hosts that end
   offline because nginx could not find an upstream host (`host not found in upstream`, typical for streams) every 30
   seconds for as long as it takes. Hosts that end offline because of a file that is not their own (for example a
   snippet they include) are tried again after 30 seconds, 2 minutes and 5 minutes, and then stay offline until they
   are saved again.

To skip the second step:

```yml
    environment:
      NPM_RECONCILE_ON_START: 'false'
```

## Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `NPM_LOCATION_DYNAMIC_DNS` | `true` | Resolve custom location upstreams per request where possible. `false` renders every location with the literal host name. |
| `NPM_RECONCILE_ON_START` | `true` | Regenerate missing, broken or outdated host configs after the backend starts. When `false`, hosts whose config the startup check moved to `.err` are only shown as offline; save such a host again to bring it back. |
| `DISABLE_RESOLVER` | unset | No nginx resolver is generated. Custom locations then always use the static form. A proxy host's main target is still resolved per request, so the upstream check and the health status report a host name there as **No nginx resolver** unless a `resolver` is set in `/data/nginx/custom/http_top.conf`, `http.conf` or `server_proxy.conf`, in the host's advanced configuration (server level, for every target of the host) or in a custom location's advanced configuration (for that location). |
