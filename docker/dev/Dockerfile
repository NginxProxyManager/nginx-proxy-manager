FROM golang:1 AS gotools
FROM nginxproxymanager/testca:latest AS testca
FROM ghcr.io/letsencrypt/pebble AS pebbleca
FROM nginxproxymanager/nginx-full:latest
LABEL maintainer="Jamie Curnow <jc@jc21.com>"

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

ARG GOPROXY
ARG GOPRIVATE

ENV CGO_ENABLED=0 \
	GOPROXY=$GOPROXY \
	GOPRIVATE=$GOPRIVATE \
	S6_BEHAVIOUR_IF_STAGE2_FAILS=1 \
	S6_CMD_WAIT_FOR_SERVICES_MAXTIME=0 \
	S6_FIX_ATTRS_HIDDEN=1 \
	S6_KILL_FINISH_MAXTIME=10000 \
	S6_VERBOSITY=2 \
	PATH="/usr/local/go/bin:/usr/local/bin:${PATH}"

RUN echo "fs.file-max = 65535" > /etc/sysctl.conf \
	&& curl -fsSL https://deb.nodesource.com/setup_26.x | bash - \
	&& apt-get update \
	&& apt-get install -y --no-install-recommends nodejs jq logrotate moreutils git vim dnsutils procps \
	&& npm install -g corepack \
	&& corepack enable \
	&& apt-get clean \
	&& rm -rf /var/lib/apt/lists/* \
	&& npm cache clean --force

COPY --from=gotools /usr/local/go /usr/local/go

# Task
RUN cd /usr \
	&& curl -sL https://taskfile.dev/install.sh | sh

COPY rootfs /
RUN rm -f /etc/nginx/conf.d/production.conf

COPY scripts/install-s6.sh /tmp/install-s6.sh
RUN rm -f /etc/nginx/conf.d/production.conf.template \
	&& chmod 644 /etc/logrotate.d/nginx-proxy-manager \
	&& /tmp/install-s6.sh "${TARGETPLATFORM}" \
	&& rm -f /tmp/install-s6.sh

# Fix for golang dev:
RUN mkdir -p /opt/go \
	&& chown -R 1000:1000 /opt/go

# Copy test CA cert for use in container and add to trusted certs from a self-signed CA
COPY --from=pebbleca /test/certs/pebble.minica.pem /etc/ssl/certs/pebble.minica.pem
COPY --from=testca /home/step/certs/root_ca.crt /etc/ssl/certs/NginxProxyManager.crt
WORKDIR /etc/ssl/certs
RUN ln -s NginxProxyManager.crt 1d0e3f10.0 && update-ca-certificates

WORKDIR /root

EXPOSE 80 81 443
ENTRYPOINT [ "/init" ]
HEALTHCHECK --interval=15s --timeout=3s CMD curl -f http://127.0.0.1:81/api || exit 1
