#!/usr/bin/env bash
# Rebuild this fork's main as: upstream main + BPT tooling + BPT patches + manifest fix (one commit).
# Rebuilding (not merging) means upstream always wins; our changes are re-applied on top every time.
# The run fails closed: if a patch no longer applies, the manifest fix fails, a lockfile stays broken, or
# the patched tree fails bpt-ci/run-tests.sh, nothing is pushed and main stays at the last good build.
# Usage: UPSTREAM_REPO=owner/name tools/bpt_sync_upstream.sh   (run from the repo root)
#   DRY_RUN=1     build the commit on branch bpt-rebuild, do not push
#   SKIP_TESTS=1  skip bpt-ci/run-tests.sh
# In GitHub Actions it writes failed_stage and upstream_sha to $GITHUB_OUTPUT for the notify job.
set -Eeuo pipefail
: "${UPSTREAM_REPO:?set UPSTREAM_REPO=owner/name}"
PY=${PYTHON:-python3}
# npm of the Bifrost API image that builds Solution apps (v2.2.0: Node 26.14.0 bundles npm 11.21.3).
NPM=${NPM:-npx -y npm@11.21.3}

stage=setup
record() {
  echo "FAILED at stage: ${stage}" >&2
  if [[ -n "${GITHUB_OUTPUT:-}" ]]; then echo "failed_stage=${stage}" >> "$GITHUB_OUTPUT"; fi
}
trap record ERR
fail() { echo "FAIL $*" >&2; record; exit 1; }

# Files that survive the rebuild. bpt-patches/ (our changes, applied below) and bpt-ci/ (tests) are optional.
FIXED=(tools/bpt_fix_manifests.py tools/bpt_sync_upstream.sh .github/workflows/bpt-sync-upstream.yml BPT-FORK.md)
mapfile -t EXTRA < <(find bpt-patches bpt-ci -type f 2>/dev/null | sort)
OURS=("${FIXED[@]}" "${EXTRA[@]}")

stage="fetch upstream"
git fetch --quiet "https://github.com/${UPSTREAM_REPO}.git" main
up=$(git rev-parse FETCH_HEAD)
cur=$(git rev-parse HEAD)
last=$(git log -1 --format='%(trailers:key=Upstream-Commit,valueonly)' HEAD | tr -d '[:space:]')
echo "upstream ${UPSTREAM_REPO}@${up:0:8}  fork main ${cur:0:8}  last synced upstream ${last:0:8}"
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then echo "upstream_sha=${up}" >> "$GITHUB_OUTPUT"; fi

stage="rebuild from upstream"
stash=$(mktemp -d)
for f in "${OURS[@]}"; do install -D -m "$(stat -c %a "$f")" "$f" "$stash/$f"; done
# --force: our files were copied aside above, so local edits to them must not block the switch.
git checkout --quiet --force -B bpt-rebuild "$up"
for f in "${OURS[@]}"; do install -D -m "$(stat -c %a "$stash/$f")" "$stash/$f" "$f"; done

# Our changes, applied to pristine upstream. --3way merges around unrelated upstream edits; a real
# conflict (or a missing context) fails the run instead of pushing a half-applied patch.
stage="apply BPT patches"
shopt -s nullglob
for patch in bpt-patches/*.patch; do
  git apply --3way --index "$patch" || fail "${patch} no longer applies to ${UPSTREAM_REPO}@${up:0:8}; rebase it (BPT-FORK.md)"
  echo "ok   ${patch}"
done
shopt -u nullglob

stage="manifest fix"
"$PY" tools/bpt_fix_manifests.py

# App lockfiles: Bifrost runs `npm ci` with the image's npm, which refuses a lockfile that is missing
# entries (seen: gobifrost/docs lacked @emnapi/core + @emnapi/runtime). Repair only lockfiles that npm ci
# rejects, with the same npm version, then re-check. --package-lock-only keeps existing resolved versions
# and installs nothing; --ignore-scripts runs no package code.
stage="lockfile check"
npm_check() { (cd "$1" && $NPM ci --dry-run --ignore-scripts --no-audit --no-fund >/dev/null 2>&1); }
for lock in apps/*/package-lock.json; do
  [[ -e $lock ]] || continue
  dir=$(dirname "$lock")
  if npm_check "$dir"; then echo "ok   $lock"; continue; fi
  (cd "$dir" && $NPM install --package-lock-only --ignore-scripts --no-audit --no-fund >/dev/null)
  npm_check "$dir" || fail "$lock: still rejected by npm ci after repair"
  echo "fix  $lock: repaired for npm ci"
done

stage="commit"
git add -A
if [[ "$up" == "$last" ]] && git diff --quiet --cached "$cur"; then
  echo "Already in sync; nothing to push."
  exit 0
fi

# Tests run only when there is something to push. The script works in a scratch copy of this tree.
if [[ -f bpt-ci/run-tests.sh && "${SKIP_TESTS:-0}" != 1 ]]; then
  stage="BPT tests"
  NPM="$NPM" bash bpt-ci/run-tests.sh || fail "the patched tree failed bpt-ci/run-tests.sh"
  stage="commit"
  # Everything is staged above; the tests must not have changed or added anything that would be committed.
  if ! git diff --quiet || [[ -n "$(git ls-files --others --exclude-standard)" ]]; then
    fail "bpt-ci/run-tests.sh changed the working tree"
  fi
fi

git -c user.name="${GIT_AUTHOR_NAME:-bpt-sync}" -c user.email="${GIT_AUTHOR_EMAIL:-bpt-sync@users.noreply.github.com}" \
  commit --quiet -m "BPT: Bifrost 2.0 manifest compatibility + upstream sync" \
  -m "Rebuilt from ${UPSTREAM_REPO}@${up}. See BPT-FORK.md." \
  -m "Upstream-Commit: ${up}"
if [[ "${DRY_RUN:-0}" == 1 ]]; then echo "DRY_RUN: built $(git rev-parse --short HEAD), not pushed"; exit 0; fi
# Lease on the commit we started from, so a concurrent change is never overwritten.
stage="push"
git push --force-with-lease="main:${cur}" origin bpt-rebuild:main
echo "Pushed $(git rev-parse --short HEAD) to main."
