#!/command/with-contenv bash
# shellcheck shell=bash

# Makes sure nginx can start: when `nginx -t` fails because of the config file of a
# proxy/redirection/404 host or stream, that file is moved to <file>.err (which nginx
# does not include) and the test is repeated. Without this one broken host, for example
# a custom location pointing at a container that is not running, keeps nginx and with it
# every site and the admin UI from starting.
#
# The backend regenerates these hosts once it is up and marks the ones that are still
# broken as offline in the UI.
#
# The test runs as the user nginx and the backend run as (PUID:PGID). `nginx -t` creates
# files (log files on a fresh volume, the pid file, ...) and as root they would end up
# owned by root, which nginx running as PUID can't open.
#
# This script never fails the container start.

log_info 'Validating nginx config ...'

# Earlier versions ran this test as root and left root owned files behind: log files of
# every host (/data/logs/proxy-host-1_access.log, ...), the pid file, temp and cache
# directories and /etc/nginx/nginx/off (from `error_log off`). 30-ownership.sh doesn't
# look inside a directory that is already owned by PUID:PGID, and nginx running as
# PUID fails to open them ("Permission denied", no file or line to blame). Give back
# whatever isn't owned by the runtime user. Only the files that are wrong are touched.
if [ "$PUID" != '0' ]; then
	for NGINX_VALIDATE_PATH in /data/logs /var/log/nginx /run/nginx /tmp/nginx /var/lib/nginx /var/cache/nginx /etc/nginx/nginx/off; do
		if [ -e "$NGINX_VALIDATE_PATH" ]; then
			find "$NGINX_VALIDATE_PATH" \( ! -user "$PUID" -o ! -group "$PGID" \) -exec chown -h "$PUID:$PGID" {} + 2>/dev/null || true
		fi
	done
fi

# A backend that was killed while it tested a host that isn't saved yet leaves that host's
# config behind: nginx would serve it, or fail to start because of it. Before the loop
# below, which would put back an .npm-aside of it.
rm -f /data/nginx/{proxy_host,redirection_host,dead_host,stream}/npm-dry-run.conf{,.err,.npm-aside} || true

