# WhiteBoard Chrome extension

WhiteBoard brings your courses, assignments, grades, calendar and searchable
course files into Blackboard using your existing Chrome sign-in.

This is the standalone **0.1.0 development preview**. It is loaded unpacked and
is not yet published on the Chrome Web Store. Submissions, tests and downloads
continue to use Blackboard's native pages.

## WhiteBoard projects

Both projects are maintained under [SHSIDWhiteBoard](https://github.com/SHSIDWhiteBoard):

- [WhiteBoard](https://github.com/SHSIDWhiteBoard/WhiteBoard): desktop app and Windows/macOS installers.
- [WhiteBoard-extension](https://github.com/SHSIDWhiteBoard/WhiteBoard-extension): this Chrome extension.

## Install

1. Install Python 3.10 or newer and run `python tools/build_extension.py`.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Choose **Load unpacked**, then select `dist/WhiteBoard-extension`.
4. Visit your school's Blackboard site and sign in normally. The default build
   targets `https://shs.blackboardchina.cn`.

The builder also creates `dist/WhiteBoard-extension.zip`. Extract it before
loading it into Chrome. Keep the unpacked folder in a permanent location.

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
