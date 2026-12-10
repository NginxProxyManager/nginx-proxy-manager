#!/command/with-contenv bash
# shellcheck shell=bash

set -e

log_info 'Checking paths ...'

# Ensure /data is mounted
if [ ! -d '/data' ]; then
	log_fatal '/data is not mounted! Check your docker configuration.'
fi
# Ensure /etc/letsencrypt is mounted
if [ ! -d '/etc/letsencrypt' ]; then
	log_fatal '/etc/letsencrypt is not mounted! Check your docker configuration.'
fi

# Create required folders
mkdir -p \
	/data/nginx \
	/data/custom_ssl \
	/data/logs \
	/data/access \
	/data/nginx/default_host \
	/data/nginx/default_www \
	/data/nginx/proxy_host \
	/data/nginx/redirection_host \
	/data/nginx/stream \
	/data/nginx/dead_host \
	/data/nginx/temp \
	/data/letsencrypt-acme-challenge \
	/run/nginx \
	/tmp/nginx/body \
	/var/log/nginx \
	/var/lib/nginx/cache/public \
	/var/lib/nginx/cache/private \
	/var/cache/nginx/proxy_temp

touch /var/log/nginx/error.log || true
chmod 777 /var/log/nginx/error.log || true
chmod -R 777 /var/cache/nginx || true
chmod 644 /etc/logrotate.d/nginx-proxy-manager

# Traffic stats: the GoAccess container runs this copy, see the docs.
# The backend trims the value before it reads it, and so does read here. They have to agree,
# or the UI offers reports that have no script to run them.
read -r stats_enabled <<< "${STATS_ENABLED:-}" || true
if [ "$(is_true "$stats_enabled")" = '1' ]; then
	# The backend writes which reports are switched on into this folder, and the requests to
	# build a report again into rebuild/, and it may not run as root. The ownership step only
	# goes through /data when /data itself has the wrong owner. rebuild/ is made here, before
	# the script is copied: the GoAccess container runs as root and makes it too when its
	# script changes, which would leave it to root.
	mkdir -p /data/stats/rebuild
	chown "$PUID:$PGID" /data/stats
	chown -h "$PUID:$PGID" /data/stats/rebuild
	cp /usr/share/nginx-proxy-manager/stats/goaccess.sh /data/stats/goaccess.sh
fi

# nginx has not been started yet, so any pid file here is stale. Remove it,
# otherwise a pid file owned by another user stops nginx starting as PUID:PGID
rm -f /run/nginx/nginx.pid
