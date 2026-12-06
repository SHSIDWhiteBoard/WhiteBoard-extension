# Repository housekeeping

These rules carry forward the WhiteBoard main repository and the owner's Codex
chat instructions. Apply them to every task in this repository.

- Commit all edits made for a completed, validated improvement before ending the
  task. Make separate commits for separate improvements; do not leave completed
  work uncommitted. Preserve unrelated or concurrent work and its staging.
- Run checks appropriate to the change. Documentation changes need guide and
  local-link checks; application changes need relevant regressions. Report any
  checks that could not run and their practical limits.
- Do not create a release, tag, or push unless requested. Never force-push the
  default branch. Move an existing version tag only when explicitly asked to
  re-release that version.
- Read `docs/development/release-tips.md` before release commits, tagging, or
  publishing. Use plain-language release notes with `New features`, `Bugfixes`,
  and `Other changes`, in that order, including an explicit None entry when empty.
- Keep one `README.md` in each maintained directory, combining its purpose and
  immediate-entry inventory. Preserve hand-written instructions outside the
  generated directory-guide markers. Put other documentation under `docs/`.
- Stage new maintained files, update `tools/update_directory_docs.py` descriptions,
  regenerate guides, and run its `--check` mode before committing. Stage the
  generated guides too. Never document generated output, credentials, school
  data, environments, caches, Git internals, or design-bundle internals.
- Keep credentials and personal coursework out of source control and build
  artifacts. Use synthetic data for routine checks.

The upstream desktop rules are maintained at
https://github.com/SHSIDWhiteBoard/WhiteBoard/blob/master/AGENTS.md and
https://github.com/SHSIDWhiteBoard/WhiteBoard/blob/master/docs/development/release-tips.md.
Apply shared housekeeping here; native installer and signing requirements belong
to desktop releases. This repository publishes Chrome extension artifacts.
