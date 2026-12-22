#!/bin/bash
# Runs in the temporary builder container (scripts/cloud-build.ts). Builds the
# workspace image from /build/context and copies the sandbox image, both to the
# account's own registry. An empty *_REF means that image is there already.
# Lines that start with "STEP " are shown to the person who runs the setup.
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
# The container is the sandbox here: no nested namespaces, and no overlay mounts.
export STORAGE_DRIVER=vfs BUILDAH_ISOLATION=chroot
export REGISTRY_AUTH_FILE=/build/auth.json

echo "STEP Getting the build tools"
apt-get update -qq
apt-get install -y -qq --no-install-recommends buildah skopeo ca-certificates netavark crun >/dev/null

# Docker Hub limits anonymous pulls per address, and this address is shared.
mkdir -p /etc/containers/registries.conf.d
cat >/etc/containers/registries.conf.d/farstep.conf <<'CONF'
[[registry]]
location = "docker.io"
[[registry.mirror]]
location = "mirror.gcr.io"
CONF

if [ -n "$WORKSPACE_REF" ]; then
  echo "STEP Building the workspace image"
  buildah build --network host --layers=false --retry 3 -t workspace /build/context
  echo "STEP Saving the workspace image in your account"
  skopeo copy --quiet --retry-times 3 containers-storage:localhost/workspace "docker://$WORKSPACE_REF"
fi

if [ -n "$SANDBOX_REF" ]; then
  echo "STEP Copying the sandbox image to your account"
  skopeo copy --quiet --retry-times 3 "docker://$SANDBOX_SOURCE" "docker://$SANDBOX_REF"
fi
