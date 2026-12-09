#!/bin/sh
# Runs a GoAccess for each proxy host with the traffic stats switched on.
#
# This script is run by the GoAccess container, not by Nginx Proxy Manager.
# With STATS_ENABLED on, Nginx Proxy Manager copies it to
# /data/stats/goaccess.sh on every start, so it stays in step with the image.
# See "Traffic stats" in the advanced configuration docs.

cd /data/stats || exit 1
trap 'trap "" TERM; kill 0; wait; exit' INT TERM

# The name a report goes by: the first one nginx serves the host under, in place of the path of
# its log. GoAccess writes its title into the page as it is, so only the characters of a domain
# name get through, and what is left has to start like one or the host goes by its id.
name_of() {
	name=$(sed -n 's/^ *server_name  *\([^ ;]*\).*/\1/p' "/data/nginx/proxy_host/$1.conf" 2>/dev/null |
		head -n 1 | tr -cd 'A-Za-z0-9.*_-')
	case "$name" in
	[A-Za-z0-9*]*) echo "$name" ;;
	*) echo "proxy-host-$1" ;;
	esac
}

running=""
while :; do
	enabled=$(grep -l '^# stats$' /data/nginx/proxy_host/*.conf 2>/dev/null | sed 's|.*/||; s|\.conf$||')
	still=""
	stopped=""
	for job in $running; do
		id=${job%:*}
		# The link to the log is named after the host: once it is gone, the host has been renamed
		if echo "$enabled" | grep -qx "$id" && kill -0 "${job#*:}" 2>/dev/null && [ -L "$id/log/$(name_of "$id")" ]; then
			still="$still $job"
		else
			kill "${job#*:}" 2>/dev/null
			stopped="$stopped $id"
		fi
	done
	running=$still
	for id in $enabled; do
		case "$running " in *" $id:"*) continue ;; esac
		# Not in the pass that stopped it: GoAccess is still saving the statistics the next one restores
		case "$stopped " in *" $id "*) continue ;; esac
		# GoAccess writes the report and opens its socket only once it has read the whole log.
		# Until index.html is back, nginx shows a page that says the stats are being prepared.
		rm -rf "$id/index.html" "$id.sock" "$id/log"
		mkdir -p "$id/log"
		# GoAccess shows the path it was given as the source of the report. It reads the log
		# through a link named after the host, from the folder of that link, to show that name.
		name=$(name_of "$id")
		ln -s "/data/logs/proxy-host-${id}_access.log" "$id/log/$name"
		# stderr is kept: when GoAccess can't read a log or write its report, the container logs say why
		(
			cd "$id/log" && exec goaccess "$name" --real-time-html -o ../report.html --html-report-title="$name" \
				--log-format='[%d:%t %^] %^ %^ %s - %m %^ %v "%U" [Client %h] [Length %b] [Gzip %^] [Sent-to %^] "%u" "%R"' \
				--date-format=%d/%b/%Y --time-format=%T --unix-socket="/data/stats/$id.sock" \
				--persist --restore --db-path=.. --no-progress >/dev/null
		) &
		pid=$!
		running="$running $id:$pid"
		# nginx may run as another user (PUID), it needs write access to the socket to connect.
		# Only publish the report once it can, or the report fails to open its WebSocket.
		(
			while kill -0 "$pid" 2>/dev/null && [ ! -S "$id.sock" ]; do sleep 1; done
			chmod 666 "$id.sock" 2>/dev/null && ln -sf report.html "$id/index.html"
		) &
	done
	sleep 10 &
	wait $!
done
