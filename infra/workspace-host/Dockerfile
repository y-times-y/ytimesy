# ytimesy-workspace:base, built once per host by server.mjs (ensureBaseImage).
# BASE_IMAGE comes from WORKSPACE_HOST_IMAGE (default ubuntu:24.04). /workspace
# stays in the container's own filesystem (no VOLUME) so `docker commit`
# carries it into forks.
ARG BASE_IMAGE=ubuntu:24.04
FROM ${BASE_IMAGE}

ARG NODE_MAJOR=22
ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8

# procps and iproute2 (pgrep, pkill, ss) and python3 serve the terminal, the
# port relay and the desktop. tmux runs every agent command (one session per
# command, api-agent-command-tools.ts; without it no command could start or
# be observed), ripgrep backs the search tools, gh reaches
# GitHub through the edge (src/domain/machine-gh.ts), acl the reader's access, jq
# and the rest are what a Freestyle machine has
# (scripts/build-tools-snapshot.ts). The desktop packages are the ones
# START_WORKSPACE_DESKTOP (src/server/adapters/freestyle/start-desktop.ts)
# would otherwise install on first start: Xvfb, fluxbox and tint2, TigerVNC's
# X0tigervnc with x11vnc as its fallback, and websockify for the viewer port.
RUN apt-get update \
	&& apt-get install -y --no-install-recommends ca-certificates curl git sudo gnupg \
		procps iproute2 python3 wget tmux ripgrep gh jq acl less file unzip zip \
		xvfb xauth x11vnc tigervnc-scraping-server websockify fluxbox xterm feh tint2 pcmanfm \
		xdotool scrot x11-utils x11-xserver-utils dbus-x11 fonts-liberation \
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
