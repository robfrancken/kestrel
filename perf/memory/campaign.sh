#!/bin/sh
# PERF-2 profiling (#62): runs every probe configuration once per round, ROUNDS rounds (default 5), so slow drifts in
# the machine's memory pressure spread evenly over the configurations. Results: test-results/perf-memory/summary.jsonl.
#
#   caffeinate -i sh perf/memory/campaign.sh [configurations...]
#
# Configurations: app, app-noseed, app-netinproc, floor-none, floor-empty, floor-modules, floor-modules-worker,
# floor-only-<sqlite|pg|mysql2|ssh2>, app-netinproc1, app-restart, app-semi1, app-optsize, app-trace, floor-trace, floor-updater, packaged and
# packaged-restart (both need `pnpm package`).
set -u
cd "$(dirname "$0")/../.."
ROUNDS=${ROUNDS:-5}
CONFIGS=${*:-app app-noseed app-netinproc floor-none floor-empty floor-modules floor-modules-worker}
probe() {
  label=$1
  shift
  env PROBE_RUNS=1 PROBE_LABEL="$label" "$@" pnpm exec playwright test -c perf/memory/probe/playwright.config.ts \
    2>&1 | grep -E "run 1:|failed|Error" || true
}
round=1
while [ "$round" -le "$ROUNDS" ]; do
  echo "== round $round ($(uptime | sed 's/.*load averages*: //'))"
  for config in $CONFIGS; do
    case $config in
      app) probe app ;;
      app-noseed) probe app-noseed PROBE_NO_SEED=1 ;;
      app-netinproc) probe app-netinproc PROBE_ARGS=--enable-features=NetworkServiceInProcess2 ;;
      app-netinproc1) probe app-netinproc1 PROBE_ARGS=--enable-features=NetworkServiceInProcess ;;
      app-restart) probe app-restart PROBE_RESTART=1 ;;
      app-semi1) probe app-semi1 PROBE_RESTART=1 PROBE_ARGS=--js-flags=--max-semi-space-size=1 ;;
      app-optsize) probe app-optsize PROBE_RESTART=1 PROBE_ARGS=--js-flags=--optimize-for-size ;;
      app-trace) probe app-trace PROBE_RESTART=1 PROBE_TRACE=1 ;;
      packaged-restart) probe packaged-restart E2E_PACKAGED=1 PROBE_RESTART=1 ;;
      floor-trace) probe floor-trace PROBE_FLOOR=empty PROBE_TRACE=1 ;;
      floor-updater) probe floor-updater PROBE_FLOOR=empty FLOOR_MAIN_MODULES=1 ;;
      floor-*) probe "$config" PROBE_FLOOR="${config#floor-}" ;;
      packaged) probe packaged E2E_PACKAGED=1 ;;
      *) echo "unknown configuration $config" ;;
    esac
  done
  round=$((round + 1))
done
