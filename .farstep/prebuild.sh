#!/bin/bash
# Runs once when Farstep makes the ready workspace, which new threads and the Verifier start from
# (docs/architecture.md, "Ready workspace"). The Mac app takes about 6 minutes from nothing, and
# seconds after a change of it when this is there.
cd "$(git rev-parse --show-toplevel)/native/mac" || exit 1

# Three at once: with four, the 4 GB of memory can run out.
cargo build --locked -j 3
