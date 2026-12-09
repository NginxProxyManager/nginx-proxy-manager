#!/bin/sh
# Runs a GoAccess for each proxy host with the GoAccess report switched on.
#
# This script is run by the GoAccess container, not by Nginx Proxy Manager.
# With GOACCESS_ENABLED on, Nginx Proxy Manager copies it to
# /data/goaccess/goaccess.sh on every start, so it stays in step with the image.
# See "GoAccess reports" in the advanced configuration docs.

cd /data/goaccess || exit 1
trap 'trap "" TERM; kill 0; wait; exit' INT TERM
running=""
while :; do
	enabled=$(grep -l '^# goaccess$' /data/nginx/proxy_host/*.conf 2>/dev/null | sed 's|.*/||; s|\.conf$||')
	still=""
	for job in $running; do
		if echo "$enabled" | grep -qx "${job%:*}" && kill -0 "${job#*:}" 2>/dev/null; then
			still="$still $job"
		else
			kill "${job#*:}" 2>/dev/null
		fi
	done
	running=$still
	for id in $enabled; do
		case "$running " in *" $id:"*) continue ;; esac
		mkdir -p "$id"
		# GoAccess writes the report and opens its socket only once it has read the whole log.
		# Until index.html is back, nginx shows a page that says the stats are being prepared.
		rm -f "$id/index.html" "$id.sock"
		# stderr is kept: when GoAccess can't read a log or write its report, the container logs say why
		goaccess "/data/logs/proxy-host-${id}_access.log" --real-time-html -o "$id/report.html" \
			--log-format='[%d:%t %^] %^ %^ %s - %m %^ %v "%U" [Client %h] [Length %b] [Gzip %^] [Sent-to %^] "%u" "%R"' \
			--date-format=%d/%b/%Y --time-format=%T --unix-socket="/data/goaccess/$id.sock" \
			--persist --restore --db-path="$id" --no-progress >/dev/null &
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
