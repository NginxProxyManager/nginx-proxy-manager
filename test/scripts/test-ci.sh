#!/bin/bash
set -e

STACK="${1:-sqlite}"

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Some defaults for running this script outside of CI
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-npm_local_fulltest}"
export IMAGE="${IMAGE:-nginx-proxy-manager}"
export BRANCH_LOWER="${BRANCH_LOWER:-unknown}"
export BUILD_NUMBER="${BUILD_NUMBER:-0000}"

if [ "${COMPOSE_FILE:-}" = "" ]; then
	export COMPOSE_FILE="docker/docker-compose.ci.yml:docker/docker-compose.ci.${STACK}.yml"
fi

# Colors
BLUE='\E[1;34m'
RED='\E[1;31m'
CYAN='\E[1;36m'
GREEN='\E[1;32m'
RESET='\E[0m'
YELLOW='\E[1;33m'

echo -e "${BLUE}❯ ${CYAN}Starting fullstack cypress testing ...${RESET}"
echo -e "${BLUE}❯ $(docker compose config)${RESET}"

# $1: container_name
get_container_ip () {
	local container_name=$1
	local container
	local ip
	container=$(docker compose ps --all -q "${container_name}" | tail -n1)
	ip=$(docker inspect --format='{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$container")
	echo "$ip"
}

# $1: container id, $2: timeout in seconds (default 90)
wait_healthy () {
	local service=$1
	local limit=${2:-90}
	local loopcount=0
	local healthy=

	echo -e "${BLUE}❯ ${CYAN}Waiting for healthy: ${YELLOW}${service}${RESET}"

	until [ "${healthy}" = "healthy" ]; do
		echo -n "."
		sleep 1
		healthy="$(docker inspect -f '{{.State.Health.Status}}' "$service" || true)"
		loopcount=$((loopcount + 1))

		if [ "$loopcount" -ge "$limit" ]; then
			echo -e "${BLUE}❯ ${RED}Timed out waiting for healthy${RESET}"
			docker logs --tail 50 "$service"
			exit 1
		fi
	done

	echo ""
	echo -e "${BLUE}❯ ${GREEN}Healthy!${RESET}"
}

up_deps () {
	# Bring up a stack, in steps so we can inject IPs everywhere
	docker compose up -d pdns pdns-db
	PDNS_IP=$(get_container_ip "pdns")
	echo -e "${BLUE}❯ ${YELLOW}PDNS IP is ${PDNS_IP}${RESET}"

	# adjust the dnsrouter config
	LOCAL_DNSROUTER_CONFIG="$DIR/../../docker/dev/dnsrouter-config.json"
	rm -rf "$LOCAL_DNSROUTER_CONFIG.tmp"
	# IMPORTANT: changes to dnsrouter-config.json will affect this line:
	jq --arg a "$PDNS_IP" '.servers[0].upstreams[1].upstream = $a' "$LOCAL_DNSROUTER_CONFIG" > "$LOCAL_DNSROUTER_CONFIG.tmp"

	docker compose up -d dnsrouter
	DNSROUTER_IP=$(get_container_ip "dnsrouter")
	echo -e "${BLUE}❯ ${YELLOW}DNS Router IP is ${DNSROUTER_IP}${RESET}"

	if [ "${DNSROUTER_IP:-}" = "" ]; then
		echo -e "${RED}❯ ERROR: DNS Router IP is not set${RESET}"
		exit 1
	fi

	# mount the resolver
	LOCAL_RESOLVE="$DIR/../../docker/dev/resolv.conf"
	rm -rf "${LOCAL_RESOLVE}"
	printf "nameserver %s\noptions ndots:0" "${DNSROUTER_IP}" > "${LOCAL_RESOLVE}"

	# bring up all remaining containers, except cypress!
	docker compose build examplesite
	docker compose up -d --remove-orphans --no-build stepca squid examplesite
	docker compose pull db-mysql || true # ok to fail
	docker compose pull db-postgres || true # ok to fail
	docker compose pull authentik authentik-redis authentik-ldap || true # ok to fail
}

run () {
	docker compose up -d --remove-orphans --pull=never fullstack
	# wait for main container to be healthy
	wait_healthy "$(docker compose ps --all -q fullstack)" 120
	rm -rf "$DIR/../../test/results"
	docker compose build cypress
	docker compose up cypress
}

results() {
	docker cp -L "$(docker compose ps --all -q cypress):/test/results" "$DIR/../../test/"
	docker cp -L "$(docker compose ps --all -q fullstack):/data/logs" "$DIR/../../test/results/"
}

up_deps
run
results

if [ "$2" = "cleanup" ]; then
	echo -e "${BLUE}❯ ${CYAN}Cleaning up containers ...${RESET}"
	docker compose down --remove-orphans --volumes -t 30
fi

echo -e "${BLUE}❯ ${GREEN}Fullstack cypress testing complete${RESET}"
