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
	echo -e "${BLUE}❯ ${CYAN}Building Cypress ...${RESET}"

	docker build \
		--progress plain \
		--pull \
		-f cypress/Dockerfile \
		-t "${CYPRESS_DOCKER_IMAGE:-npm2-cypress-dev}" \
		.

	echo -e "${BLUE}❯ ${GREEN}Building Cypress Complete${RESET}"
else
	echo -e "${RED}❯ docker command is not available${RESET}"
fi
