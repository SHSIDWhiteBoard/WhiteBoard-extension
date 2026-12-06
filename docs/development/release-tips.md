# Release and commit rules

Inherited from the [main repository](https://github.com/SHSIDWhiteBoard/WhiteBoard/blob/master/docs/development/release-tips.md)
and the owner's Codex chat, with artifact instructions adapted for Chrome.

- Commit each validated improvement separately, including documentation changes.
- Write changelog entries for users: describe visible features and fixes in plain
  language. Avoid build-system jargon unless explained.
- Keep version notes in `docs/releases/CHANGELOG.md`, with `### New features`,
  `### Bugfixes`, and `### Other changes`, in that order. Use the same headings
  in GitHub release notes, and write `- None in this release.` for empty sections.
  Create the changelog when preparing the first extension release.
- Align the manifest, configuration, and documented extension version before
  release. Run `python tools/test.py` and `python tools/verify_extension.py`.
- Build from the same clean revision with `python tools/build_extension.py`.
  Verify the ZIP contents, loading in Chrome, and documented installation steps.
- Push, tag, and publish only when requested. Verify the extension ZIP, SHA-256
  checksum, and readable release notes on GitHub before reporting completion.
  Chrome Web Store publication requires its own explicit request.
- Mark a fatally broken shipped extension release as known not to work, with a
  warning and a usable alternative. Keep historical warnings intact.
- Move an existing tag only when the owner requests re-releasing that version.
  Never force-push the default branch.
- Desktop installer/signing rules and the 0.4.0/0.5.0 signing exceptions belong
  to desktop releases; they do not grant approvals for extension publication.

## Directory documentation

Maintain one README per maintained directory, combining purpose and inventory.
Preserve manual instructions outside the directory-guide markers. Place other
Markdown documentation under `docs/`, apart from root project/agent metadata.
After staging new files and updating the generator's descriptions, run:

```sh
python tools/update_directory_docs.py
python tools/update_directory_docs.py --check
```

Stage generated READMEs before committing. Exclude generated builds, caches,
environments, credentials, and school data. The normal test command also checks
the guides. See `AGENTS.md` for the inherited housekeeping workflow.
