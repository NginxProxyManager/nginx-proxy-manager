#!/command/with-contenv bash
# shellcheck shell=bash

# Fail2ban is opt-in with the `FAIL2BAN_ENABLED` env var.

set -e

if [ "$(is_true "${FAIL2BAN_ENABLED:-}")" = '1' ]; then
	log_info 'Fail2ban configuration ...'

	mkdir -p /run/fail2ban /data/fail2ban/{action.d,filter.d,jail.d}

	# A jail won't start unless its logpath matches at least one file, and nginx
	# may not have created any yet
	touch /data/logs/fallback_http_{access,error}.log
	chown "$PUID:$PGID" /data/logs/fallback_http_{access,error}.log

	# Link the user's config into place, after removing links from the last start
	find /etc/fail2ban -type l -lname '/data/fail2ban/*' -delete
	for FILE in /data/fail2ban/{fail2ban,jail}.local /data/fail2ban/{action,filter,jail}.d/*.{conf,local}; do
		[ -f "$FILE" ] || continue
		TARGET="/etc/fail2ban/${FILE#/data/fail2ban/}"
		if [ -e "$TARGET" ]; then
			log_error "Skipping $FILE because fail2ban already has a file with that name. Use a .local file to override it."
		else
			echo "- $FILE"
			ln -s "$FILE" "$TARGET"
		fi
	done
fi
