#!/bin/bash
set -eufo pipefail

BLUE='\E[1;34m'
CYAN='\E[1;36m'
RED='\E[1;31m'
YELLOW='\E[1;33m'
RESET='\033[0m'

PROJECT_DIR="$(cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$PROJECT_DIR"

trap cleanup EXIT
cleanup() {
	if [ "$?" -ne 0 ]; then
		echo -e "${RED}AUDIT FAILED${RESET}"
	fi
}

if ! command -v govulncheck &>/dev/null; then
	echo -e "${YELLOW}Installing govulncheck ...${RESET}"
	go install golang.org/x/vuln/cmd/govulncheck@latest
fi

echo -e "${BLUE}❯ ${CYAN}govulncheck ...${RESET}"
govulncheck ./...
