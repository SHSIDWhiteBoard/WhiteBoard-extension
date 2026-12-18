# Changelog

## 0.1.0-beta.2 — 18 December 2026

Changes since 0.1.0 Beta 1.

### New features

- Search Contents by relevance across file names, courses, folder paths,
  descriptions, and supported cached text. Combine words from different fields,
  use quoted phrases, and find longer words with partial matches or small typos.
- Match English and Chinese course terms through an editable synonym dictionary,
  now expanded with aliases such as MAA, Calculus, Statistics, APWH, ESS, and PE.
- Read notification change summaries, previous and current folder paths, and
  line-by-line text comparisons. Open the changed item or its saved folder
  directly in Contents without marking the notification as read.
- Delete individual notifications and their saved comparisons. Notifications
  and comparisons expire automatically after seven days, including unread ones.
- Open Blackboard course and folder pages directly from Contents, and find links
  embedded in folder descriptions as child files with checked sizes.

### Bugfixes

- Show event timing on event cards instead of assignment-style deadlines.
- Prevent stale browser tabs from restoring deleted notifications.
- When a notification's item has disappeared, navigate to its nearest available
  saved folder or course root.

### Other changes

- Browser version is now `0.1.0.2`, displayed as `0.1.0-beta.2`.
- Search ranks the local snapshot without sending queries or clicks to an external
  service. It does not analyze PDF or Office file bodies.
- This remains an unpacked Chrome/Edge beta for `https://shs.blackboardchina.cn`.
  Updates are manual; browser-store publication and macOS validation are not included.
- Keep the installed folder path when updating to retain local preferences and
  cached data. Removing the extension deletes its local data.
- Validated on Windows with build/regression checks and the full synthetic browser
  suite in Playwright Chromium and Microsoft Edge using disposable profiles.

## 0.1.0-beta.1 — 8 December 2026

First packaged GitHub beta of the standalone WhiteBoard Chrome / Edge extension.
The fixes below describe improvements since the initial standalone development
preview; there is no earlier extension GitHub release.

### New features

- Open WhiteBoard inside Blackboard using your existing browser sign-in, with
  assignments, calendar, grades, course files, and locally saved preferences.
- Browse compact upcoming and completed assignment lists with combined search,
  sorting, deadline colors, formatted instructions, and direct Blackboard links.
- See all grades in one sortable, searchable table, with animated course-average
  bars, compact scores, and feedback. Course averages are unweighted estimates.
- Search and filter course files in Folder or Columns views, with file sizes,
  100-item pages, and navigation controls above the list.
- See added, updated, and removed course materials on Home between visits.
  Notifications follow your course filters, retain unread dots until acknowledged,
  and preserve their read state across reloads; acknowledge one or all visible notices.
- Use course search when creating filters, custom colors, and a calendar that opens
  in month view by default.
- Open linked pages beside WhiteBoard and return to it when closing the active
  linked tab, unless you moved that tab.
- Refresh incrementally, cancel or retry failed requests, and keep cached material
  available while refresh runs. Browser tabs share refresh ownership per account.

### Bugfixes

- Exclude courses with no new available material for a year and mark assignments
  more than a year overdue as done locally, without changing school records.
- Recognize Blackboard calendar events and assignments more reliably, and recover
  grades per course while treating empty grade pages as valid results.
- Keep confirmation dialogs visible above the dashboard and retain course grade
  values across refreshes and navigation.
- Show folder paths and specific fetch errors, preserve previously loaded material
  when requests fail, and avoid treating incomplete inventories as removals.
- Stop displaying empty assignment instructions as loading after the crawl finishes.
- Open known assignments directly instead of their wrapper pages, and preserve
  supported description formatting while filtering unsafe embedded content.
- Restore saved legacy Tree preferences to the supported Folder view, and improve
  search placement, parent-folder navigation, and assignment Back controls.

### Other changes

- Distribute one Manifest V3 ZIP for unpacked installation in Chrome and Edge,
  with numeric version `0.1.0.1` and readable version `0.1.0-beta.1`.
- This is a prerelease for beta testing, not a browser-store publication. Updates
  are manual, and the packaged build targets only `https://shs.blackboardchina.cn`.
- Data stays in the local browser profile; the extension has no analytics backend
  and does not copy passwords or cookies into extension storage. Local data is
  not encrypted; removing the extension deletes its saved data.
- Submissions, tests, discussions, and downloads use Blackboard's native pages.
  Google Calendar sync, course announcements/totals, and batch downloads are not
  included. Safari is unsupported, and macOS browser behavior is not yet validated.
- Add maintained directory guides, regression checks, and synthetic browser checks
  without including school credentials or coursework in the release package.
- Validated on Windows with the regression/build checks and the full synthetic
  browser suite in Playwright Chromium and installed Microsoft Edge, using
  disposable profiles. This does not establish compatibility with every school
  configuration or macOS browsers.
