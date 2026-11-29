# ytimesy-workspace:base, built once per host by server.mjs (ensureBaseImage).
# BASE_IMAGE comes from WORKSPACE_HOST_IMAGE (default ubuntu:24.04). /workspace
# stays in the container's own filesystem (no VOLUME) so `docker commit`
# carries it into forks.
ARG BASE_IMAGE=ubuntu:24.04
FROM ${BASE_IMAGE}

ARG NODE_MAJOR=22
ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8

RUN apt-get update \
	&& apt-get install -y --no-install-recommends ca-certificates curl git sudo gnupg \
	&& curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash - \
	&& apt-get install -y --no-install-recommends nodejs \
	&& rm -rf /var/lib/apt/lists/*

# Ubuntu images ship a uid 1000 "ubuntu" user; the workspace user takes its place.
RUN (userdel --remove ubuntu 2>/dev/null || true) \
	&& useradd --create-home --uid 1000 --shell /bin/bash agent \
	&& echo 'agent ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/agent \
	&& chmod 0440 /etc/sudoers.d/agent \
	&& install -d -o agent -g agent /workspace

WORKDIR /workspace
CMD ["sleep", "infinity"]
