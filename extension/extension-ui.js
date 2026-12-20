/* Browser-specific chrome; the desktop renderer and page interactions are shared. */
loginView = function() {
  return `<div class="login"><div class="card"><h2>WhiteBoard for Blackboard</h2>
    <p>${escapeHtml(jobError || 'Sign in on Blackboard, then WhiteBoard will open automatically.')}</p>
    <button class="fill-btn" id="extension-native">Open Original Blackboard</button>
    <button class="outline-btn" id="extension-retry">Retry connection</button></div></div>`;
};
const desktopSettingsView = settingsView;
settingsView = function() {
  const container=document.createElement('div');container.innerHTML=desktopSettingsView();
  // Hide unavailable desktop-only capabilities, rather than display inert controls.
  for(const id of ['page-opener','google-signin']) {
    const card=container.querySelector('#'+id)?.closest('.card');
    if(card){if(card.previousElementSibling?.matches('h2'))card.previousElementSibling.remove();card.remove();}
  }
  const storage=container.querySelector('#inspect-storage')?.closest('.card');
  if(storage)storage.remove();
  const refresh=container.querySelector('#full-refresh')?.closest('.card');
  if(refresh)refresh.innerHTML=`<p>Course data is stored locally in this browser profile. Refresh reuses unchanged records; Full refresh checks all details. No school passwords are collected.</p><button class="outline-btn" id="full-refresh" ${loading?'disabled':''}>Full refresh</button><button class="outline-btn" id="extension-clear" ${loading?'disabled':''}>Clear cached course data</button><p>Native Blackboard handles submissions, tests and downloads. Google Calendar sync and folder ZIP downloads are not included in this extension preview.</p>`;
  const loadFilter=container.querySelector('#load-filter');if(loadFilter)loadFilter.closest('label').remove();
  return container.innerHTML;
};
const desktopShellFrame=shellFrame;
shellFrame=function(){const container=document.createElement('div');container.innerHTML=desktopShellFrame();container.querySelector('#load-filter')?.closest('label')?.remove();return container.innerHTML;};
const desktopContentsView=contentsView;
contentsView=function(){
  const container=document.createElement('div');container.innerHTML=desktopContentsView();
  container.querySelector('#contents-download')?.remove();
  const intro=container.querySelector('h2 + p');
  if(intro)intro.textContent='Click a folder name to browse it here. Use the open icon beside a course, folder or file to open it in a new tab.';
  return container.innerHTML;
};
const desktopSelectionSummary=contentsSelectionSummary;
contentsSelectionSummary=function(){return desktopSelectionSummary().replace('download or open','open');};
document.addEventListener('click',event=>{
  const button=event.target.closest('button');if(!button)return;
  if(button.id==='logout'||button.id==='extension-native') {
    event.stopImmediatePropagation();api('/api/native',{}).catch(showError);
  } else if(button.id==='extension-retry') {
    event.stopImmediatePropagation();location.reload();
  } else if(button.id==='extension-clear') {
    event.stopImmediatePropagation();
    if(confirm('Clear this account’s cached courses, grades and file index? Your Blackboard session and preferences will remain.'))
      api('/api/storage/clear',{}).then(()=>location.reload()).catch(showError);
  }
},true);
const desktopPaintChrome=paintChrome;
paintChrome=function(){desktopPaintChrome();const logout=document.getElementById('logout');if(logout)logout.textContent='Original Blackboard / sign out';};
// Browser performance marks stay inside this dashboard. They distinguish
// the first frame with links from crawler completion and test polling delays.
let dashboardReady=false,framePending=false,displayedJob='';
const firstFrames=new Set();
function trackDisplay(){
  if(!dashboardReady||framePending||document.hidden)return;
  framePending=true;
  requestAnimationFrame(()=>{
    framePending=false;
    if(document.hidden||!document.getElementById('shell')||!state?.extension||state.auth_required)return;
    const first=name=>{
      if(firstFrames.has(name))return;
      firstFrames.add(name);
      performance.mark('whiteboard-'+name);
    };
    first('dashboard');
    if(state.assignments.length)first('assignments');
    if(!firstFrames.has('files')&&state.content_nodes.some(n=>n.kind==='file'&&n.url))first('files');
    if(state.job?.links_checked&&displayedJob!==state.job.id){
      first('checked');
      displayedJob=state.job.id;
      api('/api/links-displayed',{id:displayedJob}).catch(()=>{displayedJob='';});
    }
  });
}
document.addEventListener('visibilitychange',trackDisplay);
// Send identifiers only. Navigation never supplies a request URL to the crawler.
let lastPriority='';
const dashboardPaintPage=paintPage;
paintPage=function(){
  dashboardPaintPage();
  trackDisplay();
  const focus={};
  if(route.startsWith('/assignments/')){
    focus.assignment=decodeURIComponent(route.slice('/assignments/'.length));
    const work=state.assignments.find(a=>a.id===focus.assignment);
    if(work){focus.cid=work.course_id;focus.iid=work.content_id;}
  }
  else if(route.startsWith('/courses/'))focus.cid=decodeURIComponent(route.slice('/courses/'.length));
  else if(route==='/contents'&&!contentsOnlySelected){
    const key=contentsPath.at(-1);
    if(key?.startsWith('course:'))focus.cid=key.slice(7);
    else if(key){
      const node=ensureContentIndex().byId.get(key);
      if(node){focus.cid=node.course_id;focus.iid=node.source_id;}
    }
  }
  const priority=JSON.stringify(focus);
  if(priority!==lastPriority){
    lastPriority=priority;
    api('/api/priority',focus).catch(()=>{lastPriority='';});
  }
};
async function extensionStart(){
  try{await boot();}
  catch(error){
    state={has_snapshot:false};
    showError(error);
  }
  // Paint the measured progress before the startup indicator goes away.
  const initialJob=!needsLogin()&&state.job?.busy?state.job:null;
  if(initialJob)beginLoading('refresh',initialJob.message,initialJob);
  await api('/api/ready',{});
  dashboardReady=true;
  trackDisplay();
  if(needsLogin())return;
  // The initial snapshot can already identify a running refresh. Join it
  // directly so the first progress read also gets pollJob's recovery path.
  const job=initialJob||await api('/api/progress');
  if(job.busy){
    if(!initialJob)beginLoading('refresh',job.message,job);
    await pollJob();
  }
  else if(state.job?.revision!==job.revision||state.job?.busy){
    await loadState();render();
  }
}
extensionStart().catch(error=>{
  // Losing a progress reply does not invalidate the account that supplied
  // the dashboard. Leave its verified links usable with a connection warning.
  loading=null;
  busy=false;
  showError(error);
});
