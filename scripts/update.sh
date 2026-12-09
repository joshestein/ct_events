#!/bin/sh
# Runs before each fetch on the VPS. Pulls the latest code, and reinstalls
# dependencies only when the lockfile changed, so a registry outage cannot
# break node_modules on an ordinary run.
# The lockfile copy is saved only after a successful install, so a failed
# install retries on the next run.
# confirm-modules-purge=false: there is no TTY under systemd, so pnpm must not
# stop to ask before it replaces a node_modules that it did not make.
set -eu
cd "$(dirname "$0")/.."

git pull --ff-only --quiet
if ! cmp -s pnpm-lock.yaml node_modules/.installed-lock; then
  pnpm install --frozen-lockfile --prod --config.confirm-modules-purge=false
  mkdir -p node_modules
  cp pnpm-lock.yaml node_modules/.installed-lock
fi
