#!/command/with-contenv bash
# shellcheck shell=bash

set -e

log_info 'Setting ownership ...'

# root
chown root /tmp/nginx

locations=(
	"/data"
	"/etc/letsencrypt"
	"/run/nginx"
	"/tmp/nginx"
	"/var/cache/nginx"
	"/var/lib/logrotate"
	"/var/lib/nginx"
	"/var/log/nginx"
	"/etc/nginx/nginx"
	"/etc/nginx/nginx.conf"
	"/etc/nginx/conf.d"
)

chownit() {
	local dir="$1"
	local recursive="${2:-true}"

	local have
	have="$(stat -c '%u:%g' "$dir")"
	echo "- $dir ... "

	if [ "$have" != "$PUID:$PGID" ]; then
		if [ "$recursive" = 'true' ] && [ -d "$dir" ]; then
			chown -R "$PUID:$PGID" "$dir"
		else
			chown "$PUID:$PGID" "$dir"
		fi
		echo "    DONE"
	else
		echo "    SKIPPED"
	fi
}

# For a folder whose files come from the image, such as certbot's site-packages. On overlayfs,
# Docker's default storage driver, chown first copies each file whole into the container layer
# and syncs it to disk, so the time goes into waiting on the disk rather than into chown.
# Several chowns at a time finish much sooner: 4 per CPU the container may run on, as they
# mostly wait on the disk, each given 4 times as many files as there are chowns running. The
# folder itself is changed last, so a run that is cut short is not SKIPPED at the next start
# but done again.
chownit_parallel() {
	local dir="$1"

	local have jobs
	have="$(stat -c '%u:%g' "$dir")"
	jobs="$(($(nproc) * 4))"
	echo "- $dir ... "

	if [ "$have" != "$PUID:$PGID" ]; then
		find "$dir" -mindepth 1 -print0 | xargs -0 -r -P "$jobs" -n "$((jobs * 4))" chown -h "$PUID:$PGID"
		# set -e only sees xargs: stop as well when find could not read the whole folder,
		# rather than marking it done with files that were never visited
		if [ "${PIPESTATUS[0]}" -ne 0 ]; then
			return 1
		fi
		chown "$PUID:$PGID" "$dir"
		echo "    DONE"
	else
		echo "    SKIPPED"
	fi
}

for loc in "${locations[@]}"; do
	chownit "$loc"
done

# Ensure the JWT key file is owned by the runtime user, even when the /data
# directory ownership already matches PUID:PGID (chownit skips recursion then)
if [ -f /data/keys.json ]; then
	if [ "$(stat -c '%u:%g' '/data/keys.json')" != "$PUID:$PGID" ]; then
		chown "$PUID:$PGID" /data/keys.json
	fi
fi

if [ "$(is_true "${SKIP_CERTBOT_OWNERSHIP:-}")" = '1' ]; then
	log_info 'Skipping ownership change of certbot directories'
else
	log_info 'Changing ownership of certbot directories, this may take some time ...'
	chownit "/opt/certbot" false
	chownit "/opt/certbot/bin" false

	# Handle all site-packages directories efficiently
	find /opt/certbot/lib -type d -name "site-packages" | while read -r SITE_PACKAGES_DIR; do
		chownit_parallel "$SITE_PACKAGES_DIR"
	done
fi
