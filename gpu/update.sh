#!/usr/bin/env bash
# Brings the GPU server up to date with the app's repo. Runs before the service
# starts (ExecStartPre, see enable-auto-update.sh), so every wake-up — and
# every restart — begins on the latest gpu/server.py without anyone logging in.
#
# Careful by design; it never stops the service from starting:
#   - only a fast-forward of main (nothing is merged or overwritten);
#   - server.py, music_runner.py and s2v.py are checked to parse before they are copied,
#     so a bad push cannot take the box down;
#   - no GitHub, no checkout problem, a bad file: it keeps what is installed.
set -u
REPO="${QS_REPO:-$HOME/V10}"
APP="${QS_APP_DIR:-$HOME/qs-gpu}"
BRANCH="${QS_BRANCH:-main}"
PY="${QS_PY:-$APP/.venv/bin/python}"
say() { echo "[update] $*"; }

[ -d "$REPO/.git" ] || { say "no checkout at $REPO; keeping what is installed"; exit 0; }
cd "$REPO" || exit 0
timeout 60 git fetch -q origin "$BRANCH" || { say "cannot reach GitHub; keeping what is installed"; exit 0; }
git checkout -q -B "$BRANCH" "origin/$BRANCH" 2>/dev/null || { say "checkout is not clean; keeping what is installed"; exit 0; }

changed=0
skipped=0
for f in server.py music_runner.py s2v.py; do
  [ -f "gpu/$f" ] || continue
  cmp -s "gpu/$f" "$APP/$f" && continue
  if ! "$PY" -c 'import ast,sys; ast.parse(open(sys.argv[1]).read())' "gpu/$f" 2>/dev/null; then
    say "gpu/$f does not parse; keeping the installed one"
    skipped=1
    continue
  fi
  cp "gpu/$f" "$APP/$f.new" && mv "$APP/$f.new" "$APP/$f" && say "updated $f" && changed=1
done

# New libraries a change needs (peft, say), installed once when the list changes.
if [ -f gpu/requirements.txt ] && ! cmp -s gpu/requirements.txt "$APP/requirements.txt"; then
  if timeout 600 "$APP/.venv/bin/pip" install -q -r gpu/requirements.txt; then
    cp gpu/requirements.txt "$APP/requirements.txt" && say "installed the new requirements"
  else
    say "pip could not install the new requirements; will try again next start"
  fi
fi

# This script and its installer follow the repo too (renamed into place: bash is reading the old file).
if [ -f gpu/update.sh ] && ! cmp -s gpu/update.sh "$APP/update.sh"; then
  cp gpu/update.sh "$APP/update.sh.new" && chmod 755 "$APP/update.sh.new" && mv "$APP/update.sh.new" "$APP/update.sh"
fi
[ "$changed" = 1 ] || [ "$skipped" = 1 ] || say "already up to date ($(git rev-parse --short HEAD))"
exit 0
