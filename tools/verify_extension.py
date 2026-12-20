"""Exercise the actual MV3 extension against a synthetic HTTPS Blackboard server.

Requires Playwright Chromium. Uses disposable extension/browser profiles and no
real credentials. No production browser profile or school data is modified.
"""
import argparse
import json
from pathlib import Path
import tempfile
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit, parse_qs
from playwright.sync_api import sync_playwright
from build_extension import build

ROOT=Path(__file__).resolve().parents[1]
ORIGIN='https://school.example'
DASHBOARD='#whiteboard-extension-root > iframe'
STARTUP='#whiteboard-extension-root > div > iframe'

def chromium_args(extension, low_memory):
    """Keep test-only browser settings out of the extension and normal profiles."""
    flags=['--disable-gpu']
    if low_memory:
        flags.extend(['--enable-low-end-device-mode','--js-flags=--optimize-for-size'])
    return flags+[f'--disable-extensions-except={extension}',f'--load-extension={extension}']


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--low-memory', action='store_true', help='Use Chromium and V8 memory-saving modes')
    args=parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='whiteboard-mv3-test-',ignore_cleanup_errors=True) as directory:
        base=Path(directory);extension=build(base/'extension',ORIGIN)
        state={'user':'user-a','revision':'2026-12-01T00:00:00Z','name':'Practice.pdf','missing':False,'deny':False}
        description_html = """<h2>Writing instructions</h2><p>Explain your <strong>reasoning.</strong></p>
            <ol start="2"><li>Read the <em>source</em>.</li><li>Write an answer.<br>Check your work.</li></ol>
            <table><thead><tr><th>Criterion</th><th>Points</th></tr></thead><tbody><tr><td>Evidence</td><td>10</td></tr></tbody></table>
            <blockquote>Use your own words.</blockquote><pre><code>first line
  second line</code></pre>
            <p style="text-align:center;color:rgb(20, 60, 120);position:fixed;inset:0">Centered note</p>
            <a href="/rubric.pdf" onclick="window.descriptionExecuted=true" data-go="/settings" id="refresh" class="overlay">Rubric</a>
            <img src="/diagram.svg" alt="Example diagram" onerror="window.descriptionExecuted=true">
            <script>window.descriptionExecuted=true</script><style>body{display:none}</style>
            <a href="javascript:alert(1)">Unsafe link</a><img src="javascript:alert(1)">
            <iframe src="/embedded"></iframe><form><button data-go="/settings">Injected control</button></form>
            <svg onload="window.descriptionExecuted=true"><a href="javascript:alert(1)">SVG link</a></svg>"""
        folder_html = """<a href="@X@EmbeddedFile.requestUrlStub@X@/bbcswebdav/handout.pdf?week=2&amp;part=1#page=3">Study guide</a>
            <a href="/bbcswebdav/handout.pdf?week=2&amp;part=1#page=3">Same guide</a>
            <a href="/reading"><img src="/thumbnail.png" alt="Reading list"></a>
            <a href="https://library.example/reference">Reference website</a>
            <a href="#top">Top</a><a href="javascript:alert(1)">Invalid</a>"""
        calls=[];errors=[]
        held_identity=[]
        held_script=[]
        held_inventory=[]
        held_attachments=[]
        held_sizes=[]
        state['hold_first_identity']=True
        state['hold_portal_script']=True
        state['hold_sizes']=True
        def fixture(route):
            request=route.request;url=urlsplit(request.url);query=parse_qs(url.query);path=url.path
            calls.append((path,query,request.method))
            if path.startswith('/learn/api/') or 'myGrades' in path:
                assert 'session=fixture' in request.all_headers().get('cookie',''), 'School cookie missing'
            status=200;data=None
            if state.get('hold_sizes') and request.method=='HEAD' and path in ('/bbcswebdav/handout.pdf','/rubric.pdf'):
                held_sizes.append(route)
                return
            if path.endswith('/contents') and state.pop('hold_inventory',False):
                held_inventory.append(route)
                return
            if path.endswith('/contents') and state.pop('throttle',False):
                route.fulfill(status=429,headers={'Retry-After':'3'},content_type='application/json',body='{}');return
            if path.endswith('/users/me'):
                if state.pop('hold_first_identity',False):
                    held_identity.append(route)
                    return
                if state['user'] is None:status=401;data={}
                else:data={'id':state['user'],'userName':'demo','name':{'given':'Test','family':'Student'}}
            elif 'memberships' in path or path.endswith('/courses'):
                data={'results':[{'id':cid,'lastAccessDate':'2026-12-06T00:00:00Z','course':{'id':cid,'name':name,'modifiedDate':'2020-01-01T00:00:00Z'}} for cid,name in [('_10_1','Math'),('_20_1','English'),('_30_1','Old course')]]}
            elif 'calendar' in path:
                data={'results':[{'id':'deadline','courseId':'_10_1','contentId':'_a_1','title':'Essay','startDate':'2027-01-10T10:00:00Z','contentHandler':{'id':'resource/x-bb-assignment'},'url':ORIGIN+'/webapps/blackboard/execute/displayIndividualContent?course_id=_10_1&content_id=_a_1'},
                                 {'itemSourceId':'event','calendarId':'_10_1','title':'Assembly','itemSourceType':'blackboard.data.calendar.CalendarEntry','userCreated':True,'startDate':'2027-01-11T10:00:00Z'},
                                 {'itemSourceId':'old-work','calendarId':'_10_1','title':'Old work','itemSourceType':'blackboard.platform.gradebook2.GradableItem','startDate':'2020-01-10T10:00:00Z'},
                                 {'id':'recent-overdue','courseId':'_10_1','title':'Recent overdue work','type':'assignment','startDate':(datetime.now(timezone.utc)-timedelta(days=2)).isoformat()},
                                 {'id':'untyped','courseId':'_20_1','title':'Class meeting','startDate':'2027-01-11T10:00:00Z'},
                                 {'id':'excluded','courseId':'_30_1','title':'Old course work','type':'assignment','startDate':'2020-01-10T10:00:00Z'}]}
            elif 'myGrades' in path:
                if query.get('course_id')==['_20_1']:
                    route.fulfill(content_type='text/html',body='<div id="grades_wrapper"><div class="itemRow calculatedRow"><div class="gradable">Total</div><span class="grade">-</span></div></div>');return
                if state.get('grade_fail'):
                    route.fulfill(status=500,content_type='text/html',body='<h1>Unavailable</h1>');return
                route.fulfill(content_type='text/html',body='<div class="itemRow"><div class="gradable"><a>Essay</a><a>Assignment</a></div><span class="grade"><span class="hideoff">Grade:</span>8</span><span class="pointsPossible">/ 10</span><div class="feedback">Well explained</div></div>');return
            elif '/_n_1/' in path and path.endswith('/download'):
                body=('Read this\n'+('New example' if state.get('edit') else 'Old example')+'\nKeep this line\n<script>unsafe()</script>').encode()
                if request.headers.get('range')=='bytes=0-0':
                    route.fulfill(status=206,headers={'Content-Type':'text/plain','Content-Range':f'bytes 0-0/{len(body)}'},body=body[:1]);return
                route.fulfill(status=206,headers={'Content-Type':'text/plain','Content-Range':f'bytes 0-{len(body)-1}/{len(body)}'},body=body);return
            elif path.endswith('/download'):
                route.fulfill(status=206,headers={'Content-Type':'application/pdf','Content-Range':'bytes 0-0/2048','Content-Length':'1'},body='x');return
            elif path.endswith('/listContent.jsp') and query.get('includeInActivityTracking')==['false'] and state.get('native_group'):
                route.fulfill(content_type='text/html',body="""<ul id="content_listContainer">
                    <li class="liItem" id="contentListItem:_batch_one"><div class="item"></div>
                    <div class="details"><ul class="attachments"><li>
                    <a href="/bbcswebdav/pid-1-rid-42_1/paper.pdf?download=1&amp;v=2">Paper.pdf</a>
                    <a href="#menu"></a><a href="#more"></a></li></ul></div></li>
                    <li class="liItem" id="contentListItem:_batch_empty"><div class="item"></div>
                    <div class="details"><div class="vtbegenerated">Text only</div></div></li>
                    <li class="liItem" id="contentListItem:_batch_unsafe"><div class="item"></div>
                    <div class="details"><ul class="attachments"><li>
                    <a href="https://unrelated.example/private">Untrusted destination</a></li></ul></div></li>
                    </ul><script>window.fakeFolderExecuted=true</script>""")
                return
            elif state.get('click_probe') and path.endswith('/_10_1/contents/_a_1/attachments'):
                held_attachments.append(route)
                return
            elif state.get('click_probe') and path.endswith('/_10_1/contents/_a_1'):
                data={'id':'_a_1','courseId':'_10_1','title':'Essay','modified':'2026-12-01T00:00:00Z',
                      'body':'<p>Selected instructions</p><a href="/clicked.pdf">Selected file</a>',
                      'description':'<a href="/extra-clicked.pdf">Secondary file</a>'}
            elif path.endswith('/attachments'):
                if state.get('folder_errors') and '/_p_1/' in path:status=403;data={}
                elif '/_n_1/' in path:data={'results':[{'id':'_text_1','fileName':'Example.txt'}]}
                else:data={'results':[] if '/_a_1/' in path else [{'id':'_att_1','fileName':state['name']}]}
            elif path.endswith('/contents/_link_file'):
                data={'id':'_link_file','body':'<a href="/file-body.pdf">File body</a>',
                      'description':{'rawText':'<a href="/file-note.pdf">File note</a>'}}
            elif path.endswith('/contents/_f_1'):
                data={'id':'_f_1','description':{'rawText':folder_html}}
            elif path.endswith('/contents'):
                if '/_30_1/' in path:data={'results':[{'id':'old-folder','title':'Old folder','modified':'2020-01-01T00:00:00Z','hasChildren':True,'contentHandler':{'id':'resource/x-bb-folder'}}]}
                elif state['deny']:status=403;data={}
                else:
                    values=[{'id':'_f_1','title':'Exercises','modified':'2026-12-01T00:00:00Z','hasChildren':True,'contentHandler':{'id':'resource/x-bb-folder'}},
                            {'id':'_a_1','title':'Essay','modified':'2026-12-01T00:00:00Z','contentHandler':{'id':'resource/x-bb-assignment'},'url':ORIGIN+'/webapps/blackboard/execute/displayIndividualContent?course_id='+path.split('/courses/')[1].split('/')[0]+'&content_id=_a_1','body':{'rawText':description_html}}]
                    if '/_10_1/' in path:values[0]['body']={'rawText':folder_html}
                    if state.get('click_probe') and '/_10_1/' in path:values[1]['body']=''
                    if not state['missing']:values.append({'id':'_p_1','parentId':'_f_1','title':state['name'],'modified':state['revision'],'created':'2026-11-01T00:00:00Z','contentHandler':{'id':'resource/x-bb-file'}})
                    if state.get('new_content'):
                        values.append({'id':'_n_1','title':'New reading','modified':'2026-12-04T00:00:00Z' if state.get('edit') else '2026-12-03T00:00:00Z',
                                       'parentId':'_f_1' if state.get('edit') else '', 'contentHandler':{'id':'resource/x-bb-document'},'url':ORIGIN+'/reading',
                                       'body':'<p>Read chapter 1.</p><p>'+('Work in pairs.' if state.get('edit') else 'Work alone.')+'</p><p>Submit on Friday.</p>'})
                    if state.get('link_probe') and '/_10_1/' in path:
                        values[0]['description']='<a href="/extra-folder.pdf">Folder supplement</a>'
                        values[1]['description']='<a href="/extra-assignment.pdf">Assignment supplement</a>'
                        values.append({'id':'_link_file','title':'Primary file','parentId':'_f_1','modified':state['revision'],
                                       'contentHandler':{'id':'resource/x-bb-file'}})
                    if state.get('native_group') and '/_10_1/' in path:
                        values.extend({'id':'_batch_'+suffix,'parentId':'_f_1','title':suffix,
                            'modified':state['revision'],'contentHandler':{'id':'resource/x-bb-document'},
                            'body':'<a href="/embedded.pdf">Extra download</a>'}
                            for suffix in ['one','empty','unsafe','missing'])
                    data={'results':values}
            elif path.endswith('/children'):
                if state.get('folder_errors') and '/_30_1/' not in path:
                    if '/_f_1/' in path:data={'results':[{'id':iid,'title':title,'hasChildren':True,'modified':'2026-12-01T00:00:00Z','contentHandler':{'id':'resource/x-bb-folder'}} for iid,title in [('_week_a','Week <1>'),('_week_b','Week 2')]]}
                    else:status=403 if '/_week_a/' in path else 500;data={}
                else:data={'results':[]};status=403 if state['deny'] or '/_30_1/' in path else 200
            elif path.startswith('/learn/api/'):
                status=404;data={}
            if data is not None:route.fulfill(status=status,content_type='application/json',body=json.dumps(data));return
            if path.endswith('/diagram.svg'):
                route.fulfill(content_type='image/svg+xml',body='<svg xmlns="http://www.w3.org/2000/svg" width="240" height="60"><rect width="240" height="60" fill="#dbeafe"/><text x="20" y="36">Example diagram</text></svg>');return
            if path.endswith('.pdf'):
                route.fulfill(content_type='application/pdf',headers={'Content-Length':'1024'},body='x'*1024);return
            if path=='/portal-startup.js':
                held_script.append(route)
                return
            script=''
            if path.endswith('/tabAction') and state.pop('hold_portal_script',False):
                script='<script src="/portal-startup.js"></script>'
            route.fulfill(content_type='text/html',headers={'Content-Security-Policy':"default-src 'self'; script-src 'self'; frame-src 'self'; style-src 'self' 'unsafe-inline'"},body='<html><body><h1>Original Blackboard</h1><button id="native-submit">Native submission</button>'+script+'</body></html>')
        with sync_playwright() as p:
            def context(*, intercept_worker=False):
                ctx=p.chromium.launch_persistent_context(str(base/'profile'),channel='chromium',headless=True,
                    args=chromium_args(extension,args.low_memory))
                worker=(ctx.service_workers or [ctx.wait_for_event('serviceworker',timeout=90000)])[0]
                assert worker.url.startswith('chrome-extension://')
                # Context-wide routing waits for all workers to start. Use
                # page routing until the first real dashboard is running.
                first=ctx.pages[0]
                if intercept_worker:
                    # Fault injection needs a live worker before navigation.
                    first.goto(worker.url.rsplit('/',1)[0]+'/ui/startup.html')
                    assert worker.evaluate("typeof dispatch === 'function'")
                first.route(ORIGIN+'/**',fixture)
                ctx.add_cookies([{'name':'session','value':'fixture','domain':'school.example','path':'/','httpOnly':True,'secure':True}])
                return ctx
            ctx=context();page=ctx.pages[0];page.on('pageerror',lambda e:errors.append(str(e)))
            page.goto(ORIGIN+'/webapps/login/',wait_until='domcontentloaded')
            assert page.locator('#native-submit').is_visible()
            assert not page.locator('#whiteboard-extension-root').count()
            assert not any(path.startswith('/learn/api/') for path,_,_ in calls)
            page.goto(ORIGIN+'/webapps/portal/execute/tabs/tabAction',wait_until='commit')
            # A slow portal script must not hold the toolbar or the extension
            # renderer behind DOMContentLoaded. Never reveal account data here.
            page.locator(STARTUP).wait_for()
            page.frame_locator(STARTUP).locator('img').wait_for()
            startup_bar=page.frame_locator(STARTUP).get_by_role('progressbar',name='Starting WhiteBoard')
            startup_bar.wait_for()
            assert startup_bar.get_attribute('aria-valuenow') is None
            bar_bounds=startup_bar.bounding_box()
            assert bar_bounds=={'x':0,'y':38,'width':page.viewport_size['width'],'height':4},bar_bounds
            page.emulate_media(reduced_motion='reduce',forced_colors='active')
            assert startup_bar.evaluate("""bar=>{
                const fill=getComputedStyle(bar,'::before');
                return fill.animationName==='none' && fill.backgroundColor!==getComputedStyle(bar).backgroundColor;
            }""")
            page.emulate_media(reduced_motion='no-preference',forced_colors='none')
            assert page.evaluate("document.readyState==='loading'") and held_script
            dashboard=page.locator(DASHBOARD)
            dashboard.wait_for(state='attached',timeout=45000)
            deadline=time.monotonic()+30
            while not held_identity and time.monotonic()<deadline:page.wait_for_timeout(50)
            assert held_identity and not dashboard.is_visible()
            assert not page.locator('#native-submit').evaluate('(e)=>e.inert || !!e.closest("[inert]")')
            assert not any('memberships' in path or 'calendars' in path for path,_,_ in calls)
            held_script.pop().fulfill(content_type='application/javascript',body='void 0;')
            page.wait_for_load_state('domcontentloaded')
            def redraw_portal():
                page.evaluate("""()=>{
                    const body=document.createElement('body');
                    body.innerHTML='<h1>Portal ready</h1><button id="native-submit">Native submission</button>';
                    document.body.replaceWith(body);
                }""")
            view=dashboard.get_attribute('src')
            redraw_portal()
            assert page.locator(STARTUP).is_visible() and dashboard.get_attribute('src')==view
            assert not page.evaluate('document.body.inert')
            held_identity.pop().fulfill(status=200,content_type='application/json',body=json.dumps({
                'id':state['user'],'userName':'demo','name':{'given':'Test','family':'Student'}}))
            ui=page.frame_locator(DASHBOARD)
            ui.locator('#shell').wait_for(timeout=45000)
            page.locator(STARTUP).wait_for(state='detached')
            ctx.route(ORIGIN+'/**',fixture)
            print('Startup indicator appears before portal scripts finish and leaves when the verified dashboard opens.',flush=True)
            def frame():return next(f for f in page.frames if f.url.startswith('chrome-extension://') and '/ui/index.html' in f.url)
            def finished():
                end=time.monotonic()+30
                while time.monotonic()<end:
                    if frame().evaluate("!!(state?.job?.id && state.files_indexed && !loading && !state.job.busy)"):return
                    page.wait_for_timeout(100)
                raise AssertionError(frame().evaluate('({loading,jobError,job:state?.job,indexed:state?.files_indexed})'))
            # Hold the final two size checks. The progress bar stays above
            # both panes and advances without needing another state snapshot.
            progress=ui.get_by_role('progressbar',name='Refreshing WhiteBoard')
            progress.wait_for()
            frame().wait_for_function("()=>loading?.message.includes('file sizes in the background')")
            deadline=time.monotonic()+10
            while len(held_sizes)<2 and time.monotonic()<deadline:page.wait_for_timeout(50)
            assert len(held_sizes)==2
            assert progress.bounding_box()==bar_bounds
            assert progress.evaluate("bar=>getComputedStyle(bar).pointerEvents==='none'")
            prior=int(progress.get_attribute('aria-valuenow'))
            assert 82<=prior<97
            state['hold_sizes']=False
            def finish_size():
                held_sizes.pop().fulfill(status=200,headers={'Content-Length':'1024','Content-Type':'application/pdf'})
            finish_size()
            frame().wait_for_function("old=>Number(document.querySelector('.sync-progress')?.getAttribute('aria-valuenow'))>old",arg=prior)
            assert int(progress.get_attribute('aria-valuenow'))<100
            finish_size()
            finished()
            assert not progress.count()
            print('Startup and refresh progress span the viewport and advance through file sizes before disappearing.',flush=True)
            redraw_portal()
            assert dashboard.is_visible() and dashboard.get_attribute('src')==view
            assert page.evaluate('document.body.inert')
            assert sum(path.endswith('/memberships') for path,_,_ in calls)==1
            print('Portal redraws preserve the toolbar, active dashboard and single refresh.',flush=True)
            frame().wait_for_function("() => performance.getEntriesByName('whiteboard-checked').length===1")
            assert frame().evaluate("""() => ['dashboard','files','assignments','checked'].every(name =>
                performance.getEntriesByName('whiteboard-'+name).length === 1)""")
            assert frame().evaluate("""async () => {
                const t=(await api('/api/progress')).timings;
                return t.links_displayed>=t.file_links;
            }""")
            print('Hidden dashboard startup waits for identity and records link display separately from size checks.',flush=True)
            assert frame().evaluate('state.content_notifications.length')==0
            assert ui.locator('#home-notifications').inner_text().strip()=='Notifications'
            assert not ui.locator('nav [data-go="/home"] .notification-dot').is_visible()
            assert frame().evaluate('state.courses.length')==2
            for course_id in ['_10_1','_20_1']:
                links=frame().evaluate('cid=>state.content_nodes.filter(n=>n.course_id===cid&&n.folder_link)',course_id)
                assert sorted(n['name'] for n in links)==['Reading list','Reference website','Study guide']
                assert all(n['kind']=='file' and n['parent_id']==course_id+':_f_1' for n in links)
                handout=next(n for n in links if n['name']=='Study guide')
                assert handout['url']==ORIGIN+'/bbcswebdav/handout.pdf?week=2&part=1#page=3'
                assert handout['extension']=='pdf' and handout['size']==1024
            assert any(path=='/reading' and method=='HEAD' for path,_,method in calls)
            assert [path for path,_,_ in calls if path.endswith('/contents/_f_1')]==['/learn/api/public/v1/courses/_20_1/contents/_f_1']
            assert frame().evaluate('state.assignments.length')==3
            assert frame().evaluate('state.assignments.find(a=>a.id==="old-work").auto_completed')
            assert frame().evaluate('state.calendar.every(e=>!e.classification_pending)')
            assert frame().evaluate('state.calendar.find(e=>e.id==="event").kind')=='other'
            assert frame().evaluate('!state.errors.grades')
            assert not any('/_30_1/' in path and not path.endswith(('/contents','/children')) or query.get('course_id')==['_30_1'] for path,query,_ in calls)
            assert page.locator('#native-submit').evaluate('(e)=>e.inert || e.closest("[inert]")!==null')
            assert frame().evaluate('state.graded.some(g=>g.label==="8 / 10")')
            assert frame().evaluate('state.assignments[0].status==="submitted"')
            assert frame().evaluate("""async()=>{
                const original=state.assignments.find(a=>a.id==='deadline');
                const update=await api('/api/state',{content_token:state.content_token,calendar_references:true});
                const day=update.calendar.find(d=>d.id==='deadline');
                if (!day.cached_details || day.description_html || update.assignments || update.content_nodes.length) return false;
                await loadState();
                const current=state.assignments.find(a=>a.id==='deadline');
                return current.description_html===original.description_html && current.description_html.includes('Writing instructions') &&
                    current.attachments.some(file=>file.url.endsWith('/rubric.pdf')) &&
                    current===state.calendar.find(d=>d.id==='deadline') && state.home_due.every(d=>d.id);
            }""")
            print('Progress messages reuse calendar rows, instructions and download links without losing details.',flush=True)
            for surface in ['assignments','calendar','graded','content_nodes']:
                assert frame().evaluate('''surface=>state[surface].filter(r=>(r.title||r.name)==='Essay').every(r=>{
                    const url=new URL(r.url);return url.pathname==='/webapps/assignment/uploadAssignment'&&url.searchParams.get('content_id')==='_a_1'&&url.searchParams.get('mode')==='view';
                })''',surface)
            ui.locator('nav [data-go="/assignments"]').click()
            completed=ui.get_by_role('table',name='Completed',exact=True)
            completed.wait_for()
            assert ui.locator('#list-root .folder').count()==2
            assert ui.locator('.assignment-undone').count()==1
            assert completed.locator('tbody tr').count()==2
            overdue_color=ui.locator('.assignment-undone').evaluate('(e)=>getComputedStyle(e).getPropertyValue("--deadline-color")')
            assert overdue_color=='#9f1239'
            completed.locator('[data-assignment-sort="name"]').click()
            assert completed.locator('.assignment-name').first.inner_text()=='Essay'
            completed.locator('[data-assignment-sort="name"]').click()
            assert completed.locator('.assignment-name').first.inner_text()=='Old work'
            completed.locator('[data-assignment-sort="date"]').click()
            assert completed.locator('.assignment-name').first.inner_text()=='Old work'
            completed.locator('[data-assignment-sort="date"]').click()
            assert completed.locator('.assignment-name').first.inner_text()=='Essay'
            assert completed.locator('th[aria-sort="descending"]').inner_text()=='Due date ↓'
            ui.locator('#list-root').screenshot(path=str(ROOT/'build/assignment-lists.png'))
            ui.locator('#list-search').fill('Math')
            assert ui.locator('.assignment-table').count()==1
            assert ui.locator('.assignment-table tbody tr').count()==3
            assert ui.locator('.assignment-undone').evaluate('(e)=>getComputedStyle(e).getPropertyValue("--deadline-color")')==overdue_color
            assert ui.locator('.assignment-done').count()==2
            ui.locator('#list-root').screenshot(path=str(ROOT/'build/assignment-search.png'))
            ui.locator('#list-search').fill('no such assignment')
            assert ui.locator('[data-assignment-row]').count()==0
            ui.locator('#list-search').fill('')
            assert ui.locator('.assignment-table').count()==2
            completed.locator('.assignment-name').first.click()
            ui.locator('.assignment-back').click()
            completed.wait_for()
            print('Two assignment lists, combined search, deadline colors, sorting and detail navigation passed.',flush=True)
            for route in ['/assignments','/calendar','/grades','/contents','/settings','/home']:
                ui.locator('nav [data-go="'+route+'"]').click();assert ui.locator('#page-body').inner_text().strip()
            frame().evaluate("async()=>{await api('/api/settings',{contents_view_mode:'tree'});await loadState();}")
            ui.locator('nav [data-go="/contents"]').click()
            ui.locator('[data-contents-mode="folder"]').wait_for()
            assert ui.locator('[data-contents-mode="tree"]').count()==0
            assert ui.locator('[data-contents-mode="folder"]').get_attribute('aria-pressed')=='true'
            assert frame().evaluate('state.contents_view_mode')=='folder'
            def check_native_page(button,path,params):
                previous_path=frame().evaluate('contentsPath.slice()')
                with ctx.expect_page() as opened:button.click()
                native=opened.value
                native.locator('#native-submit').wait_for()
                assert native.url.startswith(ORIGIN+path+'?')
                assert parse_qs(urlsplit(native.url).query)==params
                assert not native.locator(DASHBOARD).count()
                native.close();page.bring_to_front()
                assert frame().evaluate('contentsPath')==previous_path
            course_params={'type':['Course'],'id':['_10_1']}
            folder_params={'course_id':['_10_1'],'content_id':['_f_1'],'mode':['reset']}
            check_native_page(ui.get_by_role('button',name='Open in Blackboard: Math',exact=True),'/webapps/blackboard/execute/launcher',course_params)
            ui.locator('#contents-search').fill('Exercises')
            folder_hit=ui.locator('.file-row[data-row-id="_10_1:_f_1"]')
            check_native_page(folder_hit.locator('.contents-native'),'/webapps/blackboard/content/listContent.jsp',folder_params)
            ui.locator('#contents-search').fill('Study guide')
            ui.locator('.file-row .name mark').filter(has_text='Study').first.wait_for()
            assert ui.locator('.file-row .path').filter(has_text='Math / Exercises').count()==1
            assert ui.locator('.file-row').count()==4  # Two linked files and their folder descriptions.
            assert ui.locator('.file-row .path').filter(has_text='Matched in description').count()==2
            assert ui.locator('#contents-sort').input_value()=='relevance'
            # Same file names in different courses, with IA in a grandparent folder only.
            frame().evaluate("""()=>{
                window.originalSearchNodes=state.content_nodes;
                state.content_nodes=[...state.content_nodes,
                  {id:'unit',course_id:'_10_1',kind:'folder',name:'Internal Assessment'},
                  {id:'drafts',course_id:'_10_1',kind:'folder',name:'Final submissions',parent_id:'unit'},
                  {id:'math-paper',course_id:'_10_1',kind:'file',name:'Paper.pdf',extension:'pdf',parent_id:'drafts'},
                  {id:'other-paper',course_id:'_20_1',kind:'file',name:'IA Paper.pdf',extension:'pdf'}];
            }""")
            ui.locator('#contents-search').fill('math IA paper')
            best=ui.locator('.file-row').first
            ui.locator('.file-row[data-row-id="math-paper"]').wait_for()
            assert best.get_attribute('data-row-id')=='math-paper'
            assert best.locator('mark').all_text_contents()==['Paper','Math','Internal Assessment']
            ui.locator('#contents-sort').select_option('course')
            assert best.get_attribute('data-row-id')!='math-paper'
            ui.locator('#contents-sort').select_option('relevance')
            assert best.get_attribute('data-row-id')=='math-paper'
            page.screenshot(path=str(ROOT/'build/contents-relevance.png'))
            ui.locator('#contents-search').fill('数学 IA "paper"')
            ui.locator('.contents-results-bar').filter(has_text='2 results').wait_for()
            assert best.get_attribute('data-row-id')=='math-paper'
            frame().evaluate('()=>{state.content_nodes=window.originalSearchNodes;delete window.originalSearchNodes;}')
            print('Local relevance search, bilingual aliases, path highlights, exact phrases and alternate sorting passed.',flush=True)
            ui.locator('#contents-search-clear').click()
            ui.locator('button[data-contents-open="course:_10_1"]').click()
            assert ui.locator('.crumb .contents-native').inner_text()=='Open in Blackboard'
            assert ui.locator('.crumb .contents-native').get_attribute('data-open')==ORIGIN+'/webapps/blackboard/execute/launcher?type=Course&id=_10_1'
            ui.locator('button[data-contents-open="_10_1:_f_1"]').click()
            check_native_page(ui.locator('.crumb .contents-native'),'/webapps/blackboard/content/listContent.jsp',folder_params)
            assert ui.locator('.file-row').count()==4
            assert ui.locator('.file-row').filter(has_text='Reading list').count()==1
            print('Folder description links, detail fallback, file sizes, search and folder placement passed.',flush=True)
            ui.locator('[data-contents-mode="columns"]').click()
            ui.locator('.columns').wait_for()
            assert ui.locator('.columns [data-row-id="_10_1:_f_1"] .contents-native').get_attribute('data-open')==ui.locator('.crumb .contents-native').get_attribute('data-open')
            page.screenshot(path=str(ROOT/'build/contents-native.png'))
            print('Native course and folder pages open from Contents rows, search and breadcrumbs without changing the current path.',flush=True)
            ui.locator('[data-contents-mode="folder"]').click()
            print('Contents has Folder and Columns only; legacy Tree preferences fall back to Folder.',flush=True)
            ui.locator('nav [data-go="/grades"]').click()
            assert frame().evaluate('state.score_lines.length')==1
            assert frame().evaluate('state.score_lines[0].percent')==80
            assert ui.locator('[data-bar]').evaluate('(e)=>e.style.width==="80%" && e.getAnimations().length===0')
            for _ in range(3):
                frame().evaluate('render()')
                assert ui.locator('[data-bar]').evaluate('(e)=>e.style.width==="80%" && e.getAnimations().length===0')
            # A changed crawl result moves from the old score, including through
            # unrelated progress renders while that transition is still running.
            assert frame().evaluate("()=>{state.score_lines[0].percent=60;render();return parseFloat(document.querySelector('[data-bar]').style.width)>=79;}")
            frame().wait_for_function("()=>document.querySelector('[data-bar]')?.getAnimations().some(a=>a.playState==='running')")
            for _ in range(4):
                page.wait_for_timeout(180)
                assert frame().evaluate('''()=>{
                    const bar=document.querySelector('[data-bar]');
                    const before=bar.getBoundingClientRect().width/bar.parentElement.getBoundingClientRect().width*100;
                    const end=[...gradeMeters.values()][0].end;
                    render();
                    const after=document.querySelector('[data-bar]');
                    const value=after.getBoundingClientRect().width/after.parentElement.getBoundingClientRect().width*100;
                    // Under load the 900 ms deadline can expire between
                    // frames. A finished meter should be exactly on target.
                    const preserved=Math.abs(before-value)<.1;
                    const finished=performance.now()>=end && Math.abs(value-60)<.1;
                    return (preserved || finished) && value>=59.9 && value<=80 && [...gradeMeters.values()][0].end===end;
                }''')
            frame().wait_for_function("()=>document.querySelector('[data-bar]').style.width==='60%' && document.querySelector('[data-bar]').getAnimations().length===0")
            assert ui.locator('[data-bar]').evaluate('(e)=>e.style.width==="60%"')
            ui.locator('nav [data-go="/home"]').click()
            ui.locator('nav [data-go="/grades"]').click()
            assert ui.locator('[data-bar]').evaluate('(e)=>e.style.width==="60%" && e.getAnimations().length===0')
            frame().evaluate('state.score_lines[0].percent=80; render()')
            frame().wait_for_function("()=>document.querySelector('[data-bar]')?.getAnimations().some(a=>a.playState==='running')")
            frame().wait_for_function("()=>Math.abs(document.querySelector('[data-bar]').getBoundingClientRect().width/document.querySelector('.bar').getBoundingClientRect().width-.8)<.01")
            page.screenshot(path=str(ROOT/'build/grade-bars.png'))
            frame().evaluate('''()=>{
                window.savedGradeLists={graded:state.graded,pending:state.pending};
                state.graded=[...state.graded,{id:'extra',title:'Reading response',course:'English',course_id:'_20_1',label:'18 / 20',posted:100,deadline_ts:200,due:'Posted 1 Dec',deadline:'Due 4 Dec',note:'Strong analysis'}];
                state.pending=[{id:'pending',title:'Draft',course:'Math',course_id:'_10_1',label:'Submitted',deadline:'Deadline unavailable'}];
                paintPage();
            }''')
            assert ui.locator('.grades-table').count()==1
            assert ui.locator('.grade-row').count()==3
            assert ui.locator('#list-root [data-folder]').count()==0
            assert ui.locator('[data-grade-sort]').count()==7
            ui.locator('[data-grade-sort="score"]').click()
            assert ui.locator('.grade-score').all_text_contents()==['8 / 10','18 / 20','Submitted']
            ui.locator('[data-grade-sort="score"]').click()
            assert ui.locator('.grade-score').all_text_contents()==['18 / 20','8 / 10','Submitted']
            ui.locator('[data-grade-sort="status"]').click()
            ui.locator('[data-grade-sort="status"]').click()
            assert 'Draft' in ui.locator('.grade-row').first.inner_text()
            ui.locator('.grades-table').screenshot(path=str(ROOT/'build/grades-list.png'))
            frame().evaluate('''()=>{
                Object.assign(state,window.savedGradeLists);delete window.savedGradeLists;gradesSort='deadline-desc';paintPage();
            }''')
            print('Single Grades table, seven sortable columns, mixed statuses and numeric score ordering passed.',flush=True)
            search=ui.get_by_role('searchbox',name='Search grades')
            assert search.evaluate('(e)=>e.offsetHeight>=52 && e.offsetWidth>=e.parentElement.clientWidth-2')
            assert ui.locator('.grade-row').count()==1
            assert ui.locator('.grade-row.card').count()==0
            assert ui.locator('.grade-score').inner_text()=='8 / 10'
            search.fill('nothing matches')
            assert ui.locator('.grade-row').count()==0
            search.fill('Well explained')
            assert ui.locator('.grade-row').count()==1
            search.fill('')
            ui.locator('.grade-actions [data-feedback]').click()
            assert ui.locator('.modal').is_visible()
            ui.locator('#close-feedback').click()
            original_viewport=page.viewport_size
            page.set_viewport_size({'width':760,'height':900})
            assert ui.locator('.grade-row').evaluate('(e)=>e.scrollWidth<=e.clientWidth')
            assert ui.locator('.grades-table-wrap').evaluate('(e)=>e.getBoundingClientRect().right<=document.documentElement.clientWidth')
            assert search.evaluate('(e)=>e.getBoundingClientRect().right<=document.documentElement.clientWidth')
            page.screenshot(path=str(ROOT/'build/grades-narrow.png'))
            page.set_viewport_size(original_viewport)
            print('Prominent Grades search, compact score rows, feedback and narrow layout passed.',flush=True)
            page.emulate_media(reduced_motion='reduce')
            frame().evaluate('state.score_lines[0].percent=70; paintPage()')
            frame().wait_for_function("()=>document.querySelector('[data-bar]')?.style.width==='70%'")
            assert frame().evaluate("document.querySelector('[data-bar]').getAnimations().length") == 0
            frame().evaluate('state.score_lines[0].percent=80; paintPage()')
            frame().wait_for_function("()=>document.querySelector('[data-bar]')?.style.width==='80%'")
            assert frame().evaluate("document.querySelector('[data-bar]').getAnimations().length") == 0
            page.emulate_media(reduced_motion='no-preference')
            print('Grade bars retain values across navigation and crawl renders, animate changes without restarting, and respect reduced motion.',flush=True)
            ui.locator('nav [data-go="/contents"]').click();ui.locator('#contents-search').fill('Practice.pdf')
            ui.locator('.file-row').filter(has_text='Practice.pdf').first.wait_for();assert frame().evaluate('state.content_nodes.filter(n=>n.name==="Practice.pdf").length')==2
            assert frame().evaluate('state.content_nodes.filter(n=>n.name==="Practice.pdf").every(n=>n.size_label==="2.0 KB")')
            (ROOT/'build').mkdir(exist_ok=True)
            page.screenshot(path=str(ROOT/'build/extension-preview.png'))
            # Exercise real page buttons with folder keys containing colons.
            frame().evaluate('''()=>{
                window.savedPaginationNodes=state.content_nodes;
                state.content_nodes=Array.from({length:201},(_,i)=>({id:'pagination-'+i,course_id:'_10_1',kind:'file',name:'File '+String(i).padStart(3,'0')}));
                contentIndex=null;query.contents='';contentsMode='folder';contentsPath=['course:_10_1'];pages={};paintPage();
            }''')
            assert ui.locator('#contents-root .file-row').count()==100
            assert ui.locator('#contents-root .pager').inner_text().find('1–100 of 201')>=0
            assert ui.locator('#contents-root').evaluate('(e)=>e.querySelector(".pager").getBoundingClientRect().bottom<=e.querySelector(".file-header").getBoundingClientRect().top')
            ui.locator('[data-page="contents-folder:course:_10_1:1"]').click()
            assert ui.locator('#contents-root .pager').inner_text().find('101–200 of 201')>=0
            ui.locator('[data-page="contents-folder:course:_10_1:1"]').click()
            assert ui.locator('#contents-root .file-row').count()==1
            assert ui.locator('[data-page="contents-folder:course:_10_1:1"]').is_disabled()
            ui.locator('[data-page="contents-folder:course:_10_1:-1"]').click()
            assert ui.locator('#contents-root .file-row').count()==100
            page.screenshot(path=str(ROOT/'build/contents-pagination.png'))
            frame().evaluate('''()=>{
                state.content_nodes=window.savedPaginationNodes;delete window.savedPaginationNodes;
                contentIndex=null;contentsMode='folder';contentsPath=[];pages={};query.contents='Practice.pdf';paintPage();
            }''')
            print('Contents 100-row pages and top Previous/Next controls passed in the browser.',flush=True)
            print('Initial crawl, session sharing, all pages, search, grades and file sizes passed.',flush=True)
            def assert_popup():
                frame().wait_for_function("()=>document.querySelector('.modal') && document.querySelector('#shell').inert")
                assert ui.locator('.modal').is_visible()
                assert ui.locator('.modal').evaluate('''m=>{
                    const r=m.getBoundingClientRect(),back=m.parentElement.getBoundingClientRect();
                    return getComputedStyle(m).color==='rgb(15, 23, 42)' && back.x===0 && back.y===0 &&
                        back.width===innerWidth && back.height===innerHeight &&
                        [.1,.5,.9].every(x=>[.1,.5,.9].every(y=>m.contains(document.elementFromPoint(r.x+r.width*x,r.y+r.height*y))));
                }''')
            ui.locator('nav [data-go="/assignments"]').click()
            ui.locator('#sidebar-toggle').click();ui.locator('#shell.sidebar-collapsed').wait_for()
            ui.locator('#assign-mark-late').click();assert_popup()
            page.screenshot(path=str(ROOT/'build/popup-after.png'))
            ui.locator('#mark-late-confirm').focus()
            frame().evaluate("window.testModal=document.querySelector('.modal');render()")
            assert frame().evaluate("document.querySelector('.modal')===window.testModal && document.activeElement.id==='mark-late-confirm'")
            ui.locator('#mark-late-confirm').press('Tab')
            assert frame().evaluate("document.activeElement.id==='filter-cancel'")
            ui.locator('#filter-cancel').press('Escape');ui.locator('.modal').wait_for(state='detached')
            frame().wait_for_function("()=>!document.querySelector('#shell').inert")
            assert not frame().evaluate("state.assignments.find(a=>a.id==='recent-overdue').finished")
            ui.locator('#assign-mark-late').click();assert_popup();ui.locator('#mark-late-confirm').click()
            frame().wait_for_function("()=>state.assignments.find(a=>a.id==='recent-overdue').finished")
            assert ui.locator('.assignment-undone').count()==0
            assert ui.locator('.assignment-done').count()==3
            ui.locator('#sidebar-toggle').click();ui.locator('#shell:not(.sidebar-collapsed)').wait_for()
            ui.locator('#filter-new').click();assert_popup()
            ui.locator('#filter-name').fill('Popup regression')
            ui.locator('[data-filter-course]').first.check()
            ui.locator('#filter-course-search').fill(' ENGLISH ')
            assert ui.locator('[data-filter-course]').count()==1
            assert ui.locator('[data-filter-course]').get_attribute('data-filter-course')=='_20_1'
            ui.locator('[data-filter-course]').check()
            ui.locator('#filter-course-search').fill('No matching course')
            assert 'No courses match your search.' in ui.locator('#filter-course-list').inner_text()
            assert ui.locator('[data-filter-course]').count()==0
            frame().evaluate('render()')
            assert ui.locator('#filter-course-search').input_value()=='No matching course'
            assert frame().evaluate("document.activeElement.id==='filter-course-search'")
            ui.locator('#filter-course-search').fill('')
            assert ui.locator('[data-filter-course]:checked').count()==2
            page.screenshot(path=str(ROOT/'build/filter-course-search.png'))
            ui.locator('#filter-course-search').fill('English')
            ui.locator('#filter-name').focus()
            frame().evaluate("window.testName=document.querySelector('#filter-name');testName.setSelectionRange(3,3);render()")
            assert frame().evaluate("document.activeElement===window.testName && testName.selectionStart===3 && testName.value==='Popup regression'")
            ui.locator('#filter-save').click();ui.locator('[data-filter-delete]').wait_for()
            frame().wait_for_function('()=>state.custom_filters.length===1')
            assert sorted(frame().evaluate('state.custom_filters[0].course_ids'))==['_10_1','_20_1']
            ui.locator('[data-filter-delete]').click();assert_popup();ui.locator('#filter-cancel').click()
            frame().wait_for_function("()=>!document.querySelector('#shell').inert")
            assert ui.locator('[data-filter-delete]').count()==1
            ui.locator('[data-filter-delete]').click();assert_popup();ui.locator('#filter-delete-confirm').click()
            ui.locator('[data-filter-delete]').wait_for(state='detached')
            frame().wait_for_function("()=>!document.querySelector('#shell').inert")
            print('Confirmation layering, collapsed sidebar, refresh stability, keyboard focus, cancel and confirm passed.',flush=True)
            state['grade_fail']=True;ui.locator('#refresh').click();finished()
            assert frame().evaluate('!!state.errors.grades && state.graded.some(g=>g.label==="8 / 10")')
            ui.locator('nav [data-go="/grades"]').click()
            state['grade_fail']=False;calls.clear();ui.locator('#retry-failed-courses').click();finished()
            assert frame().evaluate('!state.errors.grades')
            assert not any('memberships' in path or path.endswith('/contents') for path,_,_ in calls)
            print('Old course exclusion, automatic completion, Blackboard event types, empty grade pages and grade retry passed.',flush=True)
            calls.clear();ui.locator('#refresh').click();finished()
            assert not any(path.endswith('/attachments') for path,_,_ in calls),calls
            assert not any(path.endswith(('/contents/_f_1','/handout.pdf')) for path,_,_ in calls),calls
            assert frame().evaluate('state.content_health.stats.reused')==6
            print('Unchanged refresh reused all six content records without attachment requests.',flush=True)
            state['folder_errors']=True;frame().evaluate('refreshNow(true)');finished()
            failures=frame().evaluate('state.content_health.courses[0].failures')
            assert len(failures)==3,failures
            assert any(f['path']==['Course contents','Exercises','Week <1>'] and f['status']==403 for f in failures),failures
            assert any(f['path']==['Course contents','Exercises','Week 2'] and f['status']==500 for f in failures),failures
            assert any(f['path']==['Course contents','Exercises','Practice.pdf'] and f['scope']=='attachments' for f in failures),failures
            assert frame().evaluate('state.content_nodes.some(n=>n.name==="Practice.pdf")')
            ui.locator('nav [data-go="/contents"]').click()
            ui.locator('summary').filter(has_text='Refresh coverage needs attention').click()
            frame().evaluate('render()')
            assert ui.locator('#refresh-coverage').evaluate('panel=>panel.open')
            assert 'Course contents / Exercises / Week <1>' in ui.locator('.content-failures').first.inner_text()
            assert 'HTTP 403' in ui.locator('.content-failures').first.inner_text()
            page.screenshot(path=str(ROOT/'build/content-failures.png'))
            state['folder_errors']=False;ui.locator('#retry-failed-courses').click();finished()
            assert frame().evaluate('state.content_health.courses.length')==0
            print('Nested folder failure paths, separate HTTP errors, attachment paths, retained files and retry cleanup passed.',flush=True)
            # One account refreshes in one tab; another tab reads its checkpoints.
            # Open the second tab before starting the refresh. Keep a real
            # listing pending until the peer has observed the current owner.
            # Browser startup time must not decide who holds the lease.
            peer=ctx.new_page()
            peer.goto(ORIGIN+'/webapps/login/')
            page.bring_to_front()
            state['hold_inventory']=True
            frame().evaluate('refreshNow(true)')
            deadline=time.monotonic()+30
            while not held_inventory and time.monotonic()<deadline:page.wait_for_timeout(50)
            assert held_inventory
            peer.bring_to_front()
            peer.goto(ORIGIN+'/webapps/portal/execute/tabs/tabAction')
            peer.frame_locator(DASHBOARD).locator('#shell').wait_for()
            peer_frame=next(f for f in peer.frames if f.url.startswith('chrome-extension://') and '/ui/index.html' in f.url)
            peer_job=peer_frame.evaluate("api('/api/refresh')")
            assert peer_job['busy'] and 'Another Blackboard tab' in peer_job['message'],peer_job
            page.bring_to_front()
            ui.locator('.sync-status').filter(has_text='Checked 2 of 3 courses.').wait_for()
            assert progress.bounding_box()==bar_bounds
            assert progress.get_attribute('aria-valuenow')=='57'
            page.set_viewport_size({'width':585,'height':600})
            page.emulate_media(reduced_motion='reduce',forced_colors='active')
            assert progress.bounding_box()=={**bar_bounds,'width':585}
            assert progress.evaluate("""bar=>{
                const fill=bar.firstElementChild, style=getComputedStyle(fill);
                return style.transitionDuration==='0s' && style.backgroundColor!==getComputedStyle(bar).backgroundColor
                    && Math.abs(fill.getBoundingClientRect().width - 585 * loading.percent)<1;
            }""")
            page.emulate_media(reduced_motion='no-preference',forced_colors='none')
            page.set_viewport_size(original_viewport)
            bar=progress.element_handle()
            cancel=ui.locator('#cancel-loading').element_handle()
            # Chrome can suspend either background renderer. Let both tabs
            # process the request and reply, then inspect the peer's own UI.
            deadline=time.monotonic()+20
            while time.monotonic()<deadline:
                peer.bring_to_front()
                peer.wait_for_timeout(200)
                status=peer_frame.evaluate("document.querySelector('.sync-status')?.textContent || ''")
                page.bring_to_front()
                if 'Another tab: Checked 2 of 3 courses.' in status:break
                page.wait_for_timeout(200)
            assert 'Another tab: Checked 2 of 3 courses.' in status,status
            assert peer_frame.evaluate("document.querySelector('.sync-progress')?.getAttribute('aria-valuenow')")=='57'
            assert bar.evaluate("el=>el===document.querySelector('.sync-progress')")
            assert cancel.evaluate("button=>button===document.querySelector('#cancel-loading')")
            paused_at=time.monotonic()
            held_inventory.pop().fulfill(status=429,headers={'Retry-After':'3'},content_type='application/json',body='{}')
            finished()
            assert time.monotonic()-paused_at>=2.9
            assert frame().evaluate('state.job.metrics.classes.inventory.retries>=1')
            assert not progress.count()
            peer.close()
            state['throttle']=True
            frame().evaluate('refreshNow(true)')
            frame().evaluate("api('/api/cancel')")
            end=time.monotonic()+10
            while time.monotonic()<end:
                if not frame().evaluate("api('/api/progress').then(j=>j.busy)"):break
                page.wait_for_timeout(100)
            assert frame().evaluate("api('/api/session').then(s=>!s.auth_required)")
            progress.wait_for(state='detached')
            frame().evaluate("api('/api/settings',{list_page_size:20})")
            frame().evaluate('refreshNow()');finished()
            print('Cross-tab refresh ownership, Retry-After pause and cancel/resume passed.',flush=True)
            assert frame().evaluate('state.content_notifications.length')==0,'First visit stays silent through refreshes'
            page.reload();ui.locator('#shell').wait_for();finished()
            assert frame().evaluate('state.content_notifications.length')==0
            state['new_content']=True
            state['name']='Changed.pdf';state['revision']='2026-12-02T00:00:00Z'
            ui.locator('#refresh').click();finished()
            assert frame().evaluate('state.content_nodes.some(n=>n.name==="Changed.pdf")')
            assert sorted(frame().evaluate('state.content_notifications.map(n=>n.change)'))==['added','added','updated','updated']
            ui.locator('nav [data-go="/home"]').click();ui.locator('#home-notifications').wait_for()
            assert ui.locator('.notification-row').count()==4
            assert ui.locator('#home-assignments').bounding_box()['y']<ui.locator('#home-notifications').bounding_box()['y']
            assert frame().evaluate("()=>document.querySelector('.home-notifications').nextElementSibling.textContent")== 'Grades'
            frame().evaluate("async()=>{await api('/api/settings',{add_custom_filter:{name:'Math notifications',course_ids:['_10_1']},hide_filtered_assignments:false});await loadState();render()}")
            assert ui.locator('.notification-row').count()==2
            assert ui.locator('.notification-row .muted').all_text_contents()==['Math','Math']
            assert ui.locator('[data-notification-details]').count()==2
            assert ui.locator('[data-notification-contents]').count()==2
            ui.locator('#course-q').fill('unrelated course')
            ui.locator('.notification-row').filter(has_text='Changed.pdf').locator('[data-notification-contents]').click()
            ui.locator('#contents-root .file-row.hi .name').filter(has_text='Changed.pdf').wait_for()
            assert frame().evaluate('contentsPath')==['course:_10_1','_10_1:_f_1']
            assert ui.locator('#course-q').input_value()==''
            assert frame().evaluate('document.activeElement.closest(".file-row").dataset.rowId').startswith('_10_1:_p_1:attachment:')
            ui.locator('nav [data-go="/home"]').click()
            ui.locator('.notification-row').filter(has_text='New reading').locator('[data-notification-contents]').click()
            ui.locator('#contents-root .file-row.hi .name').filter(has_text='New reading').wait_for()
            assert frame().evaluate('contentsPath')==['course:_10_1']
            downloads=sum(path.endswith('/download') for path,_,_ in calls)
            ui.locator('#contents-search').fill('"Keep this line"')
            ui.locator('.file-row .path').filter(has_text='Matched in file text').first.wait_for()
            assert ui.locator('.file-row').count()==1  # The Math filter is active.
            assert ui.locator('.file-row').get_attribute('data-row-id').startswith('_10_1:_n_1:attachment:')
            assert sum(path.endswith('/download') for path,_,_ in calls)==downloads
            ui.locator('#contents-search-clear').click()
            print('Search uses cached file text without additional downloads.',flush=True)
            ui.locator('nav [data-go="/home"]').click()
            ui.locator('.notification-row').filter(has_text='Changed.pdf').locator('[data-notification-details]').click()
            log=ui.locator('#notification-details .change-log')
            log.locator('dl').wait_for()
            assert 'Math / Exercises / Practice.pdf' in log.inner_text() and 'Math / Exercises / Changed.pdf' in log.inner_text()
            assert 'File text is unavailable' in log.inner_text()
            page.keyboard.press('Escape')
            ui.locator('#notification-details').wait_for(state='detached')
            assert frame().evaluate('state.content_notifications.every(n=>!n.acknowledged)')
            assert ui.locator('#home-notifications .notification-dot').is_visible()
            assert ui.locator('nav [data-go="/home"] .notification-dot').is_visible()
            assert '(' not in ui.locator('#home-notifications').inner_text()
            ui.locator('[data-notification-ack]:not([disabled])').first.click()
            frame().wait_for_function('()=>state.content_notifications.filter(n=>n.acknowledged).length===1')
            assert ui.locator('.notification-row').count()==2
            assert ui.locator('.notification-read').count()==1
            assert ui.locator('#home-notifications .notification-dot').is_visible()
            ui.locator('#acknowledge-all').click()
            frame().wait_for_function('()=>visibleNotifications().every(n=>n.acknowledged)')
            assert ui.locator('.notification-row').count()==2
            assert not ui.locator('#home-notifications .notification-dot').is_visible()
            assert not ui.locator('nav [data-go="/home"] .notification-dot').is_visible()
            assert ui.locator('#acknowledge-all').is_disabled()
            ui.locator('#refresh').click();finished()
            assert ui.locator('.notification-row').count()==2,'Refresh must retain current-visit changes'
            assert ui.locator('.notification-read').count()==2
            ui.locator('.home-notifications').screenshot(path=str(ROOT/'build/home-notifications.png'))
            frame().evaluate("async()=>{await api('/api/settings',{delete_custom_filter:state.active_custom_filter});await loadState();render()}")
            assert ui.locator('.notification-row').count()==4
            assert ui.locator('nav [data-go="/home"] .notification-dot').is_visible(),'Filtered-out notices stay unread'
            with ctx.expect_page() as changed_page:ui.locator('.notification-link').filter(has_text='New reading').first.click()
            changed_page.value.wait_for_url('**/reading');changed_page.value.close();page.bring_to_front()
            assert frame().evaluate('state.content_notifications.filter(n=>n.acknowledged).length')==2,'Opening a notice does not acknowledge it'
            ui.locator('.home-notifications').screenshot(path=str(ROOT/'build/home-notifications-acknowledged.png'))
            state['missing']=True;state['deny']=True
            ui.locator('#refresh').click();finished()
            assert frame().evaluate('state.content_nodes.some(n=>n.name==="Changed.pdf")')
            assert frame().evaluate('state.content_health.courses.length')==2
            assert frame().evaluate('state.content_notifications.every(n=>n.change!=="removed")')
            state['deny']=False
            ui.locator('#refresh').click();finished();assert frame().evaluate('state.content_nodes.some(n=>n.name==="Changed.pdf")')
            ui.locator('#refresh').click();finished();assert not frame().evaluate('state.content_nodes.some(n=>n.name==="Changed.pdf")')
            assert frame().evaluate('state.content_notifications.filter(n=>n.change==="removed").length')==2
            assert ui.locator('.notification-row').filter(has_text='Removed').locator('[data-open]').count()==0
            removed=ui.locator('.notification-row').filter(has_text='Removed').filter(has_text='Math')
            removed.locator('[data-notification-contents]').click()
            ui.locator('.crumb [data-crumb="1"]').wait_for()
            assert frame().evaluate('contentsPath')==['course:_10_1','_10_1:_f_1']
            assert 'no longer available' in ui.locator('#toast').inner_text()
            ui.locator('nav [data-go="/home"]').click()
            ui.locator('#home-notifications').wait_for()
            print('Open in Contents for attachments, page links and removed items respects course IDs and unread state.',flush=True)
            page.reload();ui.locator('#shell').wait_for();finished()
            assert frame().evaluate('state.content_notifications.length')==6,'Reload retains both read and unread notices'
            assert frame().evaluate('state.content_notifications.filter(n=>n.acknowledged).length')==2
            ui.locator('nav [data-go="/home"]').click();ui.locator('#acknowledge-all').click()
            frame().wait_for_function('()=>state.content_notifications.every(n=>n.acknowledged)')
            assert ui.locator('.notification-row').count()==6
            assert not ui.locator('nav [data-go="/home"] .notification-dot').is_visible()
            state['edit']=True;ui.locator('#refresh').click();finished()
            edited=ui.locator('.notification-row').filter(has_text='Math').filter(has_text='Location + Content changed')
            edited.wait_for()
            ui.locator('.home-notifications').screenshot(path=str(ROOT/'build/change-summaries.png'))
            edited.locator('[data-notification-details]').click()
            log.locator('dl').wait_for()
            assert log.locator('dd').all_text_contents()[:2]==['Math / New reading','Math / Exercises / New reading']
            assert log.locator('.diff-removed code').all_text_contents()==['Work alone.','Old example']
            assert log.locator('.diff-added code').all_text_contents()==['Work in pairs.','New example']
            assert 'Submit on Friday.' in log.locator('.diff-same code').all_text_contents()
            assert '<script>unsafe()</script>' in log.inner_text() and not log.locator('script').count()
            frame().evaluate('render()')
            assert log.is_visible()
            ui.locator('#notification-details').screenshot(path=str(ROOT/'build/notification-diff.png'))
            ui.locator('#notification-details button').click()
            assert frame().evaluate('state.content_notifications.filter(n=>!n.acknowledged).length')==2
            page.reload();ui.locator('#shell').wait_for();finished()
            edited.locator('[data-notification-details]').click()
            log.locator('dl').wait_for()
            assert 'Old example' in log.inner_text() and 'New example' in log.inner_text()
            ui.locator('#notification-details button').click()
            assert ui.locator('[data-notification-delete]').count()==8
            edited.locator('[data-notification-delete]').click()
            edited.wait_for(state='detached')
            assert ui.locator('.notification-row').count()==7
            assert ui.locator('#home-notifications .notification-dot').is_visible()
            ui.locator('.notification-row:not(.notification-read) [data-notification-delete]').click()
            ui.locator('#home-notifications .notification-dot').wait_for(state='hidden')
            assert not ui.locator('nav [data-go="/home"] .notification-dot').is_visible()
            ui.locator('.notification-read [data-notification-delete]').first.click()
            frame().wait_for_function('()=>state.content_notifications.length===5')
            # Age one saved notification without changing the course or the system clock.
            ctx.service_workers[0].evaluate("""async()=>{
                const key=keyFor('user-a'),saved=await record('get',key);
                if(saved.model.content_notifications.length!==5)throw Error('Unexpected saved notification count');
                saved.model.content_notifications[0].detected=Date.now()-8*86400000;
                await record('put',key,saved);
            }""")
            page.reload();ui.locator('#shell').wait_for();finished()
            assert ui.locator('.notification-row').count()==4
            assert ui.locator('.notification-read').count()==4
            assert frame().evaluate('state.content_nodes.some(n=>n.name==="New reading")')
            print('Deleting read and unread notifications, last unread dot, expiration and reload persistence passed.',flush=True)
            print('Notification paths, description and text file diffs, escape/close, unread state and reload persistence passed.',flush=True)
            print('Notification dots, individual acknowledgment, filtered acknowledge-all, explicit read state and persistence passed.',flush=True)
            print('Home notifications: first-load silence, additions, edits, confirmed removals, strict filters, links and reload baseline passed.',flush=True)
            print('Changed content, failed-scope retention and two-check removal passed.',flush=True)
            ui.locator('nav [data-go="/assignments"]').click()
            ui.locator('[data-folder="submitted"][aria-expanded="true"]').wait_for()
            ui.locator('.assignment-name').filter(has_text='Essay').first.click()
            ui.locator('.assignment-back').wait_for()
            assert 'Explain your reasoning.' in ui.locator('#page-body').inner_text()
            assert 'Rubric' in ui.locator('#page-body').inner_text()
            rich=ui.locator('.assignment-description')
            assert rich.locator('h2').inner_text()=='Writing instructions'
            assert rich.locator('strong').inner_text()=='reasoning.'
            assert rich.locator('ol').get_attribute('start')=='2'
            assert rich.locator('li').count()==2 and rich.locator('tbody td').count()==2
            assert rich.locator('pre').inner_text()=='first line\n  second line'
            assert rich.locator('img').count()==1
            assert rich.locator('img').get_attribute('src')==ORIGIN+'/diagram.svg'
            assert rich.locator('script,style,iframe,svg,form,button,[onclick],[onerror],[id],[class],[data-go]').count()==0
            assert rich.locator('a').last.get_attribute('href') is None
            note=rich.locator('p').filter(has_text='Centered note')
            assert note.evaluate('(e)=>getComputedStyle(e).textAlign')=='center'
            assert note.evaluate('(e)=>getComputedStyle(e).position')=='static'
            assert frame().evaluate('window.descriptionExecuted') is None
            # Also sanitize saved HTML at display, rather than trusting storage.
            assert frame().evaluate("()=>assignmentDescriptionHTML('<img src=x onerror=alert(1)><p data-open=evil>Safe</p>').includes('onerror')") is False
            assert frame().evaluate("()=>assignmentDescriptionHTML('<script>alert(1)</script><p><br></p>')")==''
            page.screenshot(path=str(ROOT/'build/assignment-description.png'))
            # Inline links use the normal adjacent-tab opener without navigating the dashboard.
            original_frame_url=frame().url
            with ctx.expect_page() as inline_opened:rich.get_by_role('link',name='Rubric',exact=True).click()
            inline_opened.value.wait_for_url('**/rubric.pdf')
            assert frame().url==original_frame_url
            inline_opened.value.close();page.bring_to_front()
            print('Rich instructions preserve formatting and safe inline links; hostile HTML is removed.',flush=True)
            assert ui.locator('.assignment-back').evaluate('(e)=>getComputedStyle(e).fontWeight==="700" && parseFloat(getComputedStyle(e).fontSize)>=16 && e.offsetHeight>=44')
            assert ui.locator('.assignment-back svg').is_visible()
            page.screenshot(path=str(ROOT/'build/assignment-back.png'))
            page.bring_to_front()
            worker=ctx.service_workers[0]
            source_tab=frame().evaluate('()=>chrome.tabs.getCurrent()')
            # A deferred background tab can emit its page event during the
            # next click. Finish opening this spare tab first, then restore
            # the dashboard before observing the actual Blackboard opener.
            sentinel_page=ctx.new_page()
            sentinel_page.bring_to_front()
            sentinel=worker.evaluate("async id=>(await chrome.tabs.query({windowId:id,active:true}))[0]",source_tab['windowId'])
            assert sentinel['id']!=source_tab['id'] and sentinel['index']>source_tab['index']
            page.bring_to_front()
            def wait_active(tab_id):
                deadline=time.monotonic()+5
                while time.monotonic()<deadline:
                    if worker.evaluate('async id=>{await tabQueue;return (await chrome.tabs.get(id)).active}',tab_id):return
                    page.wait_for_timeout(25)
                raise AssertionError('Expected active tab '+str(tab_id))
            wait_active(source_tab['id'])
            with ctx.expect_page() as opened:ui.locator('[data-open]').first.click()
            native=opened.value;native.locator('#native-submit').wait_for()
            assert native.url.startswith(ORIGIN+'/webapps/assignment/uploadAssignment?')
            assert parse_qs(urlsplit(native.url).query,keep_blank_values=True)=={'content_id':['_a_1'],'course_id':['_10_1'],'group_id':[''],'mode':['view']}
            assert native.locator('#native-submit').is_visible();assert native.locator(DASHBOARD).count()==0
            first_tab=worker.evaluate('()=>chrome.tabs.query({active:true,currentWindow:true}).then(t=>t[0])')
            assert first_tab['windowId']==source_tab['windowId'] and first_tab['index']==source_tab['index']+1
            # Each new link goes immediately beside WhiteBoard, even with older links open.
            page.bring_to_front()
            with ctx.expect_page() as opened_again:ui.locator('[data-open]').first.click()
            newest=opened_again.value;newest.locator('#native-submit').wait_for()
            assert newest.url==native.url
            second_tab=worker.evaluate('()=>chrome.tabs.query({active:true,currentWindow:true}).then(t=>t[0])')
            assert second_tab['index']==source_tab['index']+1
            newest.close();wait_active(source_tab['id'])
            # Reordering the older page gives control back to Chrome's normal close behavior.
            native.bring_to_front()
            worker.evaluate('id=>chrome.tabs.move(id,{index:-1})',first_tab['id'])
            worker.evaluate('()=>tabQueue')
            native.close()
            wait_active(sentinel['id'])
            worker.evaluate('id=>chrome.tabs.remove(id)',sentinel['id'])
            page.bring_to_front()
            print('Links open beside WhiteBoard; closing returns to WhiteBoard unless the tab was moved.',flush=True)
            page.locator('#whiteboard-extension-root > div > button').click()
            assert page.locator('#native-submit').evaluate('(e)=>!e.closest("[inert]")')
            assert page.evaluate("document.documentElement.style.overflow!=='hidden'")
            page.locator('#whiteboard-extension-root > div > button').click();ui.locator('#shell').wait_for()
            print('Exact assignment destinations and Original Blackboard toggle passed.',flush=True)
            # A worker restart must not discard the persisted cache.
            cdp=ctx.new_cdp_session(page);cdp.send('ServiceWorker.enable');cdp.send('ServiceWorker.stopAllWorkers')
            assert frame().evaluate("api('/api/state').then(s=>s.courses.length)")==2
            state['user']='user-b'
            result=frame().evaluate("api('/api/session')")
            assert result['auth_required']
            state['click_probe']=True
            calls.clear()
            page.reload();ui.locator('#shell').wait_for()
            assert frame().evaluate('state.user_name')=='Test Student'
            print('Service-worker restart and account-change detection passed.',flush=True)
            # Keep the attachment reply pending through a real click. The
            # instructions and both inline links must arrive independently.
            frame().wait_for_function("""()=>state.content_nodes.some(n=>n.id==='_10_1:_a_1')
                && state.assignments.some(a=>a.id==='deadline' && !a.details_available)""")
            assert held_attachments
            ui.locator('nav [data-go="/assignments"]').click()
            # A missing table during a route change or an incoming grade
            # does not mean the group is collapsed. Wait for the actual row.
            ui.locator('[data-folder="submitted"][aria-expanded="true"]').wait_for()
            ui.locator('.assignment-name').filter(has_text='Essay').first.click()
            ui.locator('.assignment-description').filter(has_text='Selected instructions').wait_for()
            ui.locator('.sync-status').filter(has_text='Checked 2 of 3 courses. Math').filter(has_text='items checked').wait_for()
            assert frame().evaluate("""()=>!state.job.links_checked && ['/clicked.pdf','/extra-clicked.pdf'].every(path=>
                state.content_nodes.some(n=>n.url.endsWith(path)))""")
            assert len(held_attachments)==1
            held_attachments.pop().fulfill(content_type='application/json',body=json.dumps({
                'results':[{'id':'_handout_1','fileName':'Handout.pdf'}]}))
            finished()
            assert frame().evaluate("""()=>state.assignments.some(a=>a.id==='deadline' &&
                a.description.includes('Selected instructions') && ['/clicked.pdf','/extra-clicked.pdf','/_handout_1/download']
                .every(path=>a.attachments.some(file=>file.url.endsWith(path))))""")
            assert sum(path.endswith('/_10_1/contents/_a_1') for path,_,_ in calls)==1
            state['click_probe']=False
            print('Selecting an assignment loads instructions and embedded links before the attachment list returns.',flush=True)
            state['user']='user-a'
            # Stop a real MV3 worker after it receives a message but before it
            # replies. Exercise both the school page and the dashboard frame.
            for interrupted in ('mode','load','lease','/api/state','/api/progress','/api/ready'):
                ctx.close()
                calls.clear()
                ctx=context(intercept_worker=True)
                page=ctx.pages[0]
                page.on('pageerror',lambda e:errors.append(str(e)))
                worker=ctx.service_workers[0]
                worker.evaluate("""target=>{
                    const original=dispatch;
                    globalThis.interrupted=false;
                    dispatch=async (message,sender)=>{
                        if ((message.path || message.type)!==target) return original(message,sender);
                        // Losing a lease reply after the worker granted it
                        // must still result in only one crawl.
                        if (target==='lease') await original(message,sender);
                        globalThis.interrupted=true;
                        return new Promise(resolve=>{globalThis.heldReply=resolve;});
                    };
                }""",interrupted)
                cdp=ctx.new_cdp_session(page)
                cdp.send('ServiceWorker.enable')
                page.goto(ORIGIN+'/webapps/portal/execute/tabs/tabAction',wait_until='domcontentloaded')
                end=time.monotonic()+30
                while not worker.evaluate('globalThis.interrupted') and time.monotonic()<end:
                    page.wait_for_timeout(50)
                assert worker.evaluate('globalThis.interrupted'),interrupted
                if interrupted not in ('lease','/api/progress'):
                    assert not page.locator(DASHBOARD).is_visible()
                    assert not page.locator('#native-submit').evaluate('(e)=>e.inert || !!e.closest("[inert]")')
                cdp.send('ServiceWorker.stopAllWorkers')
                ui=page.frame_locator(DASHBOARD)
                ui.locator('#shell').wait_for(timeout=30000)
                finished()
                assert page.locator(DASHBOARD).count()==1
                assert frame().evaluate('state.courses.length===2 && !jobError && !state.auth_required')
                assert sum(path.endswith('/memberships') for path,_,_ in calls)==1,calls
                assert not any(path.endswith('/attachments') for path,_,_ in calls),calls
                print('Automatic startup recovery after a dropped',interrupted,'reply reused saved links and a single refresh.',flush=True)
            # Keep the input alive while the scheduled refresh renders new links.
            ui.locator('nav [data-go="/contents"]').click()
            ui.locator('#contents-search').fill('supplement')
            state['link_probe']=True
            frame().evaluate('refreshNow(true)');finished()
            assert frame().evaluate("document.activeElement?.id==='contents-search' && document.activeElement.value==='supplement'")
            links=frame().evaluate('state.content_nodes.filter(n=>n.course_id==="_10_1").map(n=>n.url)')
            for name in ('extra-folder.pdf','extra-assignment.pdf','file-body.pdf','file-note.pdf','rubric.pdf'):
                assert ORIGIN+'/'+name in links,name
            assert frame().evaluate('state.assignments.find(a=>a.id==="deadline").attachments.some(a=>a.url.endsWith("/extra-assignment.pdf"))')
            assert frame().evaluate('state.content_nodes.some(n=>n.source_id==="_link_file"&&n.url.endsWith("/download"))')
            assert frame().evaluate('state.job.timings.file_links <= state.job.timings.complete')
            print('Links from folder, file and assignment descriptions, direct downloads and live search focus passed.',flush=True)
            state['native_group']=True;calls.clear()
            frame().evaluate('refreshNow()');finished()
            assert frame().evaluate('state.job.metrics.folder_items')==2
            assert frame().evaluate('state.content_nodes.some(n=>n.name==="Paper.pdf"&&n.url.endsWith("/paper.pdf?download=1&v=2"))')
            assert frame().evaluate('state.content_nodes.filter(n=>n.url.endsWith("/embedded.pdf")).length')==4
            assert not frame().evaluate('state.content_nodes.some(n=>n.url.includes("unrelated.example"))')
            assert not page.evaluate('!!window.fakeFolderExecuted')
            assert sorted(path.split('/')[-2] for path,_,_ in calls if path.endswith('/attachments') and '_batch_' in path)==['_batch_missing','_batch_unsafe']
            assert len([path for path,_,_ in calls if path.endswith('/listContent.jsp')])==1
            print('Inert folder attachment parsing, individual fallback and links in bodies passed.',flush=True)
            ui.locator('nav [data-go="/settings"]').click()
            ui.locator('#refresh-measurements summary').click()
            frame().evaluate('render()')
            assert ui.locator('#refresh-measurements').evaluate('panel=>panel.open')
            assert '2 items checked through folder listings' in ui.locator('#refresh-measurements').inner_text()
            assert 'Time waiting for the last course' in ui.locator('#refresh-measurements').inner_text()
            # A longer interruption must leave one of the two interfaces
            # usable. Manual frame recovery reuses the existing account.
            ctx.close()
            calls.clear()
            ctx=context(intercept_worker=True)
            page=ctx.pages[0]
            page.on('pageerror',lambda e:errors.append(str(e)))
            worker=ctx.service_workers[0]
            worker.evaluate("""()=>{
                const original=dispatch;
                globalThis.disconnectedPath='/api/ready';
                dispatch=async (message,sender)=>{
                    if (message.path===disconnectedPath) {
                        if (message.path==='/api/ready')
                            globalThis.deliverLate=()=>original(message,sender);
                        throw Error('The message port closed before a response was received.');
                    }
                    if (message.path==='/api/ready') {
                        await deliverLate();
                        await new Promise(resolve=>{globalThis.allowReady=resolve;});
                    }
                    return original(message,sender);
                };
            }""")
            page.goto(ORIGIN+'/webapps/portal/execute/tabs/tabAction')
            ui=page.frame_locator(DASHBOARD)
            ui.locator('#shell').wait_for(state='attached')
            ui.locator('#page-body .banner').filter(has_text='could not reconnect').wait_for(state='attached')
            assert not page.locator(DASHBOARD).is_visible()
            assert not page.locator('#native-submit').evaluate('(e)=>e.inert || !!e.closest("[inert]")')
            worker.evaluate("disconnectedPath='/api/progress'")
            page.locator('#whiteboard-extension-root > div > button').click()
            # A delayed ready message from the removed frame must not
            # cover Blackboard with a replacement that is still starting.
            end=time.monotonic()+10
            while not worker.evaluate("!!globalThis.allowReady") and time.monotonic()<end:
                page.wait_for_timeout(50)
            assert worker.evaluate("!!globalThis.allowReady")
            assert not page.locator(DASHBOARD).is_visible()
            assert not page.locator('#native-submit').evaluate('(e)=>e.inert || !!e.closest("[inert]")')
            worker.evaluate('allowReady()')
            ui.locator('#shell').wait_for()
            ui.locator('#page-body .banner').filter(has_text='could not reconnect').wait_for()
            assert frame().evaluate('!loading && !busy')
            assert not ui.locator('.sync-progress').count()
            assert frame().evaluate('state.has_snapshot && state.courses.length===2 && !state.auth_required')
            assert not ui.locator('#extension-retry').count()
            assert sum(path.endswith('/memberships') for path,_,_ in calls)==1,calls
            worker.evaluate("disconnectedPath=''")
            ui.locator('#refresh').click()
            finished()
            assert frame().evaluate('!jobError && state.content_nodes.length>0')
            print('A longer interruption leaves native controls or the verified dashboard available for a manual retry.',flush=True)
            state['user']=None;page.reload();page.locator('#whiteboard-extension-root').wait_for()
            page.wait_for_function("()=>document.querySelector('#whiteboard-extension-root').textContent.includes('Sign in')")
            assert page.locator('#native-submit').is_visible();assert page.locator(DASHBOARD).count()==0
            assert page.locator(STARTUP).count()==0
            assert not errors,errors
            ctx.close()
            print('Browser restart cache reuse and signed-out native fallback passed.',flush=True)

if __name__=='__main__':main()
