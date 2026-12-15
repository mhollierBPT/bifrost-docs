#!/usr/bin/env bash
# BPT checks for the patched bifrost-docs tree, run by tools/bpt_sync_upstream.sh before a push.
# Works in a scratch copy, so nothing here can end up in the commit. Targeted on purpose: our tests plus
# upstream's tests of the files bpt-patches/ touches (the full upstream suites need a Bifrost login or
# instance for a few tests, which would raise false alarms).
#  - vitest: the `bifrost` SDK module, which Bifrost supplies when it builds the app, is aliased to a stub.
#  - pytest: against the Bifrost SDK source at $BIFROST_REF (the version we run).
# Env: NPM (npm command, default the Bifrost image's npm), TEST_PYTHON (default python3), BIFROST_REF.
set -Eeuo pipefail
NPM=${NPM:-npx -y npm@11.21.3}
PYBIN=${TEST_PYTHON:-python3}
BIFROST_REF=${BIFROST_REF:-v2.2.0}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tar --exclude=./.git -cf - . | tar -xf - -C "$work"
cd "$work"

echo "== vitest: apps/bifrost-docs"
mkdir -p apps/bifrost-docs/bpt-ci
cp bpt-ci/bifrost-docs/* apps/bifrost-docs/bpt-ci/
(
  cd apps/bifrost-docs
  $NPM ci --no-audit --no-fund --loglevel=error
  VITE_CONFIG_NATIVE_IGNORE_WARNING=true npx vitest run --config bpt-ci/vitest.ci.config.ts \
    src/lib/content-limits.test.ts src/lib/html-source.test.ts src/components/RichEditor.codeview.test.tsx \
    src/components/RichEditor.test.tsx src/lib/document-content.test.ts src/lib/document-html.test.ts
)

echo "== pytest (Bifrost SDK ${BIFROST_REF})"
sdk="$work/.bifrost-sdk"
git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$BIFROST_REF" --filter=blob:none --sparse \
  https://github.com/gobifrost/bifrost.git "$sdk"
# MSYS_NO_PATHCONV: Git Bash on Windows would otherwise rewrite /api/... into a Windows path (no-op on Linux).
(cd "$sdk" && MSYS_NO_PATHCONV=1 git sparse-checkout set --no-cone /api/bifrost/ /api/shared/ /api/src/)
[[ -d "$sdk/api/bifrost" ]] || { echo "Bifrost SDK source missing after sparse checkout" >&2; exit 1; }
"$PYBIN" -m venv "$work/.venv"
vpy="$work/.venv/bin/python"; [[ -x "$vpy" ]] || vpy="$work/.venv/Scripts/python.exe"
"$vpy" -m pip install --quiet --disable-pip-version-check -r requirements.txt pytest pytest-asyncio pydantic pyyaml dnspython
# Make the Solution root and the SDK importable without PYTHONPATH (portable across OSes).
# sysconfig purelib is the venv's own site-packages; site.getsitepackages()[-1] is a missing dist-packages on Debian/Ubuntu.
"$vpy" -c 'import sys, sysconfig; open(sysconfig.get_paths()["purelib"] + "/bpt-ci.pth", "w").write(sys.argv[1] + "\n" + sys.argv[2] + "\n")' \
  "$work" "$sdk/api"
"$vpy" -m pytest -q -p no:cacheprovider \
  tests/test_bpt_content_limits.py tests/test_indexing_core.py tests/test_authoring.py tests/test_agent_tools.py \
  tests/test_document_mutations.py tests/test_indexing_workflows.py tests/test_document_index.py \
  tests/test_inline_draft_images.py
