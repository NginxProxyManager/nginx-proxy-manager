FROM golang:1 AS gotools
FROM node:latest AS nodetools
FROM nginxproxymanager/testca AS testca
FROM nginxproxymanager/nginx-full:latest
LABEL maintainer="Jamie Curnow <jc@jc21.com>"

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

ENV SUPPRESS_NO_CONFIG_WARNING=1 \
	S6_BEHAVIOUR_IF_STAGE2_FAILS=1 \
	S6_CMD_WAIT_FOR_SERVICES_MAXTIME=0 \
	S6_FIX_ATTRS_HIDDEN=1 \
	S6_KILL_FINISH_MAXTIME=10000 \
	S6_VERBOSITY=2 \
	PATH="/usr/local/go/bin:/usr/local/bin:${PATH}"

RUN echo "fs.file-max = 65535" > /etc/sysctl.conf \
	&& apt-get update \
	&& apt-get install -y jq python3-pip logrotate moreutils git \
	&& apt-get clean \
	&& rm -rf /var/lib/apt/lists/*

COPY --from=gotools /usr/local/go /usr/local/go
COPY --from=nodetools /usr/local /usr/local

RUN rm -f /usr/local/bin/yarn /usr/local/bin/yarnpkg \
	&& npm install -g npm@latest \
	&& npm install -g corepack && corepack enable

# Task
WORKDIR /usr
RUN curl -sL 'https://taskfile.dev/install.sh' | sh

COPY rootfs /

COPY scripts/install-s6 /tmp/install-s6
RUN rm -f /etc/nginx/conf.d/production.conf.template \
	&& chmod 644 /etc/logrotate.d/nginx-proxy-manager \
	&& /tmp/install-s6 "${TARGETPLATFORM}" \
	&& rm -f /tmp/install-s6

# Copy test CA cert for use in container and add to trusted certs from a self-signed CA
COPY --from=testca /home/step/certs/root_ca.crt /etc/ssl/certs/NginxProxyManager.crt
WORKDIR /etc/ssl/certs
RUN ln -s NginxProxyManager.crt 1d0e3f10.0 && update-ca-certificates

WORKDIR /root

EXPOSE 80 81 443
ENTRYPOINT [ "/init" ]
