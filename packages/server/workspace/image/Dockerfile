# Workspace image: one per worker thread container.
# Vendor CLIs are installed unmodified. No secret is baked in.
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e

ARG CLAUDE_CODE_VERSION=2.1.356

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git gh jq procps unzip python3 ripgrep build-essential \
  && rm -rf /var/lib/apt/lists/*

RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
  && npm cache clean --force

# Antigravity CLI from Google's installer, unmodified. The installer is a bash
# script (it failed under sh) and puts agy in ~/.local/bin. The build fails if
# agy is missing, so a broken install shows in CI instead of at sign-in.
RUN curl -fsSL https://antigravity.google/cli/install.sh | bash \
  && ln -sf /root/.local/bin/agy /usr/local/bin/agy \
  && agy --version

# The workspace browser is not in the image: Chromium with its libraries and fonts adds
# 740 MB, and a new workspace on a host without the image took 8 to 34 s to boot with it,
# against 6 to 13 s without. `browser` installs it on first use (../bin/install-browser).
#
# Farstep's own scripts (../bin, ../browser) are not in it either: the server writes them at each
# start (src/lib/Tools.ts). A new image makes every saved workspace useless, because a save
# restores only on its own image, and each host downloads it again. So change it rarely.

ENV PATH="/opt/farstep/bin:/root/.local/bin:${PATH}" \
  NODE_EXTRA_CA_CERTS=/etc/cloudflare/certs/cloudflare-containers-ca.crt \
  GIT_TERMINAL_PROMPT=0

WORKDIR /workspace
# Stay alive for exec calls. Box.start trusts the egress CA.
ENTRYPOINT ["sh", "-c", "mkdir -p /workspace /var/farstep; exec sleep infinity"]
