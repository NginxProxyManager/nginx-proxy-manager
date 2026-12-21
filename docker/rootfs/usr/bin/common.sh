#!/bin/bash

set -e

CYAN='\E[1;36m'
BLUE='\E[1;34m'
YELLOW='\E[1;33m'
RED='\E[1;31m'
RESET='\E[0m'
export CYAN BLUE YELLOW RED RESET

PUID=${PUID:-0}
PGID=${PGID:-0}

# If changing the username and group name below,
# ensure all references to this user is also changed.
# See docker/rootfs/etc/logrotate.d/nginx-proxy-manager
# and docker/rootfs/etc/nginx/nginx.conf
NPMUSER=npm
NPMGROUP=npm
NPMHOME=/tmp/npmuserhome
export NPMUSER NPMGROUP NPMHOME

# Query the certbot version just once and use it elsewhere
CERTBOT_VERSION="$(certbot --version | grep -Eo '[0-9](\.[0-9]+)+')"
export CERTBOT_VERSION

if [[ "$PUID" -ne '0' ]] && [ "$PGID" = '0' ]; then
	# set group id to same as user id,
	# the user probably forgot to specify the group id and
	# it would be rediculous to intentionally use the root group
	# for a non-root user
	PGID=$PUID
fi

export PUID PGID

log_info () {
	echo -e "${BLUE}❯ ${CYAN}$1${RESET}"
}

log_error () {
	echo -e "${RED}❯ $1${RESET}"
}

# The `run` file will only execute 1 line so this helps keep things
# logically separated

log_fatal () {
	echo -e "${RED}--------------------------------------${RESET}"
	echo -e "${RED}ERROR: $1${RESET}"
	echo -e "${RED}--------------------------------------${RESET}"
	/run/s6/basedir/bin/halt
	exit 1
}

# param $1: group_name
get_group_id () {
	if [ "${1:-}" != '' ]; then
		getent group "$1" | cut -d: -f3
	fi
}

# param $1: value
is_true () {
	VAL=$(echo "${1:-}" | tr '[:upper:]' '[:lower:]')
	if [ "$VAL" == 'true' ] || [ "$VAL" == 'on' ] || [ "$VAL" == '1' ] || [ "$VAL" == 'yes' ]; then
		echo '1'
	else
		echo '0'
	fi
}

is_mounted() {
	awk -v p="$1" '$5 == p { found=1 } END { exit !found }' /proc/self/mountinfo
}

# chown -R to the npm user, leaving out read-only mounts inside the folder
# (a file or folder mounted with :ro): chown fails on them and stops startup
chown_npm() {
	local path="$1" skip=() mnt
	while IFS= read -r mnt; do
		# mountinfo writes a space as \040 (octal); turn those back into characters
		mnt=$(printf '%b' "${mnt//\\/\\0}")
		# find -path reads its argument as a pattern; escape \ * ? [ to match the literal path
		mnt=${mnt//\\/\\\\}; mnt=${mnt//\*/\\*}; mnt=${mnt//\?/\\?}; mnt=${mnt//\[/\\[}
		skip+=(-path "$mnt" -prune -o)
	done < <(awk -v p="$path" '($5 == p || index($5, p "/") == 1) && $6 ~ /(^|,)ro(,|$)/ { print $5 }' /proc/self/mountinfo)
	find "$path" "${skip[@]}" -exec chown -h "$PUID:$PGID" {} +
}
