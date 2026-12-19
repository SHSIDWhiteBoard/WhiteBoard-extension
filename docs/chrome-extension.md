# WhiteBoard for Blackboard — Chrome / Edge extension beta

The extension puts WhiteBoard's dashboard directly over Blackboard's browsing
pages. You sign in on Blackboard as usual, in your existing Chrome or Edge profile.
There is no separate WhiteBoard login, desktop helper, or password store.

## Install locally

1. Build with `python tools/build_extension.py` from this repository, or extract
   the release ZIP `WhiteBoard-extension-0.1.0-beta.2.zip` into a permanent folder.
2. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge and turn on **Developer mode**.
3. Click **Load unpacked** and select **`dist/WhiteBoard-extension`** (or the
   extracted folder containing `manifest.json`). Do not select the source
   `extension/` directory; the build adds the shared interface to it.
4. Visit <https://shs.blackboardchina.cn>, sign in normally, and open the school
   home page. WhiteBoard appears automatically. Refresh an already-open school
   tab after installing the extension.

Pin **WhiteBoard for Blackboard** in your browser's extensions menu for a toolbar
shortcut. The toolbar button opens the dashboard from other pages.

This is an unpacked GitHub beta, not a Chrome Web Store or Edge Add-ons release. Keep
the extracted folder where it is after loading it. The extension uses browser
JavaScript and does not require Windows or Apple silicon desktop installers.
Chrome and Edge on macOS have not yet been tested; Safari extensions need a separate port.

## Updating a beta

Replace the files in the same installed folder with the new release's extracted
files, use **Reload** on its card in the browser's extensions page, then refresh
Blackboard. Keep the installation and folder path to retain local data. Removing
the extension deletes that data. GitHub ZIP releases do not update automatically.
The numeric browser version for Beta 2 is `0.1.0.2`; its display version and GitHub
tag are `0.1.0-beta.2` and `v0.1.0-beta.2`. Later releases must increase the numeric
version as well as changing their readable beta label.

## What works

- Dashboard with separate assignment and event lists; native assignment links.
- Assignment instructions and embedded resources when supplied by course content.
- Calendar list/grid views with week/month controls.
- Grades grouped and sorted by course, name or deadline, with Blackboard links.
- Searchable course contents, folders, selected items, Back navigation, sorting,
  course filters, double-click to open, and verified file sizes.
- Course colors, deadline colors, custom course filters and display preferences.
- Local incremental caching, refresh/cancel, full refresh and retry failed courses.
  Existing links remain browsable while refreshed courses and sizes arrive.
- One active crawl per account across tabs, with batched local checkpoints.

Home shows **Notifications** between the upcoming work and grades. The feed lists
added, updated and removed course content compared with the saved data from your
previous visit. Open an added or updated item to view it in Blackboard. The feed
always follows your active course and activity filters, even when **Hide filtered
assignments** is off. Your first load (including after clearing cached data)
establishes the starting snapshot without notifications. A red dot on Home and
the Notifications heading indicates unread notices in the current filter.
Only **Acknowledge** marks a notice as read; opening it or revisiting Home does
not. **Acknowledge all** marks all notices in the current filter as read.
Acknowledged notices stay visible across reloads. WhiteBoard automatically
deletes notices and their saved comparisons once they are more than seven days
old, including unread notices and those hidden by filters. The week starts when
WhiteBoard detects the change. For older notices without a detection time,
WhiteBoard uses the account's last saved time. Cleanup runs when WhiteBoard
opens and during use. **Delete** removes one notice and its saved comparison
immediately. The Blackboard item stays intact. WhiteBoard keeps the notice ID
and detection time until normal expiry to prevent other tabs from restoring it.
Later edits produce new unread notices. Each notice summarizes the change.
**Open in Contents** opens a folder or highlights the item in its current
folder without marking the notice as read. If the item is gone, WhiteBoard
opens the closest saved folder it can find or the course root.
**See details** shows the paths before and after the change, along with
the saved text. Green lines were added, red lines were removed and unshaded
lines stayed the same. Viewing details leaves the notice unread. Earlier
notifications may have only one saved version or a folder ID.

