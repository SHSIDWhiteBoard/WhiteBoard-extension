"""Opt-in, read-only timing check of the unpacked extension on Blackboard.

Use a disposable browser profile. Report only timings, counts and status codes.
Never save cookies, course content, page dumps or credentials in test artifacts.
"""
import argparse
from collections import Counter
import json
from pathlib import Path
import tempfile
import time
from urllib.parse import urlsplit
from playwright.sync_api import TimeoutError as PlaywrightTimeout, sync_playwright
from build_extension import build
from verify_extension import chromium_args

SCHOOL = 'https://shs.blackboardchina.cn'
UI = '#whiteboard-extension-root > iframe'
READS = {'GET', 'HEAD', 'OPTIONS'}


def sign_in(page, args):
    origin = args.origin
    print('Opening the native login page.', flush=True)
    page.goto(origin+'/webapps/login/', wait_until='domcontentloaded', timeout=60000)
    if not page.url.startswith(origin+'/'):
        raise RuntimeError('Unexpected login origin')
    consent = page.get_by_role('button', name='Agree and Continue', exact=False)
    if consent.count():
        consent.first.click()
    password = page.locator('input#password, input[name="password"]').first
    username = page.locator('input#user_id, input[name="username"]').first
    password.wait_for()
    if (not page.url.startswith(origin+'/') or
            not password.evaluate("e => e.form && e.form.method === 'post' && new URL(e.form.action, location.href).origin === location.origin") or
            not username.evaluate("e => e.form && e.form === document.querySelector('input#password, input[name=password]').form")):
        raise RuntimeError('Unexpected login form')
    credentials = [s.strip() for s in args.credentials.read_text('utf-8-sig').splitlines() if s.strip()]
    if len(credentials) != 2:
        raise RuntimeError('Expected a two-line credentials file')
    username.fill(credentials[0])
    password.fill(credentials[1])
    credentials.clear()
    # Allow just the normal login form submission. All extension reads and
    # native page requests after authentication must be read-only.
    submitted = False

    def guard(route):
        nonlocal submitted
        request = route.request
        if request.method in READS:
            route.continue_()
        elif (not submitted and request.method == 'POST' and request.is_navigation_request()
              and request.frame == page.main_frame and request.url.startswith(origin+'/webapps/login')):
            submitted = True
            route.continue_()
        else:
            route.abort()

    # Intercept the test page and its children, including the isolated content
    # script. Context-wide interception also pauses MV3 worker startup.
    page.route('**/*', guard)
    page.context.on('page', lambda other: other.route('**/*', guard))
    start = time.monotonic()
    print('Waiting for the native login redirect.', flush=True)
    with page.expect_navigation(wait_until='domcontentloaded', timeout=60000):
        password.press('Enter')
    if not submitted or not page.url.startswith(origin+'/') or password.count():
        raise RuntimeError('Could not verify sign-in')
    # Never redirect the test to the portal. A successful second navigation
    # would hide an extension that failed to start where Blackboard landed.
    path = urlsplit(page.url).path
    landing = next((prefix for prefix in ('/webapps/portal/', '/ultra', '/webapps/blackboard/')
                    if path.startswith(prefix)), 'root' if path == '/' else 'other')
    print('Login landing category', landing, flush=True)
    return start


