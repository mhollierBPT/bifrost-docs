# Bastionpoint fork of Bifrost Docs

This repository installs **Bifrost Docs** in Bastionpoint's Bifrost. Its `main` is rebuilt every week from
[gobifrost/bifrost-docs](https://github.com/gobifrost/bifrost-docs) (the successor of `gobifrost/docs`, which
this repository originally forked; GitHub still shows that parent). Our changes are re-applied on top each time.
Never commit content changes directly to `main`: the next rebuild replaces them. Change `bpt-patches/` instead.

## What is carried

| Item | Why |
| --- | --- |
| `tools/bpt_fix_manifests.py` | Bifrost 2.0 manifest compatibility (`_anchors`, retired agent fields). A no-op for `gobifrost/bifrost-docs` today; kept as a safety net. |
| `bpt-patches/0001-bifrost-docs-html-editor.patch` | Editor Code View (HTML source toggle, as in the HaloPSA KB editor), inline styles kept in the editor and in the reader for native documents, 500,000-character content cap, plain-text knowledge index, narrower secret-like text check, staff-agent guard against writing back truncated content, Mermaid fixes. Proposed upstream in [gobifrost/bifrost-docs#9](https://github.com/gobifrost/bifrost-docs/issues/9). |
| `bpt-ci/` | Tests run before every push (`run-tests.sh`): our tests plus upstream's tests of the files the patch touches. Runs in a scratch copy; nothing from it is committed. |
| `tools/bpt_sync_upstream.sh`, `.github/workflows/bpt-sync-upstream.yml` | The weekly rebuild and its failure notice. |

The source of these files is `forks/_tooling` (shared tooling) and `forks/_tooling/bifrost-docs` (this fork's
patch and tests) in the Bastionpoint workspace; copy changes from there.

## How the rebuild works

`.github/workflows/bpt-sync-upstream.yml` runs every Monday (GitHub often starts it hours late) and on demand.
`tools/bpt_sync_upstream.sh`:

1. checks out upstream `main` and restores the files above;
2. applies each `bpt-patches/*.patch` with `git apply --3way --index`;
3. runs the manifest fix and checks every app lockfile with the npm of the Bifrost image (npm 11.21.3, v2.2.0);
4. when the result differs from `main`: runs `bpt-ci/run-tests.sh`, then pushes one commit with an
   `Upstream-Commit:` trailer (force-with-lease on the commit it started from).

It **fails closed**: if a patch no longer applies, a check fails or a test fails, nothing is pushed and `main`
stays at the last good build. Bifrost installs keep working; they just do not get upstream's newer version.
Bifrost never applies Solution updates by itself: an operator reviews and applies them.

## When it fails

- The `notify` job opens an issue titled **"BPT sync failed: main is not being rebuilt from upstream"** (or
  comments on the open one), with the stage that failed and the run link, and mentions the repository owner. The
  next successful run closes it. Issues must be enabled in this repository's settings.
- GitHub also e-mails the account that owns the scheduled workflow (mhollierBPT) about failed runs, if its
  Actions notifications are on.
- A daily Bifrost watcher (planned) opens a HaloPSA ticket for Security and Engineering when a run fails, when no
  run has succeeded for more than 9 days, or when GitHub has disabled the workflow (it does that after 60 days
  without repository activity, and a fail-closed sync stops pushing).

## Rebasing the patch

1. Check [gobifrost/bifrost-docs#9](https://github.com/gobifrost/bifrost-docs/issues/9) and upstream's recent
   commits: drop whatever upstream has absorbed.
2. Clone upstream at the commit the run reported, apply the patch with `git apply --3way`, resolve conflicts,
   and run the tests (`bash bpt-ci/run-tests.sh` from a tree that has `bpt-ci/`).
3. Commit, export with `git format-patch -1 -o <dir>` and rename to `bpt-patches/0001-bifrost-docs-html-editor.patch`
   (LF line endings; `bpt-patches/.gitattributes` keeps them), update `forks/_tooling/bifrost-docs`, push the
   tooling change to `main`, then run the workflow.
4. To try a rebuild locally first: clone this repository with `git clone -c core.autocrlf=false` (on Windows a
   CRLF checkout breaks the shell scripts), then run
   `UPSTREAM_REPO=gobifrost/bifrost-docs DRY_RUN=1 bash tools/bpt_sync_upstream.sh`; it builds branch
   `bpt-rebuild` and pushes nothing.

## Notes

- A push by the workflow's token may not change files under `.github/workflows/`. Tooling changes to the workflow
  file are pushed by a person (token with `workflow` scope). If upstream ever adds workflow files, the bot's push
  is refused and the run fails closed.
- GitHub disables scheduled workflows in public repositories after 60 days without activity. Re-enable it under
  Actions, or run it manually.