Each refresh compares items with the last version WhiteBoard observed.
Failed requests are not removals, and
missing items appear as removed only after two complete checks confirm it.

The **Original Blackboard** button at the top restores the original page. This
choice lasts for that tab during the browser session. Click **Open WhiteBoard**
to return. The Settings sign-out control returns to Original Blackboard; use
Blackboard's own sign-out button to end your school session.

## Search in Contents

Search starts in **Relevance** order. Try `math IA paper` to find `Paper.pdf`
inside a Mathematics course's **Internal Assessment** folder. The words can
come from different fields. Matching all terms gets a bonus, and partial
matches still appear. Put a phrase in double quotes, such as `"final paper"`,
to require those words together in that order. Use **Sort by** for name,
course, upload date or file type. Clearing the search restores the browsing
order. Folder, course and selected-item filters still apply.

The local BM25F ranking gives more weight to names and course context than
descriptions and cached file text. It accounts for term frequency, field
length, uncommon words, exact file names and upload recency. Short forms
such as IA match whole words. Longer words support partial matches and
single-letter typos. Chinese words are segmented by the browser.

Search uses the current local snapshot, including supported small text files
already saved for change comparisons. It does not download additional files,
analyze PDF or Office file bodies, log queries or clicks, or send search terms
to a server. The index is in memory and is rebuilt as the dashboard updates.

### Editing the synonym dictionary

Edit [static/search-synonyms.js](../static/search-synonyms.js) in the extension
source. Each row is a group of equivalent words or phrases. For example, to
include another abbreviation, extend the existing row to read
`["IA", "internal assessment", "内部评估", "內部評估", "内评", "school IA"],`.
Keep one group per concept and use unique aliases. Save as UTF-8, run
`python tools/build_extension.py`, reload WhiteBoard on `chrome://extensions`
and refresh the Blackboard tab. Use the same `--output` directory as the
unpacked copy you loaded, if different from the default.

For a temporary test, edit `ui/search-synonyms.js` in the loaded unpacked
folder and reload. The next build replaces that copy. Keep personal or
school-specific information out of shared dictionaries and build artifacts.

## Native workflows and preview limits

WhiteBoard automatically covers home/portal and supported course-content browsing
routes. Login, submissions, tests, discussions, native grades pages and file
downloads remain on Blackboard's original interface. Opening a resource creates
a native tab with the exact destination, including its query parameters and
fragment. It uses that browser profile's existing school session.

Submitting work, taking tests and changing school records always happens in the
native interface. **Mark done** and **Ignore** only change WhiteBoard's local
view. Assignments whose deadlines are more than one calendar year old are
automatically marked done locally, including previously cached assignments. This
does not submit work on Blackboard. Submission status can be inferred from matching
graded/submitted entries; ungraded attempts are not independently probed in this
preview. Blackboard calendar source types distinguish events from graded work
immediately. Other ambiguous entries say **Checking type** until course content
identifies them or a complete inventory confirms they are events. Course totals
and announcements are not ported yet. Google Calendar sync and folder/batch ZIP
downloads are also not included. Select one file to open it, then save it with
Chrome. The desktop application remains available for these additional features.

## Refresh and privacy

School requests run inside an isolated content script, using the current school
tab's session. Credentials and cookies are never copied to extension storage.
The extension asks for `storage` and access only to the configured school origin;
it does not request browser history or cookie-reading permission and has no
analytics or external backend.

Courses, deadlines, grades, file names, descriptions, URLs, sizes, notification
history, supported text file versions and preferences
are saved in extension-owned IndexedDB, keyed by school origin and verified user
ID. This data is local browser-profile storage, **not an encrypted vault**.
Signing out hides it but retains it for the next verified login. Use **Settings →
Clear cached course data** to remove this account's course data while retaining
preferences. Removing the extension removes its browser storage for all accounts.
Use a personal browser profile rather than sharing one with classmates.

