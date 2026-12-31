#!/bin/bash

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$DIR/.common.sh"

echo -e "${BLUE}❯ ${CYAN}Building docker multiarch: ${YELLOW}${*}${RESET}"

cd "${DIR}/.." || exit 1

# determine commit if not already set
if [ "$BUILD_COMMIT" == "" ]; then
	BUILD_COMMIT=$(git log -n 1 --format=%h)
fi

# Buildx Builder
docker buildx create --driver docker-container --name "${BUILDX_NAME:-npm}" || echo
docker buildx use "${BUILDX_NAME:-npm}"

docker buildx build \
	--build-arg BUILD_VERSION="${BUILD_VERSION:-3.x.x-dev}" \
	--build-arg BUILD_COMMIT="${BUILD_COMMIT:-notset}" \
	--build-arg BUILD_DATE="$(date '+%Y-%m-%d %T %Z')" \
	--build-arg GOPROXY="${GOPROXY:-}" \
	--build-arg GOPRIVATE="${GOPRIVATE:-}" \
	--cache-from "type=registry,ref=${DOCKER_CACHE_REGISTRY:-docker.io}/nginxproxymanager/nginx-proxy-manager-cache:buildcache" \
	--cache-to "type=registry,ref=${DOCKER_CACHE_REGISTRY:-docker.io}/nginxproxymanager/nginx-proxy-manager-cache:buildcache,mode=max" \
	--platform "${BUILDX_PLATFORM:-linux/amd64}" \
	--progress plain \
	--pull \
	-f docker/Dockerfile \
	$@ \
	.

rc=$?
docker buildx rm "${BUILDX_NAME:-npm}"
echo -e "${BLUE}❯ ${GREEN}Multiarch build Complete${RESET}"
exit $rc
