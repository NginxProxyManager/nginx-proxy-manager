#!/bin/sh
# Runs a GoAccess for each report that is switched on: one per proxy host with the traffic stats
# switched on, and the reports over several logs that are switched on in the Stats page.
#
# This script is run by the GoAccess container, not by Nginx Proxy Manager.
# With STATS_ENABLED on, Nginx Proxy Manager copies it to
# /data/stats/goaccess.sh on every start, so it stays in step with the image.
# See "Traffic stats" in the advanced configuration docs.

cd /data/stats || exit 1
trap 'trap "" TERM; kill 0; wait; exit' INT TERM

# This script as it was when it started, to notice when Nginx Proxy Manager copies a new one
self=$(cksum <"$0")

# The log formats of conf.d/include/log-proxy.conf. The default site logs in nginx's own.
PROXY='[%d:%t %^] %^ %^ %s - %m %^ %v "%U" [Client %h] [Length %b] [Gzip %^] [Sent-to %^] "%u" "%R"'
STANDARD='[%d:%t %^] %s - %m %^ %v "%U" [Client %h] [Length %b] [Gzip %^] "%u" "%R"'

# The name the report of a proxy host goes by: the first one nginx serves the host under, in
# place of the path of its log. GoAccess writes its title into the page as it is, so only the
# characters of a domain name get through, and what is left has to start like one or the host
# goes by its id.
name_of() {
	name=$(sed -n 's/^ *server_name  *\([^ ;]*\).*/\1/p' "/data/nginx/proxy_host/$1.conf" 2>/dev/null |
		head -n 1 | tr -cd 'A-Za-z0-9.*_-')
	case "$name" in
	[A-Za-z0-9*]*) echo "$name" ;;
	*) echo "proxy-host-$1" ;;
	esac
}

# What a report is made of: its title, the format of its logs, and the logs themselves. Nothing
# but the reports listed here and the ids of proxy hosts is ever run, whatever was asked for.
plan() {
	case "$1" in
	proxy) title='All proxy hosts' format=$PROXY logs=$(ls /data/logs/proxy-host-*_access.log 2>/dev/null) ;;
	redirection) title='Redirection hosts' format=$STANDARD logs=$(ls /data/logs/redirection-host-*_access.log 2>/dev/null) ;;
	dead) title='404 hosts' format=$STANDARD logs=$(ls /data/logs/dead-host-*_access.log 2>/dev/null) ;;
	default) title='Default site' format=COMBINED logs=$(ls /data/logs/default-host_access.log 2>/dev/null) ;;
	fallback) title='Unmatched requests' format=$STANDARD logs=$(ls /data/logs/fallback_http_access.log 2>/dev/null) ;;
	*[!0-9]* | '') return 1 ;;
	*) title=$(name_of "$1") format=$PROXY logs=$(ls "/data/logs/proxy-host-${1}_access.log" 2>/dev/null) ;;
	esac
	# Started again when any of this changes: a host renamed, or the log of a new host
	job="$title $logs"
}

# What GoAccess is given to read: a link to each log, named after what the report shows as its
# source. A host goes by its name, the logs of the other reports by theirs without the ending.
link() {
	rm -rf "$1/log"
	mkdir -p "$1/log"
	for log in $logs; do
		source=${log##*/}
		case "$1" in
		*[!0-9]*) source=${source%_access.log} ;;
		*) source=$title ;;
		esac
		ln -s "$log" "$1/log/$source"
	done
}

# The logs that logrotate has put away, oldest first
rotated_of() {
	for log in $logs; do
		ls -r "$log".* 2>/dev/null
	done
}

# Whether a report is in a list of reports, or of reports with the GoAccess that runs it
listed() {
	case " $2 " in *" $1 "* | *" $1:"*) return 0 ;; esac
	return 1
}

running=""
stopping=""
rebuilding=""
while :; do
	# The reports that are switched on: in the Stats page, and on each proxy host. The mark of a
	# host comes after the comment its config starts with, which holds its domain names: a host
	# named "stats" puts the same line there.
	wanted=$(grep -hx '[a-z]*' reports.conf 2>/dev/null)
	rotated=$(echo "$wanted" | grep -x rotated)
	wanted="$(echo "$wanted" | grep -vx rotated)