Refresh checks lightweight course and folder inventories first. Courses whose
available material has not changed in one calendar year are excluded before
loading grades, item details, attachments or sizes. Their cached course data and
calendar entries are removed from the dashboard. Visiting an old course does not
make it active. A later refresh brings it back if new material appears. Explicitly
denied folders do not count as available material; missing dates, network failures
and truncated inventories keep a course included until its age can be verified.
Empty courses use their course creation/modification date.

Grades appear as each course finishes loading. Animated course bars show the
total earned points divided by possible points for posted numeric grades.
Pending work and grades without possible points are excluded. These are unweighted
estimates; Blackboard's official totals may use different weighting. Existing
cached numeric grades also populate the bars. Reduced-motion preferences are respected.
A course with only total rows is
a valid empty grade list. Failed grade requests retain that course's saved grades
and do not block other courses. Use **Grades → Retry failed courses** to retry
failed grades without repeating the whole crawl.

For line comparisons, WhiteBoard reads small UTF-8 text files
hosted on the school site, including plain text, Markdown, CSV and common source
files. It saves only complete text up to 64 KiB per file. The first successful
read establishes a baseline. PDFs, Office documents, external files and larger
files have no line comparison. Their notices show available paths and Blackboard
details. Missing sizes use HEAD or a one-byte range request. Known sizes are
reused and unknown sizes are retried after a day.
Files disappear locally only after two complete inventories omit them. A failed,
inaccessible or truncated section retains the previous saved copy and displays
an incomplete-course notice. Expand **Contents → Refresh coverage needs attention**
to see each affected folder path, the failed operation and the reason (including
HTTP status when available). Item-detail and attachment failures include the
item's path. Saved folder names are used when fresh details cannot be read.
Previously cached generic warnings gain these details on the next refresh.
Files without usable revisions or with unverified
attachment metadata still need additional requests. This is inventory comparison,
not a server-provided change feed.

### How the refresh works

A normal refresh checks **every enrollment on every visit**. It gives the
assignment, folder or course you open first priority, followed by your current
course filter, favorites, upcoming assignments and recent courses. No course
has to wait a day or a week to be checked again. Full refresh checks details
again and revisits the individual folders. Retry failed courses limits work to
the sections and grades needing attention.

WhiteBoard verifies the signed-in account before displaying its saved links.
It starts reading the calendar and course lists while the dashboard opens.
New links appear as pages and courses arrive. Opening an assignment with
missing instructions moves its lookup to the front of the waiting requests.
When Blackboard puts links inside the instructions, WhiteBoard checks that
description as part of link discovery. It also checks both the body and the
description of folders and files. Grades, small text comparisons and file
sizes can finish after the links appear.

The crawler uses these sources together.

- A course inventory includes descendants where Blackboard supports recursive
  reads. If a course rejects the recursive listing, WhiteBoard checks its root
  and follows accessible folders. It checks older branches too, since a folder
  timestamp can stay unchanged when a teacher adds a file inside it.
- On a return visit the crawler requests IDs, parent IDs, dates and handler
  information. It also requests changes with `modifiedCompare=greaterOrEqual`
  using the start of the previous successful scan in whole UTC seconds with
  one second of overlap. This covers edits during the earlier refresh and
  edits sharing a timestamp at the boundary. The full set of IDs still catches
  moves, removals and old files newly made visible. Missing or unusable dates
  trigger another detail check. Failed checks keep the previous cutoff.
- A native course listing can provide the download ID for many standalone
  files. WhiteBoard matches the course, item, parent, handler and filename
  before using it. In Classic Blackboard, a folder page can also list several
  assignments' and documents' attachments at once. WhiteBoard reads the
  attachment list in an inert template, separately from links in the body.
  Missing or ambiguous matches fall back to the individual API.