# The backend moves host configs to <file>.npm-aside for a moment while it tests without
# them. A backend that was killed right then leaves them there: put them back (or drop
# them when the .conf was written again since).
for NGINX_VALIDATE_ASIDE in /data/nginx/proxy_host/*.conf.npm-aside /data/nginx/redirection_host/*.conf.npm-aside /data/nginx/dead_host/*.conf.npm-aside /data/nginx/stream/*.conf.npm-aside /data/nginx/default_host/*.conf.npm-aside; do
	[ -e "$NGINX_VALIDATE_ASIDE" ] || continue
	NGINX_VALIDATE_CONF="${NGINX_VALIDATE_ASIDE%.npm-aside}"
	if [ -e "$NGINX_VALIDATE_CONF" ]; then
		rm -f "$NGINX_VALIDATE_ASIDE" || log_error "Could not remove stale ${NGINX_VALIDATE_ASIDE}"
	elif mv -f "$NGINX_VALIDATE_ASIDE" "$NGINX_VALIDATE_CONF"; then
		log_info "Restored ${NGINX_VALIDATE_CONF} from an interrupted config test"
	else
		log_error "Could not restore ${NGINX_VALIDATE_CONF} from ${NGINX_VALIDATE_ASIDE}"
	fi
done

# Every round moves at least one host config aside (or stops, or repeats the test when an error went
# away by itself), so more rounds than host configs are not needed; one more for the final test
NGINX_VALIDATE_MAX="$(find /data/nginx/proxy_host /data/nginx/redirection_host /data/nginx/dead_host /data/nginx/stream -maxdepth 1 -name '*.conf' 2>/dev/null | wc -l)"
NGINX_VALIDATE_MAX=$((NGINX_VALIDATE_MAX + 1))
NGINX_VALIDATE_COUNT=0
NGINX_VALIDATE_HOSTS='/data/nginx/(proxy_host|redirection_host|dead_host|stream)/[0-9]+\.conf'

# Seconds left for finding host configs that nginx does not name. A config test can take long, eg. when
# name servers time out.
NGINX_VALIDATE_LEFT=300

# Set to 1 when an error did not come back, see nginx_validate_find. Tests are repeated once for the same error.
NGINX_VALIDATE_GONE=0
NGINX_VALIDATE_REPEATED=''

# Number of host configs at the start of the list that nginx accepts, see nginx_validate_find
NGINX_VALIDATE_GOOD=0

# Runs nginx -t as PUID:PGID with the arguments given, prints the output
nginx_validate_test() {
	s6-setuidgid "$PUID:$PGID" nginx -t -g 'error_log /dev/null;' "$@" 2>&1 || true
}

# Drops the docker startup alert about /var/log/nginx/error.log (always a false positive). Real
# errors that mention that path (a host's own error_log) are kept, they name the broken host.
nginx_validate_clean() {
	grep -vE '\[alert\].*could not open error log file: open\(\) "/var/log/nginx/error\.log"' || true
}

# Prints the first error (emerg/alert/crit) of nginx -t output given as $1, without time and pid
nginx_validate_error() {
	echo "$1" | nginx_validate_clean | grep -E '\[(emerg|alert|crit)\]' | head -n 1 \
		| sed -E 's/^[^[]*\[(emerg|alert|crit)\] ([0-9]+#[0-9]+: )?//' || true
}

nginx_validate_passes() {
	echo "$1" | grep -q 'test is successful'
}

# Runs nginx -t with only the host configs given as arguments, prints the output. They are listed in a copy of
# nginx.conf (next to it, relative includes depend on that), the files themselves stay where they are.
nginx_validate_test_only() {
	printf '%s\n' "$@" | awk '
		NR == FNR {
			dir = file = $0
			sub("[^/]*$", "", dir)
			# any file name can be in there: an include is a glob, and quoted here
			gsub(/[*?[]/, "[&]", file)
			gsub(/["\\]/, "?", file)
			hosts[dir] = hosts[dir] "include \"" file "\";\n"
			next
		}
		$1 == "include" && $2 ~ "^[\"\047]?/data/nginx/(proxy_host|redirection_host|dead_host|stream)/[^/]*$" {
			dir = $2
			sub("^[\"\047]", "", dir)
			sub("[^/]*$", "", dir)
			print hosts[dir]
			delete hosts[dir]
			next
		}
		{ print }' - /etc/nginx/nginx.conf >/etc/nginx/nginx-validate.conf || true
	nginx_validate_test -c /etc/nginx/nginx-validate.conf
	rm -f /etc/nginx/nginx-validate.conf
}

# Many errors don't name the host config: an unknown variable, a missing certificate or log directory, a broken
# snippet the host includes. This finds the host config that brings up NGINX_VALIDATE_ERROR by testing the first
# 1, 2, 4, ... of them and then halving, and sets NGINX_VALIDATE_FILE to it. It stays empty when the error is there
# without any host, or can't be pinned on one. NGINX_VALIDATE_GONE is set when the error is gone with all of them.
nginx_validate_find() {
	local all=() file output passes=1 low="$NGINX_VALIDATE_GOOD" high next step=1
	for file in /data/nginx/proxy_host/*.conf /data/nginx/redirection_host/*.conf /data/nginx/dead_host/*.conf /data/nginx/stream/*.conf; do
		[ ! -e "$file" ] || all+=("$file")
	done
	high="${#all[@]}"

	if [ "$low" -eq 0 ]; then
		output="$(nginx_validate_test_only)"
		[ "$(nginx_validate_error "$output")" != "$NGINX_VALIDATE_ERROR" ] || return 0
		nginx_validate_passes "$output" || passes=0
	fi

	# The error is not there with the first $low host configs, but it is with the first $high
	while [ "$low" -lt "$high" ]; do
		if [ "$SECONDS" -ge "$NGINX_VALIDATE_DEADLINE" ]; then
			log_error 'Finding the host config that breaks nginx took too long, giving up'
			return 0
		fi
		next=$(((low + high + 1) / 2))
		[ $((low + step)) -ge "$next" ] || next=$((low + step))
		step=$((step * 2))
		output="$(nginx_validate_test_only "${all[@]:0:next}")"
		if [ "$(nginx_validate_error "$output")" != "$NGINX_VALIDATE_ERROR" ]; then
			low=$next
			passes=1
			nginx_validate_passes "$output" || passes=0
		elif [ "$next" -gt $((low + 1)) ]; then
			high=$next
		elif [ "$passes" -eq 1 ]; then
			# nginx accepts everything before this host config, so the next search can start here
			NGINX_VALIDATE_GOOD=$low
			NGINX_VALIDATE_FILE="${all[$low]}"
			return 0
		else
			# Another error hid this one until now, so make sure that this host config is the cause
			output="$(nginx_validate_test_only "${all[$low]}")"
			if [ "$(nginx_validate_error "$output")" = "$NGINX_VALIDATE_ERROR" ]; then
				NGINX_VALIDATE_FILE="${all[$low]}"
			fi
			return 0
		fi
	done
	NGINX_VALIDATE_GONE=1
}

# nginx waits for DNS and then names only the first host config with an upstream it can't resolve. This adds all others
# that fail for the same reason to NGINX_VALIDATE_FILES: they pass requests to this name, or include the file that does.
# Nothing may bring a moved file back (NPM_RECONCILE_ON_START=false), so values with a variable (resolved per request)
# and anything after a # or a quote don't count. A host config missed here has its own round.
nginx_validate_add_unresolved() {
	local error='^host not found in upstream "([[:alnum:]._-]+)(:[0-9]+)?" in ([[:alnum:]./_-]+):[0-9]+$'
	[[ "$NGINX_VALIDATE_ERROR" =~ $error ]] || return 0
	local name="${BASH_REMATCH[1]//./\\.}" include="${BASH_REMATCH[3]//./\\[?\\.\\]?}" file
	local start="^([^#\"']*[;{}])?[[:space:]]*"
	# http and stream have their own upstreams
	local hosts=(/data/nginx/proxy_host/*.conf /data/nginx/redirection_host/*.conf /data/nginx/dead_host/*.conf)
	[[ "$NGINX_VALIDATE_FILE" != /data/nginx/stream/* ]] || hosts=(/data/nginx/stream/*.conf)

	while IFS= read -r file; do
		[ "$file" = "$NGINX_VALIDATE_FILE" ] || NGINX_VALIDATE_FILES+=("$file")
	done < <(grep -slE \
		-e "${start}(server|[a-z]+_pass)[[:space:]]+[\"']?([a-z]+://)?${name}(:[0-9]+)?([/[:space:]][^;\$]*)?[\"']?;" \
		-e "${start}include[[:space:]]+[\"']?${include}[\"']?[[:space:]]*;" "${hosts[@]}")

	# The search counts host configs from the start of the list, which can be shorter now
	NGINX_VALIDATE_GOOD=0
}

while [ "$NGINX_VALIDATE_COUNT" -lt "$NGINX_VALIDATE_MAX" ]; do
	NGINX_VALIDATE_OUTPUT="$(nginx_validate_test)"

	if nginx_validate_passes "$NGINX_VALIDATE_OUTPUT"; then
		break
	fi

	# Only the error itself names the broken file: warnings before it (eg. a deprecated
	# "listen ... http2" in a healthy host) name files too
	NGINX_VALIDATE_ERROR="$(nginx_validate_error "$NGINX_VALIDATE_OUTPUT")"
	NGINX_VALIDATE_FILE="$(echo "$NGINX_VALIDATE_ERROR" | grep -oE " in ${NGINX_VALIDATE_HOSTS}:[0-9]+\$" | sed -E 's/^ in //; s/:[0-9]+$//' || true)"
	if [ -n "$NGINX_VALIDATE_FILE" ]; then
		NGINX_VALIDATE_GOOD=0
	elif [ -n "$NGINX_VALIDATE_ERROR" ]; then
		NGINX_VALIDATE_DEADLINE=$((SECONDS + NGINX_VALIDATE_LEFT))
		nginx_validate_find
		NGINX_VALIDATE_LEFT=$((NGINX_VALIDATE_DEADLINE - SECONDS))
	fi

	# Eg. a name server that was not up yet. Another host config can still be broken.
	if [ "$NGINX_VALIDATE_GONE" -eq 1 ] && [ "$NGINX_VALIDATE_ERROR" != "$NGINX_VALIDATE_REPEATED" ]; then
		log_info "Testing again, this nginx error did not come back: ${NGINX_VALIDATE_ERROR}"
		NGINX_VALIDATE_REPEATED="$NGINX_VALIDATE_ERROR"
		NGINX_VALIDATE_GONE=0
		NGINX_VALIDATE_GOOD=0
		NGINX_VALIDATE_COUNT=$((NGINX_VALIDATE_COUNT + 1))
		continue
	fi

	if [ -z "$NGINX_VALIDATE_FILE" ]; then
		log_error 'nginx config test failed and no host config could be blamed:'
		echo "$NGINX_VALIDATE_OUTPUT" | nginx_validate_clean >&2
		break
	fi

	NGINX_VALIDATE_FILES=("$NGINX_VALIDATE_FILE")
	nginx_validate_add_unresolved
	for NGINX_VALIDATE_FILE in "${NGINX_VALIDATE_FILES[@]}"; do
		log_error "Disabling ${NGINX_VALIDATE_FILE}, nginx rejected it (save the host again, or leave NPM_RECONCILE_ON_START on, to bring it back):"
		echo "$NGINX_VALIDATE_ERROR" >&2
		if ! mv -f "$NGINX_VALIDATE_FILE" "${NGINX_VALIDATE_FILE}.err"; then
			log_error "Could not move ${NGINX_VALIDATE_FILE}"
			break 2
		fi
	done

	NGINX_VALIDATE_COUNT=$((NGINX_VALIDATE_COUNT + 1))
done

unset -f nginx_validate_test nginx_validate_clean nginx_validate_error nginx_validate_passes nginx_validate_test_only nginx_validate_find nginx_validate_add_unresolved
unset NGINX_VALIDATE_MAX NGINX_VALIDATE_COUNT NGINX_VALIDATE_HOSTS NGINX_VALIDATE_LEFT NGINX_VALIDATE_DEADLINE NGINX_VALIDATE_GONE NGINX_VALIDATE_REPEATED NGINX_VALIDATE_GOOD NGINX_VALIDATE_OUTPUT NGINX_VALIDATE_ERROR NGINX_VALIDATE_FILE NGINX_VALIDATE_FILES NGINX_VALIDATE_PATH NGINX_VALIDATE_ASIDE NGINX_VALIDATE_CONF
