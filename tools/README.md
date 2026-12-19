# tools

<!-- BEGIN DIRECTORY GUIDE -->
## Directory guide

Extension building, regression checks, browser verification, and directory documentation.

These guides describe maintained Git files. Generated builds, environments, caches, private credentials, and opaque design-bundle internals are excluded. See [maintenance rules](../docs/development/release-tips.md) for maintenance instructions.

| Entry | Purpose |
| --- | --- |
| [build_extension.py](build_extension.py) | Builds an allowlisted unpacked Chrome extension and ZIP from the extension source and shared frontend. |
| [README.md](README.md) | Directory purpose, maintained-entry inventory, and usage instructions. |
| [test.py](test.py) | Builds the extension and runs synthetic regressions and directory-guide checks. |
| [update_directory_docs.py](update_directory_docs.py) | Regenerates or checks directory guides using the maintained Git file inventory. |
| [verify_extension.py](verify_extension.py) | Runs the actual MV3 extension in disposable Chromium against synthetic school responses. |
| [verify_extension_live.py](verify_extension_live.py) | Opt-in, read-only school login and return-visit timing checks in a temporary browser profile with aggregate results only. |
<!-- END DIRECTORY GUIDE -->