- The first refresh after upgrading an older index checks description fields
  that previous versions omitted. Recovering these links by itself creates
  no notifications. Later visits reuse unchanged, verified records.

All school requests share a queue. It starts with six slots and adjusts
between three and ten based on response times. A server retry pause applies
to the whole queue. The browser can impose its own lower connection limit.
Opening an assignment or course changes the order of waiting work immediately.
Only one tab refreshes an account. Other tabs can forward a priority change
and read the latest saved checkpoint.

WhiteBoard batches completed courses into local saves and sends the dashboard
only the courses whose links changed. Cancel stops waiting and active reads.
Completed checkpoints remain available after a tab closes. An explicit cancel
also attempts to save completed courses when the session and server allow it.
A service-worker restart retains saved data and the active tab's ownership.

**Settings → Last refresh measurements** shows the first links, the time when
link checks finished, the total time, request categories, peak concurrency and
local saves. Times start at the extension refresh. Signing in and browser
startup take additional time. Check **Contents → Refresh coverage needs
attention** for inaccessible folders. A completed check can include a denial.
File-size checks can take considerably longer on a first visit.

### Activity stream and change detection

The [Learn API portal](https://developer.anthology.com/portal/displayApi/Learn)
and [public API specification](https://devportal-docstore.s3.amazonaws.com/learn-swagger.json)
document recursive content queries, timestamp filters and attachment listings.
The specification checked for this implementation did not expose a complete
student content-change feed. On the configured school site, read-only requests
to the activity stream returned HTTP 405 and advertised POST. No stream POST
was sent. WhiteBoard uses the content inventory and timestamp filters for
coverage, including changes that may never appear in a stream. An attachment
whose bytes change without a parent revision may require **Full refresh**.

## Develop and test

```powershell
python tools/build_extension.py
node tests/extension_runtime.cjs
python tools/verify_extension.py
```

After rebuilding, click **Reload** on the extension card in `chrome://extensions`
and reload Blackboard. Inspect the extension iframe through page DevTools; inspect
the background worker through the extension card's **service worker** link.

The browser verifier requires Python Playwright and its Chromium binary. If they
are not installed, run `python -m pip install playwright` and
`python -m playwright install chromium`. It uses a disposable profile and a
synthetic school server; it does not use your normal browser or school account.

An explicit live, read-only test is available:

```powershell
python tools/verify_extension_live.py --live --credentials credentials.txt --warm
```

Its two-line credentials file is ignored by Git. The test allows the native
login form submission in a temporary profile and blocks further writes.
The optional `--warm` flag also reloads the portal using the same account
cache. The tool prints dashboard times from login or navigation alongside
refresh times from the crawler. It reports
aggregate counts rather than coursework or credentials. Do not commit that file
or session data. Build outputs use an explicit file allowlist and contain no
credentials, cookies, caches, Python runtime or desktop OAuth configuration.

To build for another installation, use
`python tools/build_extension.py --origin https://your-school.example --output dist/School-extension`.
The manifest is restricted to that exact HTTPS origin. Blackboard variants may
need additional parsing and route support; changing the origin alone is not a
compatibility guarantee.

## Validation recorded on December 6, 2026

The live school test loaded **42 courses, 157 assignments, 140 graded entries and
3,205 content entries**. Sixteen courses reported incomplete sections; nine file
sizes remained unknown. These counts reflect one account, not a completeness
guarantee. Read access failures are surfaced, not interpreted as deletions.

The actual unpacked extension also passed a synthetic Chromium test covering
HttpOnly session sharing, strict parent-page CSP, navigation/search, sizes,
incremental reuse, edited content, failed-scope retention, two-check removal,
exact native links, Original Blackboard, multi-tab ownership, retry pauses,
cancel/resume, worker and browser restart, account change, and signed-out fallback.
Node regressions cover sender validation, unsafe link rejection and refresh
lifecycle. Live testing did not submit coursework or run a test attempt.
