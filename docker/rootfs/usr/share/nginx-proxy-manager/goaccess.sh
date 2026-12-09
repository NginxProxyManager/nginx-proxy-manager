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
		goaccess "/data/logs/proxy-host-${id}_access.log" --real-time-html -o "$id/index.html" \
			--log-format='[%d:%t %^] %^ %^ %s - %m %^ %v "%U" [Client %h] [Length %b] [Gzip %^] [Sent-to %^] "%u" "%R"' \
			--date-format=%d/%b/%Y --time-format=%T --unix-socket="/data/goaccess/$id.sock" \
			--persist --restore --db-path="$id" >/dev/null 2>&1 &
		running="$running $id:$!"
	done
	# nginx may run as another user (PUID), it needs write access to connect
	chmod 666 ./*.sock 2>/dev/null
	sleep 30 &
	wait $!
done
