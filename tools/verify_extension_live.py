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
from playwright.sync_api import sync_playwright
from build_extension import build

SCHOOL = 'https://shs.blackboardchina.cn'
UI = '#whiteboard-extension-root iframe'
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
    # Use the actual login landing if supported. A second navigation while
    # crawling discards the first session and makes the timing misleading.
    path = urlsplit(page.url).path
    supported = (path in ('/', '/ultra', '/ultra/', '/ultra/course', '/ultra/calendar',
                          '/webapps/blackboard/content/listContent.jsp', '/webapps/blackboard/execute/launcher',
                          '/webapps/blackboard/execute/modulepage/view') or
                 path.startswith(('/webapps/portal/', '/ultra/stream')))
    if not supported:
        page.goto(origin+'/webapps/portal/execute/tabs/tabAction?tab_tab_group_id=_1_1',
                  wait_until='domcontentloaded', timeout=60000)
    return start


def measure(page, start, label, timeout):
    ui = page.frame_locator(UI)
    print(label, 'waiting for dashboard after', round(time.monotonic()-start, 3), 'seconds', flush=True)
    page.locator(UI).first.wait_for(state='attached', timeout=timeout*1000)
    print(label, 'extension frame attached after', round(time.monotonic()-start, 3), 'seconds', flush=True)
    ui.locator('#shell').wait_for(timeout=max(1000, (timeout-time.monotonic()+start)*1000))
    frame = next(f for f in page.frames if f.url.startswith('chrome-extension://'))
    observed = {}
    previous = None
    last_report = 0
    while time.monotonic()-start < timeout:
        data = frame.evaluate("""() => {
            const j = state.job || {};
            return {started: !!j.id, busy: !!(j.busy || loading), error: !!(jobError || j.error),
                courses: state.courses.length, assignments: state.assignments.length, graded: state.graded.length,
                assignment_urls: state.assignments.filter(a=>a.url).length,
                grade_page_fallbacks: state.assignments.filter(a=>a.url?.includes('/myGrades?')).length,
                assignment_files: state.assignments.reduce((count,a)=>count+(a.attachments?.length||0),0),
                links: state.content_nodes.length, files: state.content_nodes.filter(n=>n.kind==='file' && n.url).length,
                pending: state.calendar.filter(e=>e.classification_pending).length,
                indexed: state.files_indexed, incomplete: state.content_health.courses.length,
                grade_warning: !!state.errors.grades, calendar_warning: !!state.errors.calendar,
                stage: j.stage, timings: j.timings, checked: !!j.links_checked, metrics: j.metrics,
                stats: state.content_health.stats};
        }""")
        elapsed = round(time.monotonic()-start, 3)
        for key, ready in [('dashboard', True), ('assignments', data['assignments']),
                           ('files', data['files']), ('checked', data['checked'])]:
            if ready:
                observed.setdefault(key, elapsed)
        if data['error']:
            raise RuntimeError('Dashboard reported an error')
        if data['started'] and not data['busy']:
            break
        if previous != observed or elapsed-last_report >= 20:
            print(label, 'seconds', elapsed, data['stage'], data['courses'], 'courses',
                  data['links'], 'entries', (data.get('metrics') or {}).get('requests', 0), 'requests', flush=True)
            previous = observed.copy()
            last_report = elapsed
        page.wait_for_timeout(150)
    else:
        raise RuntimeError('Refresh exceeded the time limit')
    print(label, 'observed seconds', json.dumps(observed), 'total', elapsed, flush=True)
    print(label, 'refresh', json.dumps(data), flush=True)
    if (not data['checked'] or not data['indexed'] or not all(data[k] for k in ('courses','assignments','files','graded'))
            or not frame.evaluate('state.assignments.filter(a=>a.auto_completed).every(a=>a.finished)')):
        raise RuntimeError('Missing dashboard results')
    return frame


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--live', action='store_true', required=True)
    parser.add_argument('--credentials', type=Path, required=True)
    parser.add_argument('--origin', default=SCHOOL)
    parser.add_argument('--timeout', type=int, default=480, help='Seconds per refresh, including page startup')
    parser.add_argument('--warm', action='store_true', help='Also time a new page load with the same verified account cache')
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
                args=['--disable-gpu',f'--disable-extensions-except={extension}', f'--load-extension={extension}'])
            try:
                page = ctx.pages[0] if ctx.pages else ctx.new_page()
                # Finish installing the unpacked extension before native login.
                # No school navigation, cache lookup or prefetch happens here.
                print('Waiting for unpacked extension installation.', flush=True)
                worker = (ctx.service_workers or [ctx.wait_for_event('serviceworker', timeout=args.timeout*1000)])[0]
                if (not worker.url.startswith('chrome-extension://') or
                        not worker.evaluate("typeof dispatch === 'function'")):
                    raise RuntimeError('The extension worker did not start')
                print('Temporary browser and installation seconds', round(time.monotonic()-installed_at, 3), flush=True)
                counts = Counter()

                def response(res):
                    if res.url.startswith(args.origin+'/') and ('/learn/api/' in res.url or 'myGrades' in res.url):
                        counts[res.status] += 1

                ctx.on('response', response)
                start = sign_in(page, args)
                print('Authenticated using a temporary browser profile.', flush=True)
                frame = measure(page, start, 'first login', args.timeout)
                print('HTTP status counts', dict(counts), flush=True)
                if args.warm:
                    counts.clear()
                    start = time.monotonic()
                    page.reload(wait_until='domcontentloaded', timeout=60000)
                    frame = measure(page, start, 'return visit', args.timeout)
                    print('HTTP status counts', dict(counts), flush=True)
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
