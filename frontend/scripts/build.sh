#!/bin/bash -e

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

BLUE='\E[1;34m'
CYAN='\E[1;36m'
GREEN='\E[1;32m'
RED='\E[1;31m'
RESET='\E[0m'

DOCKER_IMAGE=jc21/node:latest
BACKEND_ASSETS=backend/embed/assets

docker_cmd() {
	docker run --rm \
		-e CI=true \
		-e "VITE_APP_VERSION=${BUILD_VERSION:-0.0.0}" \
		-e "VITE_APP_COMMIT=${BUILD_COMMIT:-0000000}" \
		-v "$(pwd):/app" \
		-w "/app/frontend" \
		"$DOCKER_IMAGE" \
		${*}
}

trap "docker_cmd chown -R $(id -u):$(id -g) /app/frontend" EXIT

# Ensure docker exists
if hash docker 2>/dev/null; then
	docker pull "${DOCKER_IMAGE}"
	cd "${DIR}/../.."
	echo -e "${BLUE}❯ ${CYAN}Installing Frontend deps ...${RESET}"

	rm -rf frontend/node_modules
	docker_cmd yarn install

	# echo -e "${BLUE}❯ ${CYAN}Checking locales ...${RESET}"
	# docker_cmd node check-locales.cjs

	echo -e "${BLUE}❯ ${CYAN}Compiling locales ...${RESET}"
	docker_cmd yarn locale-compile
	docker_cmd chown -R "$(id -u):$(id -g)" /app/frontend/src/locale/lang

	echo -e "${BLUE}❯ ${CYAN}Linting ...${RESET}"
	docker_cmd yarn lint

	echo -e "${BLUE}❯ ${CYAN}Auditing ...${RESET}"
	docker_cmd yarn npm audit

	echo -e "${BLUE}❯ ${CYAN}Testing ...${RESET}"
	docker_cmd yarn test

	echo -e "${BLUE}❯ ${CYAN}Building Frontend ...${RESET}"
	docker_cmd yarn build
	docker_cmd chown -R "$(id -u):$(id -g)" /app/frontend
	echo -e "${BLUE}❯ ${GREEN}Building Frontend Complete${RESET}"

	rm -rf ${BACKEND_ASSETS}
	cp -pr frontend/dist "${BACKEND_ASSETS}"
	echo -e "${BLUE}❯ ${GREEN}Copied build to ${BACKEND_ASSETS}${RESET}"

	rm -rf frontend/node_modules
else
	echo -e "${RED}❯ docker command is not available${RESET}"
fi
