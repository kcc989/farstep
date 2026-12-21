# Workspace image: one per worker thread container.
# Vendor CLIs are installed unmodified. No secret is baked in.
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e

ARG CLAUDE_CODE_VERSION=2.1.353

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git gh jq procps unzip python3 build-essential \
  && rm -rf /var/lib/apt/lists/*

RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
  && npm cache clean --force

# Antigravity CLI from Google's installer, unmodified. The installer is a bash
# script (it failed under sh) and puts agy in ~/.local/bin. The build fails if
# agy is missing, so a broken install shows in CI instead of at sign-in.
RUN curl -fsSL https://antigravity.google/cli/install.sh | bash \
  && ln -sf /root/.local/bin/agy /usr/local/bin/agy \
  && agy --version

# The workspace browser: Debian's Chromium, NSS tools to trust the egress CA, and
# fonts so pages render text. `browser` starts browser/browserd.mjs on first use.
RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium libnss3-tools fonts-liberation fonts-noto-color-emoji \
  && rm -rf /var/lib/apt/lists/* \
  && chromium --version

COPY browser/ /opt/farstep/browser/
COPY bin/ /opt/farstep/bin/
RUN chmod +x /opt/farstep/bin/*

ENV PATH="/opt/farstep/bin:/root/.local/bin:${PATH}" \
  NODE_EXTRA_CA_CERTS=/etc/cloudflare/certs/cloudflare-containers-ca.crt \
  GIT_TERMINAL_PROMPT=0

WORKDIR /workspace
ENTRYPOINT ["/opt/farstep/bin/entrypoint"]