def measure(page, start, label, timeout, links_only=False):
    ui = page.frame_locator(UI)
    print(label, 'waiting for dashboard after', round(time.monotonic()-start, 3), 'seconds', flush=True)
    for milestone, locator, target in (
        ('toolbar', page.locator('#whiteboard-extension-root'), 'visible'),
        ('extension frame', page.locator(UI), 'attached'),
        ('dashboard shell', ui.locator('#shell'), 'visible'),
    ):
        try:
            locator.wait_for(state=target, timeout=max(1000, (timeout-time.monotonic()+start)*1000))
        except PlaywrightTimeout:
            raise RuntimeError(f'{label} timed out waiting for the {milestone}') from None
        print(label, milestone, target, 'after', round(time.monotonic()-start, 3), 'seconds', flush=True)
    frame = page.locator(UI).element_handle().content_frame()
    if not frame or not frame.url.startswith('chrome-extension://'):
        raise RuntimeError('WhiteBoard dashboard frame is missing')
    # Browser performance.timeOrigin and the host clock use the same epoch.
    # Keep the external polling measurements as a separate upper bound.
    started_at = time.time() - (time.monotonic()-start)
    observed = {}
    previous = None
    links_at_check = None
    if not links_only:
        # Observe the dashboard's first checked frame in the browser, before
        # the next Python poll. Private URLs never leave this temporary page.
        links_at_check = frame.evaluate_handle("""() => {
            const read = () => JSON.stringify([
                ...state.content_nodes.map(n => JSON.stringify([n.id,n.url])),
                ...state.assignments.map(a => JSON.stringify([a.id,a.url,(a.attachments||[]).map(f=>f.url).sort()])),
            ].sort());
            let initial;
            const observer = new PerformanceObserver(list => {
                if (!list.getEntriesByName('whiteboard-checked').length) return;
                observer.disconnect();
                initial = read();
            });
            observer.observe({type:'mark', buffered:true});
            return () => initial !== undefined && read() === initial;
        }""")
    checked_counts = None
    last_report = 0
    while time.monotonic()-start < timeout:
        data = frame.evaluate("""() => {
            const j = state.job || {};
            const nav = performance.getEntriesByType('navigation')[0];
            const marks = performance.getEntriesByType('mark').filter(m=>m.name.startsWith('whiteboard-'));
            const frames = Object.fromEntries(marks.map(m=>[m.name.slice('whiteboard-'.length),
                (performance.timeOrigin+m.startTime)/1000]));
            return {started: !!j.id, busy: !!(j.busy || loading), error: !!(jobError || j.error),
                courses: state.courses.length, assignments: state.assignments.length, graded: state.graded.length,
                assignment_urls: state.assignments.filter(a=>a.url).length,
                grade_page_fallbacks: state.assignments.filter(a=>a.url?.includes('/myGrades?')).length,
                assignment_wrappers: state.assignments.filter(a=>a.url?.includes('/displayIndividualContent?')).length,
                missing_file_urls: state.content_nodes.filter(n=>n.kind==='file' && !n.url).length,
                assignment_files: state.assignments.reduce((count,a)=>count+(a.attachments?.length||0),0),
                links: state.content_nodes.length, files: state.content_nodes.filter(n=>n.kind==='file' && n.url).length,
                pending: state.calendar.filter(e=>e.classification_pending).length,
                indexed: state.files_indexed, incomplete: state.content_health.courses.length,
                denied_folders: state.content_health.courses.reduce((sum,c)=>sum+
                    c.failures.filter(f=>f.scope==='folder' && f.status===403).length,0),
                grade_warning: !!state.errors.grades, calendar_warning: !!state.errors.calendar,
                stage: j.stage, timings: j.timings, checked: !!j.links_checked, metrics: j.metrics, saves: j.writes || 0,
                dashboard_dom_seconds: nav && +(nav.domInteractive/1000).toFixed(3),
                frames, stats: state.content_health.stats};
        }""")
        elapsed = round(time.monotonic()-start, 3)
        data['frames'] = {name: round(value-started_at, 3) for name, value in data['frames'].items()}
        for key, ready in [('dashboard', True), ('assignments', data['assignments']),
                           ('files', data['files']), ('checked', data['checked'])]:
            if ready:
                observed.setdefault(key, elapsed)
        if data['error']:
            raise RuntimeError('Dashboard reported an error')
        if data['checked'] and checked_counts is None:
            checked_counts = {k: data[k] for k in ('assignments', 'assignment_urls', 'files', 'missing_file_urls')}
            print(label, 'link check visible after', elapsed, 'seconds,',
                  data['assignment_urls'], 'assignment URLs,', data['files'], 'files,',
                  data['grade_page_fallbacks'], 'grade-page fallbacks,',
                  data['denied_folders'], 'denied folders', flush=True)
        if data['started'] and (not data['busy'] or (links_only and data['checked'])) and 'checked' in data['frames']:
            break
        if previous != observed or elapsed-last_report >= 20:
            print(label, 'seconds', elapsed, data['stage'], data['courses'], 'courses',
                  data['links'], 'entries', (data.get('metrics') or {}).get('requests', 0), 'requests', flush=True)
            previous = observed.copy()
            last_report = elapsed
        page.wait_for_timeout(150)
    else:
        raise RuntimeError('Refresh exceeded the time limit')
    print(label, 'observed seconds', json.dumps(observed), 'links only' if links_only else 'total', elapsed, flush=True)
    print(label, 'first dashboard frames in seconds', json.dumps(data['frames']), flush=True)
    protocol = page.evaluate("performance.getEntriesByType('navigation')[0]?.nextHopProtocol")
    print(label, 'portal protocol', protocol if protocol in ('h2', 'h3', 'http/1.1') else 'unknown', flush=True)
    print(label, 'refresh', json.dumps(data), flush=True)
    if (not data['checked'] or not checked_counts or not all(data[k] for k in ('courses','assignments','files'))
            or (not links_only and (not data['indexed'] or not data['graded']))
            or checked_counts['assignment_urls'] != checked_counts['assignments'] or checked_counts['missing_file_urls']
            or any(data[k] != value for k,value in checked_counts.items())
            or not frame.evaluate('state.assignments.filter(a=>a.auto_completed).every(a=>a.finished)')):
        raise RuntimeError('Missing dashboard results')
    if links_at_check:
        unchanged = links_at_check.evaluate('unchanged => unchanged()')
        links_at_check.dispose()
        if not unchanged:
            raise RuntimeError('Visible destinations changed after link checks were marked complete')
        print(label, 'all visible destinations matched at background completion.', flush=True)
    return frame


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--live', action='store_true', required=True)
    parser.add_argument('--credentials', type=Path, required=True)
    parser.add_argument('--origin', default=SCHOOL)
    parser.add_argument('--timeout', type=int, default=480, help='Seconds per refresh, including page startup')
    parser.add_argument('--warm', action='store_true', help='Also time a new page load with the same verified account cache')
    parser.add_argument('--low-memory', action='store_true', help='Use Chromium and V8 memory-saving modes')
    parser.add_argument('--links-only', action='store_true', help='Stop at visible links and skip the remaining size probes')
    args = parser.parse_args()
    args.origin = args.origin.rstrip('/')
    with tempfile.TemporaryDirectory(prefix='whiteboard-extension-live-', ignore_cleanup_errors=True) as directory:
        base = Path(directory)
        extension = build(base/'extension', args.origin)
        with sync_playwright() as p:
            installed_at = time.monotonic()
            # Playwright creates and cleans up a fresh temporary user data
            # directory. It is separate from the extension's build directory.
            ctx = p.chromium.launch_persistent_context('', channel='chromium', headless=True,
                args=chromium_args(extension,args.low_memory))
            try:
                page = ctx.pages[0] if ctx.pages else ctx.new_page()
                # Wait for installation, but do not start or inspect the
                # worker manually. Test the same startup path as a user.
                print('Waiting for unpacked extension installation.', flush=True)
                worker = (ctx.service_workers or [ctx.wait_for_event('serviceworker', timeout=args.timeout*1000)])[0]
                if not worker.url.startswith('chrome-extension://'):
                    raise RuntimeError('The extension worker did not start')
                print('Temporary browser and installation seconds', round(time.monotonic()-installed_at, 3), flush=True)
                counts = Counter()

                def response(res):
                    if res.url.startswith(args.origin+'/') and ('/learn/api/' in res.url or 'myGrades' in res.url):
                        counts[res.status] += 1

                ctx.on('response', response)
                start = sign_in(page, args)
                print('Authenticated using a temporary browser profile.', flush=True)
                frame = measure(page, start, 'first login', args.timeout, args.links_only)
                print('HTTP status counts', dict(counts), flush=True)
                if args.warm:
                    if args.links_only:
                        # Mirror leaving shortly after the links appear. Give
                        # the owner time to finish its verified checkpoint.
                        frame.evaluate("api('/api/cancel')")
                        frame.wait_for_function("async () => !(await api('/api/progress')).busy", timeout=args.timeout*1000)
                    counts.clear()
                    start = time.monotonic()
                    page.reload(wait_until='domcontentloaded', timeout=60000)
                    frame = measure(page, start, 'return visit', args.timeout, args.links_only)
                    print('HTTP status counts', dict(counts), flush=True)
                if args.links_only:
                    print('Live school link checks passed. Background work was not timed.', flush=True)
                    return
                for route in ['/assignments', '/calendar', '/grades', '/contents', '/settings']:
                    frame.locator('nav [data-go="'+route+'"]').click()
                    frame.wait_for_function("path => route === path && !!document.querySelector('#page-body')?.innerText.trim()", arg=route)
                    if route == '/grades':
                        frame.locator('.grade-course-link').first.wait_for()
                print('Live school extension navigation and refresh passed.', flush=True)
            finally:
                ctx.close()


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        # Playwright's diagnostics can include URLs, HTML or form contents.
        print('Verification stopped.', type(exc).__name__, str(exc) if type(exc) is RuntimeError else '', flush=True)
        raise SystemExit(1) from None
