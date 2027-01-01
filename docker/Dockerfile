# This is a Dockerfile intended to be built using `docker buildx`
# for multi-arch support. Building with `docker build` may have unexpected results.

# This file assumes that the frontend has been built using ./scripts/ci/frontend-build

ARG BASE_IMAGE=nginxproxymanager/nginx-full:certbot
ARG BUN_IMAGE=oven/bun:1.5-slim
FROM nginxproxymanager/testca AS testca
FROM $BUN_IMAGE AS bun-builder

WORKDIR /app
COPY backend/package.json backend/bun.lock /app/
RUN bun install --production --frozen-lockfile \
	&& case "$(uname -m)" in \
		x86_64) ARCH="x64" ;; \
		aarch64) ARCH="arm64" ;; \
		*) ARCH="" ;; \
	esac \
	&& rm -rf \
		/app/node_modules/better-sqlite3/deps \
		/app/node_modules/better-sqlite3/src \
		/app/node_modules/sqlite3/deps \
		/app/node_modules/sqlite3/src \
		/app/node_modules/bcrypt/src \
		/app/node_modules/bcrypt/test \
		/app/node_modules/bcrypt/examples \
	&& if [ -n "$ARCH" ]; then \
		if [ -d /app/node_modules/better-sqlite3/prebuilds ]; then \
			find /app/node_modules/better-sqlite3/prebuilds -maxdepth 1 -type f ! -name "linux-${ARCH}.node" -delete; \
		fi; \
		if [ -d /app/node_modules/bcrypt/prebuilds ]; then \
			find /app/node_modules/bcrypt/prebuilds -mindepth 1 -maxdepth 1 -type d ! -name "linux-${ARCH}" -exec rm -rf {} +; \
			find /app/node_modules/bcrypt/prebuilds -type f -name "*.musl.node" -delete; \
		fi; \
	fi

FROM $BASE_IMAGE

ARG TARGETPLATFORM
ARG BUILD_VERSION
ARG BUILD_COMMIT
ARG BUILD_DATE

# See: https://github.com/just-containers/s6-overlay/blob/master/README.md
ENV SUPPRESS_NO_CONFIG_WARNING=1 \
	S6_BEHAVIOUR_IF_STAGE2_FAILS=1 \
	S6_CMD_WAIT_FOR_SERVICES_MAXTIME=0 \
	S6_FIX_ATTRS_HIDDEN=1 \
	S6_KILL_FINISH_MAXTIME=10000 \
	S6_VERBOSITY=1 \
	NODE_ENV=production \
	NPM_BUILD_VERSION="${BUILD_VERSION}" \
	NPM_BUILD_COMMIT="${BUILD_COMMIT}" \
	NPM_BUILD_DATE="${BUILD_DATE}"

RUN echo "fs.file-max = 65535" > /etc/sysctl.conf \
	&& apt-get update \
	&& apt-get install -y --no-install-recommends jq logrotate \
	&& apt-get clean \
	&& rm -rf /var/lib/apt/lists/*

# s6 overlay
COPY docker/scripts/install-s6 /tmp/install-s6
RUN /tmp/install-s6 "${TARGETPLATFORM}" && rm -f /tmp/install-s6

EXPOSE 80 81 443

COPY --from=bun-builder /usr/local/bin/bun /usr/local/bin/bun
COPY backend       /app
COPY --from=bun-builder /app/node_modules /app/node_modules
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
	&& ln -sf /usr/local/bin/bun /usr/local/bin/bunx

VOLUME [ "/data" ]
ENTRYPOINT [ "/init" ]

LABEL org.label-schema.schema-version="1.0" \
	org.label-schema.license="MIT" \
	org.label-schema.name="nginx-proxy-manager" \
	org.label-schema.description="Docker container for managing Nginx proxy hosts with a simple, powerful interface " \
	org.label-schema.url="https://github.com/jc21/nginx-proxy-manager" \
	org.label-schema.vcs-url="https://github.com/jc21/nginx-proxy-manager.git" \
	org.label-schema.cmd="docker run --rm -ti jc21/nginx-proxy-manager:latest"