$(awk 'FNR > 3 && $0 == "# stats" { print FILENAME }' /data/nginx/proxy_host/*.conf 2>/dev/null |
		sed 's|.*/||; s|\.conf$||')"
	# The reports asked to be built again from their logs, see POST /api/stats/<report>/rebuild.
	# Nginx Proxy Manager leaves a file named after each, it can't delete the statistics itself.
	# Until the report is built again, nginx shows the page that says the stats are being prepared.
	for request in rebuild/*; do
		[ -e "$request" ] || [ -L "$request" ] || continue
		rm -rf "$request"
		key=${request#rebuild/}
		# A report switched off since keeps what it has, as switching it off does
		echo "$wanted" | grep -qx "$key" && plan "$key" || continue
		listed "$key" "$rebuilding" || rebuilding="$rebuilding $key"
		rm -f "$key/index.html" "$key.sock"
	done
	# The GoAccess that were stopped and are still saving the statistics the next one restores
	saving=""
	for run in $stopping; do
		kill -0 "${run#*:}" 2>/dev/null && saving="$saving $run"
	done
	stopping=$saving
	still=""
	for run in $running; do
		key=${run%:*}
		if echo "$wanted" | grep -qx "$key" && kill -0 "${run#*:}" 2>/dev/null && ! listed "$key" "$rebuilding" &&
			plan "$key" && [ "$job" = "$(cat "$key/job" 2>/dev/null)" ]; then
			still="$still $run"
		else
			kill "${run#*:}" 2>/dev/null
			stopping="$stopping $run"
		fi
	done
	running=$still
	# The statistics of a report built again go once its GoAccess is done saving them, or it
	# would write them back. With none left, it starts over from the logs, the rotated ones too
	# when they are switched on.
	still=""
	for key in $rebuilding; do
		if listed "$key" "$stopping"; then
			still="$still $key"
		else
			rm -rf "$key"/*.db "$key/history"
		fi
	done
	rebuilding=$still
	for key in $wanted; do
		case "$running " in *" $key:"*) continue ;; esac
		# Not before the one that was stopped is done saving its statistics
		case "$stopping " in *" $key:"*) continue ;; esac
		# Nothing to report on yet, as with the 404 hosts when there is none
		plan "$key" && [ -n "$logs" ] || continue
		# GoAccess writes the report and opens its socket only once it has read the whole log.
		# Until index.html is back, nginx shows a page that says the stats are being prepared.
		rm -f "$key/index.html" "$key.sock"
		link "$key"
		echo "$job" >"$key/job"
		# stderr is kept: when GoAccess can't read a log or write its report, the container logs say why
		(
			cd "$key/log" || exit 1
			set -- --log-format="$format" --no-progress --persist
			[ "$format" = COMBINED ] || set -- "$@" --date-format=%d/%b/%Y --time-format=%T
			# The logs that were put away can only go into statistics that are still empty:
			# GoAccess can't tell what it has already counted in them. They are read apart, so
			# that a report stopped halfway doesn't keep half of them.
			if [ -n "$rotated" ] && [ -n "$(rotated_of)" ] && ! ls ../*.db >/dev/null 2>&1; then
				rm -rf ../history
				mkdir ../history
				for old in $(rotated_of); do
					case "$old" in
					*.gz) zcat "$old" ;;
					*) cat "$old" ;;
					esac
				done | goaccess - "$@" --db-path=../history -o ../history/report.json >/dev/null &
				history=$!
				trap 'kill $history 2>/dev/null; wait $history; exit' TERM
				wait $history
				trap - TERM
				mv ../history/*.db .. 2>/dev/null
				rm -rf ../history
			fi
			# GoAccess shows the path it was given as the source of the report, hence the links
			exec goaccess * "$@" --db-path=.. --restore --real-time-html -o ../report.html \
				--html-report-title="$title" --unix-socket="/data/stats/$key.sock" >/dev/null
		) &
		pid=$!
		running="$running $key:$pid"
		# nginx may run as another user (PUID), it needs write access to the socket to connect.
		# Only publish the report once it can, or the report fails to open its WebSocket.
		(
			while kill -0 "$pid" 2>/dev/null && [ ! -S "$key.sock" ]; do sleep 1; done
			chmod 666 "$key.sock" 2>/dev/null && ln -sf report.html "$key/index.html"
		) &
	done
	sleep 10 &
	wait $!

	# Nginx Proxy Manager copies its script on every start, and an update of its image only
	# recreates its own container, not this one. So the script that came with the image takes
	# over here, once the copy is complete: its GoAccess are stopped, which saves their
	# statistics, and it starts them again from there.
	if [ -s "$0" ] && [ "$(cksum <"$0")" != "$self" ]; then
		copy=$(cksum <"$0")
		sleep 2
		if [ "$(cksum <"$0")" = "$copy" ]; then
			for run in $running; do
				kill "${run#*:}" 2>/dev/null
			done
			wait
			# The reports still to be built again are asked for again, for the new script
			mkdir -p rebuild
			for key in $rebuilding; do
				: >"rebuild/$key"
			done
			exec /bin/sh "$0"
		fi
	fi
done
