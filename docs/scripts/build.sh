#!/bin/bash -e

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Colors
BLUE='\E[1;34m'
CYAN='\E[1;36m'
GREEN='\E[1;32m'
RED='\E[1;31m'
RESET='\E[0m'

# Ensure docker exists
if hash docker 2>/dev/null; then
	cd "${DIR}/.."
	echo "--> $(pwd) <--"
	echo -e "${BLUE}❯ ${CYAN}Building Docs ...${RESET}"
	docker run --rm \
		-v "$(pwd):/workdir" \
		-w /workdir jc21/node:latest \
		yarn install

	docker run --rm \
		-e CI=true \
		-v "$(pwd):/workdir" \
		-w /workdir jc21/node:latest \
		sh -c "yarn install && yarn build && chown -R $(id -u):$(id -g) /workdir"

	echo -e "${BLUE}❯ ${GREEN}Building Docs Complete${RESET}"
else
	echo -e "${RED}❯ docker command is not available${RESET}"
fi
