# WhiteBoard Chrome / Edge extension

WhiteBoard brings your courses, assignments, grades, calendar and searchable
course files into Blackboard using your existing browser sign-in.

This is **0.1.0 Beta 1**, a GitHub prerelease for Chrome and Microsoft Edge.
It is loaded unpacked and is not published on the Chrome Web Store or Edge Add-ons.
Submissions, tests and downloads
continue to use Blackboard's native pages.

## WhiteBoard projects

Both projects are maintained under [SHSIDWhiteBoard](https://github.com/SHSIDWhiteBoard):

- [WhiteBoard](https://github.com/SHSIDWhiteBoard/WhiteBoard): desktop app and Windows/macOS installers.
- [WhiteBoard-extension](https://github.com/SHSIDWhiteBoard/WhiteBoard-extension): this Chrome extension.

## Install

1. Download `WhiteBoard-extension-0.1.0-beta.1.zip` from the
   [Beta 1 release](https://github.com/SHSIDWhiteBoard/WhiteBoard-extension/releases/tag/v0.1.0-beta.1).
2. Extract the ZIP into a permanent folder.
3. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge, and enable
   **Developer mode**.
4. Choose **Load unpacked**, then select the extracted folder containing `manifest.json`.
5. Visit <https://shs.blackboardchina.cn>, sign in normally, and refresh any existing
   Blackboard tab. The release supports this exact school origin.

To build from source, install Python 3.10 or newer and run
`python tools/build_extension.py`. Load `dist/WhiteBoard-extension`; the builder
also creates `dist/WhiteBoard-extension.zip`.

For updates, replace the files in the same installed folder, click **Reload** on
its extension card, and refresh Blackboard. Keep the folder path and extension
installation unchanged to retain local settings and cached data. GitHub beta ZIPs
do not update automatically. Removing the extension deletes its local data.
See the [changelog](docs/releases/CHANGELOG.md) for this beta's features and fixes.

Read the [installation and privacy guide](docs/chrome-extension.md) for supported
features, account storage, refresh behavior and current limitations.

## Test

Python and Node.js 22 or newer are used for development:

```sh
python tools/test.py
python -m pip install -r requirements-test.txt
python -m playwright install chromium
python tools/verify_extension.py
```

The first command builds the extension, checks the output allowlist, and runs
JavaScript regression tests. The browser test uses disposable profiles and
synthetic school responses. It does not access your school account.
GitHub Actions runs both checks and stores a load-unpacked ZIP as a build artifact.

To target a different school:

```sh
python tools/build_extension.py --origin https://your-school.example --output dist/School-extension
```

Only that exact HTTPS origin receives extension access. Blackboard installations
differ; a different origin may need additional parsing and route support.

## Repository layout

- `extension/`: manifest, content scripts, background worker and UI adapter.
- `static/`: the interface assets owned by this repository.
- `tools/`: standalone builder and synthetic/opt-in live verification.
- `tests/`: extension boundary and interface regressions.
- `docs/`: installation, features and privacy documentation.

See [source provenance](UPSTREAM.md) for the extraction revision. The desktop app
and its native installers are maintained separately.

<!-- BEGIN DIRECTORY GUIDE -->
## Directory guide

Standalone WhiteBoard Chrome extension, shared interface, tests, and build tools.

These guides describe maintained Git files. Generated builds, environments, caches, private credentials, and opaque design-bundle internals are excluded. See [maintenance rules](docs/development/release-tips.md) for maintenance instructions.

| Entry | Purpose |
| --- | --- |
| [.github/](.github/README.md) | GitHub automation configuration. |
| [docs/](docs/README.md) | Extension installation, privacy, and development documentation. |
| [extension/](extension/README.md) | Manifest V3 scripts, browser crawler, storage worker, and interface adapter. |
| [static/](static/README.md) | Dashboard interface assets bundled with the extension. |
| [tests/](tests/README.md) | Synthetic JavaScript regression checks for extension behavior and interface state. |
| [tools/](tools/README.md) | Extension building, regression checks, browser verification, and directory documentation. |
| [.gitattributes](.gitattributes) | Git attributes controlling text handling and line endings. |
| [.gitignore](.gitignore) | Excludes local credentials, generated output, environments, and caches from Git. |
| [AGENTS.md](AGENTS.md) | Repository housekeeping and persistent instructions for coding agents. |
| [README.md](README.md) | Directory purpose, maintained-entry inventory, and usage instructions. |
| [requirements-test.txt](requirements-test.txt) | Dependencies for synthetic browser verification. |
| [UPSTREAM.md](UPSTREAM.md) | Source provenance and extraction revision. |
<!-- END DIRECTORY GUIDE -->
