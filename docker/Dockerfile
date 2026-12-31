# This is a Dockerfile intended to be built using `docker buildx`
# for multi-arch support. Building with `docker build` may have unexpected results.
# This file assumes that the frontend has been built using ./scripts/frontend-build

ARG BASE_IMAGE=nginxproxymanager/nginx-full:latest

### Golang builder ###
# Run the golang build on the host arch which is amd64 specifically
FROM --platform=$BUILDPLATFORM golang:1 AS gobuild
ARG GOPROXY
ARG TARGETOS
ARG TARGETARCH
WORKDIR /src
COPY backend/ ./
ENV GOPROXY="${GOPROXY:-}" CGO_ENABLED=0 GOOS="${TARGETOS}" GOARCH="${TARGETARCH}"

ARG BUILD_VERSION
ARG BUILD_COMMIT
ENV BUILD_VERSION="${BUILD_VERSION}" \
	BUILD_COMMIT="${BUILD_COMMIT}"
RUN go build -trimpath -ldflags "-s -w -X main.commit=${BUILD_COMMIT:-notset} -X main.version=${BUILD_VERSION}" -o /out/npm ./cmd/server
RUN go build -trimpath -ldflags "-s -w -X main.commit=${BUILD_COMMIT:-notset} -X main.version=${BUILD_VERSION}" -o /out/regenerate-config ./cmd/regenerate-config

### Test CA ###
FROM nginxproxymanager/testca AS testca

### Final image ###
FROM $BASE_IMAGE

ARG TARGETPLATFORM

# See: https://github.com/just-containers/s6-overlay/blob/master/README.md
ENV SUPPRESS_NO_CONFIG_WARNING=1 \
	S6_BEHAVIOUR_IF_STAGE2_FAILS=1 \
	S6_CMD_WAIT_FOR_SERVICES_MAXTIME=0 \
	S6_FIX_ATTRS_HIDDEN=1 \
	S6_KILL_FINISH_MAXTIME=10000 \
	S6_VERBOSITY=1

RUN echo "fs.file-max = 65535" > /etc/sysctl.conf \
	&& apt-get update \
	&& apt-get install -y --no-install-recommends jq logrotate \
	&& apt-get clean \
	&& rm -rf /var/lib/apt/lists/*

# s6 overlay
COPY docker/scripts/install-s6.sh /tmp/install-s6.sh
RUN /tmp/install-s6.sh "${TARGETPLATFORM}" \
	&& rm -f /tmp/install-s6.sh

EXPOSE 80 81 443

COPY --from=gobuild /out/npm /app/npm
COPY --from=gobuild /out/regenerate-config /app/regenerate-config
COPY frontend/dist /app/frontend
COPY docker/rootfs /

# Copy test CA cert for use in container and add to trusted certs from a self-signed CA
COPY --from=testca /home/step/certs/root_ca.crt /etc/ssl/certs/NginxProxyManager.crt
WORKDIR /etc/ssl/certs
RUN ln -s NginxProxyManager.crt 1d0e3f10.0 && update-ca-certificates

WORKDIR /app

# Remove frontend service not required for prod, dev nginx config as well
RUN rm -rf /etc/s6-overlay/s6-rc.d/user/contents.d/frontend /etc/nginx/conf.d/dev.conf \
	&& chmod 644 /etc/logrotate.d/nginx-proxy-manager \
	&& chmod 755 /app/npm

# Build info changes on every build, so keep it after all RUN instructions. Both ARG and ENV
# are part of the cache key for any RUN that follows them.
ARG BUILD_VERSION
ARG BUILD_COMMIT
ARG BUILD_DATE
ENV BUILD_VERSION="${BUILD_VERSION}" \
	BUILD_COMMIT="${BUILD_COMMIT}" \
	BUILD_DATE="${BUILD_DATE}"

VOLUME [ "/data" ]
ENTRYPOINT [ "/init" ]

LABEL org.label-schema.schema-version="1.0" \
	org.label-schema.license="MIT" \
	org.label-schema.name="nginx-proxy-manager" \
	org.label-schema.description="Docker container for managing Nginx proxy hosts with a simple, powerful interface " \
	org.label-schema.url="https://github.com/jc21/nginx-proxy-manager" \
	org.label-schema.vcs-url="https://github.com/jc21/nginx-proxy-manager.git" \
	org.label-schema.cmd="docker run --rm -ti jc21/nginx-proxy-manager:latest"
