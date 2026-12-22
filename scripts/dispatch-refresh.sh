#!/usr/bin/env bash
# ── Local fallback trigger: GitHub's cron scheduling is unreliable (missed
#    triggers / delayed registration of new schedules -- observed 2026-10-21 that a
#    new schedule did not take effect for 2 hours). This machine is always on, so
#    it calls workflow_dispatch every 15 minutes to trigger the same CI pipeline.
#
# Behavior:
#   · Check the age of **production** data first (fetchedAt of cn-hot.json):
#     < 12 min -> skip (CI would not refresh either, not worth an extra run);
#   · >= 12 min -> workflow_dispatch; CI judges age per group to decide which
#     fast/slow snapshots to refresh, and the commit step skips automatically
#     when nothing changed (no empty commits).
#
# Credentials are read on the fly from the git credential store (the same PAT
# used for pushing) and never written to any file.
# Install: crontab entry `*/15 * * * * .../scripts/dispatch-refresh.sh >> /tmp/trend-dispatch.log 2>&1`
set -uo pipefail
cd "$(dirname "$0")/.."

# Do not hard-code the node version: the old path disappears after an nvm upgrade,
# and cron's PATH has no nvm.
NODE=$(command -v node 2>/dev/null || true)
if [ -z "${NODE}" ]; then
  for c in "$HOME"/.nvm/versions/node/*/bin/node /usr/local/bin/node /usr/bin/node; do
    [ -x "$c" ] && NODE="$c"
  done
fi
[ -z "${NODE:-}" ] && { echo "$(date -u +%FT%TZ) no node"; exit 0; }

AGE=$(curl -sS -m 15 "https://www.chenshaowen.com/trending/assets/data/cn-hot.json" 2>/dev/null \
  | "$NODE" -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{
      try { const j=JSON.parse(s); console.log(Math.round((Date.now()-Date.parse(j.fetchedAt))/60000)); }
      catch { console.log(9999); }
    });" 2>/dev/null || echo 9999)

if [ "${AGE:-9999}" -lt 12 ] 2>/dev/null; then
  echo "$(date -u +%FT%TZ) data is fresh (${AGE} min old), skipping"
  exit 0
fi

TOKEN=$(printf 'protocol=https\nhost=github.com\n' | git credential fill 2>/dev/null | grep '^password=' | cut -d= -f2)
[ -z "$TOKEN" ] && { echo "$(date -u +%FT%TZ) no credentials, skipping"; exit 0; }

code=$(curl -sS -m 20 -X POST -H "Authorization: Bearer $TOKEN" \
  "https://api.github.com/repos/shaowenchen/trending/actions/workflows/pages.yml/dispatches" \
  -d '{"ref":"dev"}' -o /dev/null -w "%{http_code}")
echo "$(date -u +%FT%TZ) data ${AGE} min old -> dispatch HTTP $code"
