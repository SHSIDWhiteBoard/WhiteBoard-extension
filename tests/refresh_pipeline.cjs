/* Deterministic refresh tests. Gates stand in for slow school replies, so
   these exercise the order of published results without wall-clock races. */
const assert = require('node:assert/strict');
globalThis.WB_CONFIG={version:'fixture'};
globalThis.crypto ||= require('node:crypto').webcrypto;
globalThis.DOMParser=class {
  parseFromString(text){
    // Rich HTML is tested by the real Chromium verifier.
    assert(!text.includes('<'));
    return {body:{textContent:text},querySelectorAll:()=>[]};
  }
};
require('../extension/core.js');
require('../extension/refresh-queue.js');
require('../extension/crawler.js');
const origin='https://school.example';
const current=Math.floor(Date.now()/1000)-10;
const iso=seconds=>new Date(seconds*1000).toISOString();
const json=items=>({status:200,data:{results:items}});
const content=(id,type='file',time=current)=>({id,title:id,modified:iso(time),
  contentHandler:{id:'resource/x-bb-'+type}});
function fixture(){
  const writes=[],log=[];
  const e=new WBCrawler(origin,async message=>{
    log.push(message.type);
    if(message.type==='save')writes.push(structuredClone(message));
    return {acquired:true};
  });
  e.user='student';e.model.user=e.user;e.identity=async()=>({id:e.user});
  e.started=performance.now();
  e.model.stats={reused:0,added:0,changed:0,removed:0,pending_removal:0};
  return {e,writes,log};
}
function gate(){
  let resolve;
  const wait=new Promise(done=>resolve=done);
  return {resolve,wait};
}
async function until(test,label){
  for(let n=0;n<100;n++){
    if(test())return;
    await new Promise(done=>setImmediate(done));
  }
  assert.fail(label);
}

function descriptionParsing(){
  const parser=globalThis.DOMParser,parsed=[];
  const body='<p>Reading</p>',description='<p>Calendar</p>';
  const raw={id:'essay',body:{rawText:body},description,extraDescriptions:[body,description]};
  globalThis.DOMParser=class {
    parseFromString(html){
      parsed.push(html);
      const name=html===body?'Reading':'Calendar';
      return {body:{textContent:name},querySelectorAll:selector=>selector.includes('a[href]')?
        [{textContent:name,getAttribute:k=>k==='href'?'/'+name+'.pdf':null}]:[]};
    }
  };
  try{
    const item=WBCore.node(raw,'math',origin);
    assert.deepEqual(parsed,[body,description]);
    assert.equal(item.description,'Reading');
    assert.equal(item.description_html,body);
    assert.deepEqual(item.attachments.map(a=>a.name),['Reading','Calendar']);
    parsed.length=0;
    const [day]=WBCore.calendar([raw],[],origin);
    assert.deepEqual(parsed,[body,description]);
    assert.equal(day.description,'Calendar');
    assert.equal(day.description_html,description);
    assert.deepEqual(day.attachments,item.attachments);
  }finally{globalThis.DOMParser=parser;}
  console.log('Each distinct description is parsed once, with both link sets and the correct primary text retained.');
}

async function displayPriority(){
  const {e}=fixture(),saved=globalThis.document;
  globalThis.document={hidden:false};
  try{
    const file={course_id:'math',kind:'file',url:origin+'/reading.pdf',size:null};
    e.model.nodes=[file];
    e.dashboardAttached=true;
    e.job={id:'current',links_checked:true,timings:{},percent:.82,revision:1};
    let reads=0;
    e.request=async()=>{reads++;return {status:200,headers:{'content-length':'42','content-type':'application/pdf'}};};
    const pending=e.checkSizes();
    await e.action('/api/links-displayed',{id:'earlier'});
    assert(!reads&&e.resumeSizes,'Ignore a stale frame from an earlier job');
    await e.action('/api/links-displayed',{id:'current'});
    await pending;
    assert.equal(file.size,42);
    assert.equal(reads,1);
    assert.equal(e.resumeSizes,null);
    assert(Number.isFinite(e.job.timings.links_displayed));

    // Simulate expiry of the initial grace period. A slow frame should
    // still have room to start while background work makes progress.
    e.job.timings={};e.job.percent=.82;
    const held=gate(),next=gate();
    e.model.nodes=Array.from({length:15},(_,i)=>({...file,size:null,size_checked:0,url:origin+'/test'+i+'.pdf'}));
    reads=0;
    e.request=async()=>{
      ++reads;
      await (reads===1?held:next).wait;
      return {status:403,headers:{}};
    };
    const slow=e.checkSizes();
    e.resumeSizes();
    await until(()=>reads>0,'A missing frame blocked all size checks');
    assert.equal(reads,1,'Size checks monopolized the connection before the dashboard appeared');
    e.job.busy=true;
    assert.match(e.localProgress().message,/file sizes in the background · 0 of 15/);
    assert.equal(e.localProgress().percent,.82);
    await e.action('/api/links-displayed',{id:'current'});
    held.resolve();
    await until(()=>reads===11,'Size probes did not resume after display');
    assert.match(e.localProgress().message,/1 of 15/);
    assert.equal(e.localProgress().percent,.83);
    assert.equal(e.job.revision,1,'Small progress changes must not force new dashboard snapshots');
    next.resolve();
    await slow;
    assert.equal(reads,15);
    assert.equal(e.localProgress().percent,.97,'Leave room for the final account save');
    e.job.timings={};
    globalThis.document.hidden=true;
    await e.waitForLinkDisplay();
    assert.equal(e.resumeSizes,null,'A hidden tab should not wait for animation frames');
    globalThis.document.hidden=false;
    e.running=Promise.resolve();
    const cancelled=e.waitForLinkDisplay();
    e.cancel();
    await assert.rejects(cancelled,/cancelled/);
    assert.equal(e.resumeSizes,null);
  }finally{
    if(saved)globalThis.document=saved;
    else delete globalThis.document;
  }
  console.log('Size probes yield to the first updated frame, ignore stale signals and release on cancel or in hidden tabs.');
}

async function progressive(){
  const {e,writes,log}=fixture();
  const enrollment=gate(),slowCourse=gate(),slowCalendar=gate(),grades=gate(),sizes=gate(),requests=[];
  const due={id:'due',courseId:'slow',contentId:'essay',title:'Essay',type:'assignment',
    contentHandler:'resource/x-bb-assignment',startDate:iso(current+3000)};
  e.request=async path=>{
    const url=new URL(path,origin),p=url.pathname;
    requests.push(p);
    if(p.endsWith('/memberships')){await enrollment.wait;return json(['slow','fast'].map(id=>({id,course:{id,name:id}})));}
    if(p.endsWith('/dueDateCalendarItems'))return json([due]);
    if(p.endsWith('/calendarItems'))await slowCalendar.wait;
    if(p.includes('/calendars/'))return json([]);
    if(p.endsWith('/slow/contents')){await slowCourse.wait;return json([content('essay','assignment')]);}
    if(p.endsWith('/fast/contents'))return json([{...content('guide'),body:''}]);
    if(p.endsWith('/contents/essay'))return {status:200,data:{...content('essay','assignment'),body:'Start with Chapter 2'}};
    if(p.endsWith('/guide/attachments'))return json([{id:'a',fileName:'Guide.pdf'}]);
    if(p.endsWith('/essay/attachments'))return json([{id:'b',fileName:'Essay.pdf'}]);
    throw Error('Unexpected request '+p);
  };
  e.courseGrades=async()=>{await grades.wait;return [];};
  e.checkSizes=()=>sizes.wait;
  await e.refresh();
  await until(()=>requests.some(url=>url.endsWith('/dueDateCalendarItems')),'Calendar waited for the enrollment list');
  assert.equal(e.model.deadlines.length,0,'Associate dates only after memberships load');
  assert.equal(e.localProgress().percent,.05);
  enrollment.resolve();
  await until(()=>e.model.cache.fast&&e.model.deadlines.length,'Fast links and due dates waited for another branch');
  assert(e.state().content_nodes.some(n=>n.name==='Guide.pdf'&&n.url.endsWith('/a/download')));
  assert.equal(e.state().assignments.length,1);
  assert(!e.job.links_checked);
  assert.equal(Math.round(e.localProgress().percent*100),45,'One of two course checks');
  assert.equal(writes.length,0);
  const wait={id:e.job.id,revision:e.job.revision};
  const clicked=e.action('/api/progress',{wait});
  assert(e.progressWait);
  const sameWait=e.progressWait;
  const second=e.action('/api/progress',{wait});
  assert.equal(e.progressWait,sameWait);
  await e.action('/api/priority',{assignment:'due'});
  await until(()=>e.state().assignments[0].description==='Start with Chapter 2','Selected assignment was not promoted');
  assert.equal(e.progressWait,null,'The selected description must wake the dashboard without waiting for a timer');
  await Promise.all([clicked,second]);
  const missed=e.action('/api/progress',{wait});
  assert.equal(e.progressWait,null,'A click during rendering must skip the next wait');
  await missed;
  assert.equal(e.model.cache.slow,undefined,'A preview must not become a saved record');
  const before=e.state();
  const first=await e.action('/api/state',{calendar_references:true});
  assert(!first.content_courses&&first.content_nodes.length);
  assert(first.calendar_references&&!first.assignments);
  assert.deepEqual(first.home_due,[0]);
  assert.equal(first.calendar[0].description,'Start with Chapter 2');
  assert.equal(JSON.stringify(first).split('Start with Chapter 2').length-1,3,
    'One plain description, one HTML description and one searchable content row');
  const compact=await e.action('/api/state',{content_token:before.content_token,calendar_references:true});
  assert.equal(compact.assignments,undefined);
  assert.equal(compact.calendar[0].cached_details,true);
  assert.equal(compact.calendar[0].description,undefined);
  assert.deepEqual(compact.home_due,[0]);
  assert.equal(e.state().assignments[0].description,'Start with Chapter 2','Packing a view cannot mutate the evidence');
  slowCourse.resolve();
  await until(()=>e.model.cache.slow,'Slow course did not resolve');
  const updated=e.dashboard(before.content_token);
  assert.deepEqual(e.dashboard().course_pages.slow.upcoming,[0]);
  assert(!updated.calendar[0].cached_details);
  assert.equal(updated.calendar[0].description,'Start with Chapter 2');
  assert(updated.calendar[0].attachments.some(a=>a.url.endsWith('/b/download')));
  const beforeCalendar=updated.content_token;
  assert(!e.job.links_checked,'Do not report all links checked before the last calendar reply');
  assert.match((await e.progress()).message,/Waiting for calendar dates/);
  const checked=e.action('/api/progress',{wait:{id:e.job.id,revision:e.job.revision}});
  assert(e.progressWait);
  slowCalendar.resolve();
  await until(()=>e.job.links_checked,'Grades or sizes blocked link completion');
  assert.equal(e.progressWait,null,'The last link must wake the dashboard');
  assert((await checked).links_checked);
  assert(e.job.busy);
  assert.equal(e.localProgress().percent,.82);
  assert(e.state().assignments[0].attachments.some(a=>a.url.endsWith('/b/download')));
  assert(!e.dashboard(beforeCalendar).calendar[0].cached_details,'A new calendar snapshot must supply its own details');
  assert.equal(requests.filter(p=>p.endsWith('/contents/essay')).length,1,'A click and crawl share one detail request');
  assert.equal(e.state().content_notifications.length,0);
  assert(e.job.timings.file_links>=e.job.timings.first_file);
  sizes.resolve();grades.resolve();await e.running;
  assert.equal(e.job.error,'');
  assert.equal(e.job.percent,1);
  assert(e.model.files_indexed);
  assert(writes.length<=2);
  assert.equal(log.at(-1),'release');
  assert.equal(e.previews.size,0);
  assert.equal(e.detailRequests.size,0);
  console.log('Calendar, slow course, foreground assignment, grades, file links and sizes progress independently.');
}

async function lastCourseProgress(){
  const {e,writes}=fixture(),folder=gate(),attachment=gate();
  const courses=Array.from({length:41},(_,i)=>({id:'fast'+i,name:'Finished '+i}));
  courses.push({id:'slow',name:'Music & Art'});
  e.firstList=async()=>({complete:true,items:courses});
  e.courseGrades=async()=>[];
  e.checkSizes=async()=>{};
  e.request=async path=>{
    const p=new URL(path,origin).pathname;
    if(p.endsWith('/slow/contents'))return json(['early','late'].map(id=>({...content(id,'folder'),body:''})));
    if(p.endsWith('/late/children')){
      await folder.wait;
      return json([{...content('essay','assignment'),body:'Instructions'}]);
    }
    if(p.endsWith('/essay/attachments')){
      await attachment.wait;
      return json([{id:'file',fileName:'Prompt.pdf'}]);
    }
    return json([]);
  };
  await e.refresh();
  await until(()=>e.localProgress().message.includes('1 folder checked')&&e.linkProgress.remaining.size===1,
    'Missing final folder progress');
  const oldRevision=e.job.revision;
  e.linkProgress.since-=3000;
  const progress=()=>e.action('/api/progress',{});
  assert.match((await progress()).message,/Checked 41 of 42 courses\. Music & Art · 1 folder checked · \d+ s/);
  assert.equal(e.job.revision,oldRevision,'Elapsed time should not invalidate the dashboard');
  e.queue.pauseUntil=Date.now()+30000;
  assert.match((await progress()).message,/Blackboard requested a pause/);
  e.queue.pauseUntil=0;
  folder.resolve();
  await until(()=>e.localProgress().message.includes('2 of 3 items checked'),'Missing final item progress');
  assert(!e.job.links_checked&&!e.model.cache.slow);
  assert(e.state().content_nodes.some(n=>n.name==='essay'));
  attachment.resolve();await e.running;
  assert.equal(e.job.error,'');
  assert(e.job.links_checked&&e.job.timings.last_course_wait>=3);
  assert(e.model.nodes.some(n=>n.name==='Prompt.pdf'));
  assert(!e.linkProgress&&!e.sizeProgress);
  assert(!JSON.stringify(e.job).includes('Music & Art'),'Keep course names out of refresh measurements');
  assert(!writes.some(w=>JSON.stringify(w).includes('last_course_wait')));
  console.log('At 41 of 42, real folder and item progress, wait time and server pauses update until the last URL arrives.');
}

async function stalledLink(){
  const {e}=fixture(),saved={fetch:globalThis.fetch,document:globalThis.document,
    setTimeout:globalThis.setTimeout,clearTimeout:globalThis.clearTimeout};
  const timers=new Set(),signals=[];
  const fire=ms=>{
    const timer=[...timers].find(t=>t.ms===ms);
    assert(timer,'Missing '+ms+' ms timer');
    timers.delete(timer);timer.fn();
  };
  const path='/learn/api/public/v1/courses/slow/contents';
  const pending=new Map([['slow',{}],['fast',{}]]);
  e.linkProgress={quickRetry:true,remaining:pending};
  e.sleep=async()=>{};
  try{
    globalThis.document={cookie:'',hidden:false};
    globalThis.setTimeout=(fn,ms)=>{const timer={fn,ms};timers.add(timer);return timer;};
    globalThis.clearTimeout=timer=>timers.delete(timer);
    globalThis.fetch=async(url,{signal})=>{
      signals.push(signal);
      if(signals.length===1)await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)));
      return {status:200,body:null};
    };
    const request=e.request(path);
    await until(()=>signals.length===1,'Missing course request');
    fire(6000);
    assert(!signals[0].aborted,'Another course is still running');
    pending.delete('fast');
    document.hidden=true;fire(1000);
    assert(!signals[0].aborted,'Suspended tabs should not prompt a retry');
    document.hidden=false;
    e.queue.pauseUntil=Date.now()+60000;fire(1000);
    assert(!signals[0].aborted,'Honor server pauses');
    e.queue.pauseUntil=0;
    const other={kind:'grades'};
    await e.queue.acquire(other);
    fire(1000);
    assert(!signals[0].aborted,'Wait for other requests to drain');
    e.queue.release(other,'grades',0,200,100);
    fire(1000);
    assert(signals[0].aborted);
    assert.equal((await request).status,200);
    assert.equal(signals.length,2);
    assert.equal(e.queue.metrics.classes.inventory.retries,1);
    assert(e.queue.metrics.stalled_link_retry);
    assert.equal(timers.size,0);
    assert(!e.watchLastLink({kind:'inventory',cid:'slow'},new AbortController()),'One early retry per refresh');
    e.linkProgress.quickRetry=true;
    assert(!e.watchLastLink({kind:'grades',cid:'slow'},new AbortController()));
    const body=gate(),data=gate();
    globalThis.fetch=async()=>({status:200,body:{getReader:()=>({
      async read(){body.resolve();await data.wait;return {done:true};},cancel(){}
    })}});
    const reading=e.request(path);
    await body.wait;
    assert.deepEqual([...timers].map(t=>t.ms),[25000],'Only the usual timeout applies once headers arrive');
    data.resolve();await reading;
    assert.equal(e.controllers.size,0);
    assert.equal(timers.size,0);
  }finally{
    Object.assign(globalThis,saved);
    if(!saved.document)delete globalThis.document;
  }
  console.log('Only one isolated, unanswered link read retries early. Pauses, hidden tabs and streaming replies are protected.');
}

async function renewedCoursePriority(){
  const {e}=fixture(),next=gate(),calendar=gate();
  const ancient=current-500*86400;
  e.firstList=async()=>({complete:true,items:[
    {id:'ordinary'},{id:'recent',modified:iso(current)},
    {id:'renewed',modified:iso(ancient)},{id:'dormant',modified:iso(ancient)}
  ]});
  e.courseGrades=async()=>[];
  e.checkSizes=async()=>{};
  const priorities=[];
  e.request=async path=>{
    const url=new URL(path,origin),p=url.pathname;
    if(p.includes('/calendars/')){await calendar.wait;return json([]);}
    if(!p.endsWith('/renewed/contents'))return json([]);
    priorities.push(e.courseRanks.get('renewed'));
    if(url.searchParams.has('offset')){await next.wait;return json([]);}
    const page=json([{...content('returning','document'),body:'New reading'}]);
    page.data.paging={nextPage:path+'&offset=1'};
    return page;
  };
  await e.refresh();
  await until(()=>priorities.length===2,'Missing follow-up page');
  assert.deepEqual(priorities,[5,3],'Fresh content must promote subsequent requests immediately');
  const score=(cid,kind)=>e.requestPriority({cid,kind});
  assert(score('recent','inventory')<score('ordinary','inventory'));
  assert(score('ordinary','inventory')<score('dormant','inventory'));
  assert(score('dormant','inventory')<score('ordinary','attachments'));
  calendar.resolve();
  await until(()=>e.job.timings.deadlines!=null,'Missing calendar update');
  assert.equal(e.courseRanks.get('renewed'),3,'Late calendar data must retain the new priority');
  next.resolve();await e.running;
  assert.equal(e.job.error,'');
  assert(e.model.cache.renewed.records.returning);
  assert(!e.model.cache.dormant);
  assert.equal(e.observedActivity.size,0);
  console.log('Old enrollments get checked before attachment backlogs and fresh material promotes unfinished courses.');
}

async function foregroundDuringBulk(){
  for(const stale of [false,true]){
    const {e}=fixture(),inventory=gate(),bulk=gate(),received=gate();
    const task=content('lab','assignment'),other=content('notes','document');
    const due={id:'due',courseId:'science',contentId:'lab',title:'Lab',type:'assignment',start:iso(current+3000)};
    e.firstList=async()=>({complete:true,items:[{id:'science',name:'Science'}]});
    e.courseGrades=async()=>[];
    e.checkSizes=async()=>{};
    let details=0;
    e.request=async path=>{
      const p=new URL(path,origin).pathname;
      if(p.endsWith('/dueDateCalendarItems'))return json([due]);
      if(p.includes('/calendars/')||p.endsWith('/attachments'))return json([]);
      if(p.endsWith('/contents/lab')){
        details++;
        return {status:200,data:{...task,modified:iso(stale?current-1:current),body:'Opened instructions'}};
      }
      if(p.includes('/public/')){await inventory.wait;return json([task,other]);}
      received.resolve();
      await bulk.wait;
      return json([task,other].map(row=>({...row,courseId:'science',
        body:{rawText:stale?'Updated instructions':''}})));
    };
    await e.refresh();
    await until(()=>e.model.deadlines.length,'Calendar was delayed');
    e.setFocus({assignment:'due'});
    await until(()=>e.state().assignments[0].description==='Opened instructions','First click did not load instructions');
    inventory.resolve();
    await received.wait;
    assert.equal(e.state().assignments[0].description,'Opened instructions','Placeholder replaced an open assignment');
    bulk.resolve();
    await e.running;
    assert.equal(details,1);
    assert.equal(e.job.error,'');
    assert.equal(e.state().assignments[0].description,stale?'Updated instructions':'Opened instructions');
    assert(e.model.cache.science.records.lab.verified);
  }
  console.log('An open assignment retains its instructions through late inventories and discards obsolete click responses.');
}

async function clickWhileAttachmentsLoad(){
  for(const order of ['detail first','attachment first','changed']){
    const {e}=fixture(),started=gate(),files=gate(),detail=gate();
    const raw={...content('essay','assignment'),body:''};
    const due={id:'work',courseId:'english',contentId:'essay',title:'Essay',type:'assignment'};
    let reads=0;
    e.firstList=async()=>({complete:true,items:[{id:'english',name:'English'}]});
    e.courseGrades=async()=>[];
    e.checkSizes=async()=>{};
    e.request=async path=>{
      const p=new URL(path,origin).pathname;
      if(p.endsWith('/dueDateCalendarItems'))return json([due]);
      if(p.includes('/calendars/'))return json([]);
      if(p.endsWith('/contents'))return json([raw]);
      if(p.endsWith('/attachments')){
        started.resolve();
        await files.wait;
        return json([{id:'file',fileName:'handout.pdf'}]);
      }
      if(p.endsWith('/contents/essay')){
        reads++;
        await detail.wait;
        return {status:200,data:{...raw,body:'Instructions',modified:order==='changed'?iso(current-1):raw.modified}};
      }
      assert.fail('Unexpected request');
    };
    await e.refresh();
    await started.wait;
    await e.action('/api/priority',{assignment:'work'});
    assert.equal(reads,1);
    if(order==='detail first'){
      detail.resolve();
      await until(()=>e.state().assignments[0].description==='Instructions','Click did not populate the open assignment');
    }
    files.resolve();
    await new Promise(done=>setImmediate(done));
    if(order!=='detail first')assert(!e.job.links_checked,'Link discovery skipped a requested description');
    detail.resolve();
    await e.running;
    assert.equal(e.job.error,'');
    assert.equal(e.state().assignments[0].description,order==='changed'?'':'Instructions');
    assert.equal(e.model.cache.english.records.essay.nodes[0].description,order==='changed'?'':'Instructions');
    assert(e.state().assignments[0].attachments.some(n=>n.url.endsWith('/file/download')));
    assert.equal(reads,1);
  }
  console.log('Late assignment clicks share the attachment check and preserve the matching instructions.');
}

async function confirmedEmptyInstructions(){
  const {e}=fixture(),other=gate();
  e.firstList=async()=>({complete:true,items:[{id:'math',name:'Math'}]});
  e.courseGrades=async()=>[];
  e.checkSizes=async()=>{};
  const due={id:'due',courseId:'math',contentId:'test',title:'Test',type:'assignment'};
  const rows=['test','slow'].map(id=>({...content(id,'assignment'),body:''}));
  let details=0;
  e.request=async path=>{
    const p=new URL(path,origin).pathname;
    if(p.endsWith('/dueDateCalendarItems'))return json([due]);
    if(p.includes('/calendars/'))return json([]);
    if(p.endsWith('/contents'))return json(rows);
    if(p.endsWith('/slow/attachments'))await other.wait;
    if(p.endsWith('/attachments'))return json([]);
    details++;
    return {status:404};
  };
  await e.refresh();
  await until(()=>e.state().assignments[0]?.details_available,'Confirmed empty instructions still showed a spinner');
  assert(!e.job.links_checked);
  await e.action('/api/priority',{assignment:'due'});
  other.resolve();
  await e.running;
  assert.equal(e.job.error,'');
  assert.equal(details,0);
  console.log('Empty instructions stop loading before unrelated items in the same course finish.');
}

async function columnLinks(){
  const {e}=fixture(),course={id:'class',name:'Class'};
  const classWork=(id,gradeColumnId)=>({...content(id,'assignment'),title:'Quiz',body:'Task '+id,
    contentHandler:{id:'resource/x-bb-assignment',gradeColumnId}});
  const quiz=classWork('new','_41_1');
  const rows=[classWork('old','_40_1'),quiz];
  const survey={...content('survey'),title:'Survey',contentHandler:undefined,hasGradebookColumns:true,body:'Your answers',
    url:origin+'/webapps/blackboard/execute/displayIndividualContent?course_id=class&content_id=survey'};
  const audio={...content('media'),contentHandler:undefined,body:'Recording'};
  const native=(row,type)=>({...row,courseId:'class',contentHandler:'resource/x-bb-'+type,
    contentDetail:{'resource/x-bb-asmt-survey-link':{survey:{gradingColumn:{id:'_42_1',private:'private-field'}}}}});
  const hidden=[native(survey,'asmt-survey-link'),native(audio,'audio')];
  e.model.courses=[course];
  const due=(itemSourceId,title,extra)=>({itemSourceId,title,calendarId:course.id,
    itemSourceType:'blackboard.platform.gradebook2.GradableItem',...extra});
  e.model.deadlines=WBCore.calendar([due('_41_1','Revised title'),due('_42_1','Feedback'),
    due('_99_1','Quiz'),due('_40_1','Quiz',{contentId:'new'})],[course],origin);
  const calls=[];
  e.request=async path=>{
    const p=new URL(path,origin).pathname;calls.push(p);
    if(p.endsWith('/contents'))return json(p.includes('/public/')?[...rows,survey,audio]:hidden);
    if(p.endsWith('/attachments'))return json([]);
    assert.fail('Unexpected request');
  };
  await e.course(course,false);
  const assignments=e.state().assignments;
  assert.equal(assignments[0].content_id,'new');
  assert.equal(assignments[0].description,'Task new');
  assert.equal(assignments[1].content_id,'survey');
  assert.equal(assignments[1].description,'Your answers');
  assert.equal(assignments[1].url,origin+'/webapps/blackboard/content/launchAssessment.jsp?course_id=class&content_id=survey&mode=view');
  for(const [kind,details,page] of [['asmt-test-link',{assessmentId:'exam'},'launchAssessment'],['forumlink',{discussionId:'board'},'launchLink']]){
    const row={...survey,contentHandler:{id:'resource/x-bb-'+kind,...details}};
    assert.equal(WBCore.node(row,'class',origin).url,origin+'/webapps/blackboard/content/'+page+'.jsp?course_id=class&content_id=survey&mode=view');
    const urls=[survey.url+'&attempt_id=test',survey.url.replace('class','different'),origin+'/already-direct'];
    for(const url of urls)assert.equal(WBCore.node({...row,url},'class',origin).url,url);
  }
  assert.equal(assignments[2].content_id,'','Do not open a different item with the same name');
  assert(assignments[2].grade_fallback);
  assert(!assignments[1].grade_fallback);
  assert.equal(assignments[3].content_id,'new','An explicit ID still wins over the grade column');
  assert(!JSON.stringify(e.model).includes('private-field'));
  assert(!calls.some(p=>/\/(survey|media)\/attachments/.test(p)));
  assert.equal(WBCore.bulkItem(survey,native(survey,'file'),course.id),null);
  assert.equal(WBCore.bulkItem(survey,{...hidden[0],title:'Another survey'},course.id),null);
  assert.equal(WBCore.bulkItem(survey,{...hidden[0],courseId:'other'},course.id),null);
  console.log('Grade-column matches disambiguate names and recover verified Classic survey links.');
}

async function publicCalendar(){
  const {e}=fixture(),course={id:'math',name:'Math'},dates=[];
  const assignment={id:'column',type:'GradebookColumn',calendarId:'math',title:'Same title',start:iso(current+200)};
  const event={id:'meeting',type:'Course',calendarId:'math',title:'Field trip',start:iso(current+100)};
  e.excluded=new Set();e.model.errors={};
  e.request=async path=>{
    const u=new URL(path,origin);
    if(!u.pathname.includes('/public/'))return {status:400};
    if(u.searchParams.has('offset'))return json([event]);
    const a=Date.parse(u.searchParams.get('since')),b=Date.parse(u.searchParams.get('until'));
    dates.push([a,b]);
    if(dates.length===1){
      const row=json([assignment]);
      row.data.paging={nextPage:path+'&offset=1'};
      return row;
    }
    return json([assignment]);
  };
  await e.calendars([course]);
  assert.equal(dates.length,5);
  assert(dates.every(([a,b],i)=>b>a&&b-a<=112*86400000&&(!i||dates[i-1][1]===a)));
  assert.equal(e.model.deadlines.length,2,'A date on two pages or boundaries appears once');
  assert.equal(e.model.deadlines.find(d=>d.id==='column').column_id,'column');
  assert.equal(e.model.deadlines.find(d=>d.id==='column').kind,'assignment');
  assert(!e.model.deadlines.find(d=>d.id==='meeting').classification_pending);
  assert(!e.model.errors.calendar);
  e.request=async()=>({status:503});
  await e.calendars([course]);
  assert(e.model.errors.calendar);
  assert.equal(e.model.deadlines.length,2,'Failed calendar windows cannot clear the saved dates');

  const calls=[];
  e.request=async p=>{
    calls.push(p);
    return p.includes('dueDateCalendarItems')?json([assignment,event]):{status:400};
  };
  e.model.errors={};
  await e.calendars([course]);
  assert.equal(calls.length,2,'A complete mixed native feed needs no public fallback');
  assert(!e.model.errors.calendar);
  console.log('Calendar fallback honors the public 16-week limit, pagination, date types, overlap and failures.');
}

async function pendingReads(){
  const {e,log}=fixture(),folder=gate(),arrived=gate();
  const rows=['one','two','three'].map(id=>({...content(id,'assignment'),parentId:'chapter'}));
  e.firstList=async()=>({complete:true,items:[{id:'math',name:'Math'}]});
  e.request=async path=>{
    const p=new URL(path,origin).pathname;
    if(p.includes('/calendars/'))return json([]);
    if(p.endsWith('/contents'))return json(p.includes('/api/public/')?rows:[]);
    if(p.endsWith('/listContent.jsp')){arrived.resolve();await folder.wait;return {status:403};}
    return {status:403};
  };
  e.courseGrades=async()=>[];
  await e.refresh();
  await arrived.wait;
  // Each detail fails before resolving attachments. The parallel folder read
  // must still settle before cancel or completion gives up this tab's lease.
  await new Promise(done=>setImmediate(done));
  assert(e.job.busy);
  assert(!log.includes('release'));
  await e.action('/api/cancel',{});
  folder.resolve();await e.running;
  assert.match(e.job.error,/cancelled/);
  assert(!e.model.cache.math);
  assert.equal(log.at(-1),'release');

  const {e:focus}=fixture();
  focus.pendingCourses=new Set(['math']);focus.previews=new Map();
  focus.model.deadlines=[{id:'due',course_id:'math',content_id:'work',kind:'assignment'}];
  focus.focus={assignment:'due',cid:'math',iid:'work'};
  focus.request=async()=>({status:200,data:{id:'work',courseId:'another',body:'Private'}});
  await focus.prioritizeAssignment();
  assert.equal(focus.previews.size,0);
  console.log('Pending folder reads keep their lease and foreground details must match the selected course.');
}

async function incremental(){
  const {e}=fixture(),course={id:'math',name:'Mathematics'};
  const now=current;
  const cached=(raw,name=raw.title)=>({revision:WBCore.revision(raw),verified:true,description_version:1,resource_version:1,
    missing:0,nodes:[WBCore.node({...raw,title:name},course.id,origin)]});
  const same=content('same','assignment'),normal=content('normal','assignment',now-300);
  const old=content('moved','assignment',now-500);
  const moved={...old,parentId:'unit'},backdated=content('backdated','assignment',now-3600);
  const unknown={...content('invalid','assignment'),modified:'unknown'};
  const changed={...content('changed','assignment',now+1),body:'New text'};
  const records={same:cached(same,'Before'),normal:cached(normal),moved:cached(old),invalid:cached(unknown)};
  e.model.cache.math={recursive:true,complete:true,records,cursor:now};
  const rows=[same,normal,moved,backdated,unknown,changed];
  const seen=[],details=[];
  e.request=async path=>{
    const url=new URL(path,origin),p=url.pathname,q=url.searchParams;
    seen.push(url);
    if(p.endsWith('/attachments'))return json([]);
    if(p.includes('/contents/')){
      const id=p.split('/').at(-1);details.push(id);
      return {status:200,data:{...rows.find(r=>r.id===id),body:'Instructions'}};
    }
    if(p.includes('/api/v1/'))return json([]);
    if(q.has('modified'))return json([{...same,title:'Edited within the same second',body:'Edited'},changed]);
    return json(rows.map(({title,body,...minimal})=>minimal));
  };
  await e.course(course,false);
  const delta=seen.find(u=>u.searchParams.has('modified'));
  assert(delta);
  assert.equal(delta.searchParams.get('modified'),iso(now-1));
  assert.equal(delta.searchParams.get('modifiedCompare'),'greaterOrEqual');
  assert(seen.some(u=>u.searchParams.get('fields')?.includes('parentId')));
  assert.deepEqual(details.sort(),['backdated','invalid','moved']);
  const refreshed=e.model.cache.math;
  assert.equal(refreshed.records.same.nodes[0].name,'Edited within the same second');
  assert.equal(refreshed.records.moved.nodes[0].parent_id,'math:unit');
  assert.equal(refreshed.records.changed.nodes[0].description,'New text');
  assert.equal(refreshed.records.invalid.revision,null);
  assert.equal(e.model.stats.reused,1);
  assert(Number.isInteger(refreshed.cursor)&&refreshed.cursor>now);
  const cursor=refreshed.cursor;
  e.request=async()=>({status:403});
  await e.course(course,false);
  assert(!e.model.cache.math.complete);
  assert.equal(e.model.cache.math.cursor,cursor);
  assert(Object.values(e.model.cache.math.records).every(entry=>!entry.missing));
  console.log('Whole-second inclusive changes, moves, old additions, invalid dates and failed scopes passed.');
}

async function incompleteBoundary(){
  const {e}=fixture(),course={id:'partial',name:'Partial'};
  const edit=content('work','assignment',Math.floor(Date.now()/1000));
  let reads=0;
  const folder={...content('denied','folder'),hasChildren:true,body:''};
  e.request=async path=>{
    const p=new URL(path,origin).pathname;
    if(p.endsWith('/contents'))return json([folder,{...edit,parentId:'root',body:'Version '+(++reads)}]);
    if(p.endsWith('/attachments'))return json([]);
    return {status:403};
  };
  await e.course(course,false);
  const partial=e.model.cache.partial;
  assert(!partial.complete);
  assert.equal(partial.cursor,undefined);
  assert(partial.records.work.boundaryEdit);
  await e.course(course,false);
  assert.equal(e.model.cache.partial.records.work.nodes[0].description,'Version 2');
  assert(!e.model.cache.partial.complete);
  console.log('Same-second edits are rechecked even in a course with no successful cursor.');
}

async function acknowledgeBetweenWrites(){
  const {e,writes}=fixture();
  const item={id:'new',detected:Date.now()};
  e.model.content_notifications=[item];
  e.running=Promise.resolve();
  await e.action('/api/settings',{acknowledge_notifications:[item.id]});
  const latest=writes.at(-1);
  assert(!latest.settingsOnly);
  assert.deepEqual(latest.value.model.content_notifications,[item]);
  WBCore.pruneNotifications(latest.value);
  assert.deepEqual(latest.value.settings.acknowledged_notifications,[item.id]);
  console.log('Acknowledging a live notice commits its evidence with the read ID.');
}

async function bulkFiles(){
  const {e}=fixture(),course={id:'math'};
  const rows=['good','renamed','moved','other','malformed'].map(id=>({
    ...content(id),contentHandler:{id:'resource/x-bb-file',file:{fileName:id+'.pdf'}}
  }));
  const detailFor=row=>({
    courseId:row.id==='other'?'different':'math',id:row.id,title:row.title,parentId:row.id==='moved'?'another':'',
    contentHandler:'resource/x-bb-file',body:{rawText:''},contentDetail:{
      'resource/x-bb-file':{file:{fileName:row.id==='renamed'?'new.pdf':row.id+'.pdf',
        existingFileReference:row.id==='malformed'?'../invalid':'_23_1',permanentUrl:'https://example.invalid/ignore'}}
    }
  });
  const requested=[];
  e.request=async path=>{
    const p=new URL(path,origin).pathname;
    requested.push(p);
    if(p.endsWith('/contents'))return json(p.includes('/public/')?rows:rows.map(detailFor));
    if(p.endsWith('/attachments'))return json([{id:'_55_1',fileName:p.split('/').at(-2)+'.pdf'}]);
    return {status:200,data:rows.find(row=>p.endsWith('/'+row.id))};
  };
  await e.course(course,false);
  assert.equal(e.queue.metrics.bulk_files,1);
  assert.equal(requested.filter(p=>p.endsWith('/attachments')).length,4);
  assert.equal(e.model.nodes.length,5);
  assert(e.model.nodes.every(n=>n.url.startsWith(origin+'/learn/api/public/')&&n.kind==='file'));
  assert(e.model.nodes.find(n=>n.source_id==='good').url.endsWith('/_23_1/download'));
  assert(!JSON.stringify(e.model).includes('example.invalid'));
  console.log('Bulk file IDs match the verified item, parent, handler, name and course or fall back individually.');
}

async function singleFiles(){
  const course={id:'science'},file={...content('notes'),title:'Class notes',
    contentHandler:{id:'resource/x-bb-file',file:{fileName:'Notes.pdf'}}};
  const native={...file,courseId:course.id,body:{rawText:'Native notes'},
    contentDetail:{'resource/x-bb-file':{file:{fileName:'Notes.pdf',existingFileReference:'_23_1',url:'https://ignore.invalid'}}}};
  for(const mode of ['match','other','no-body','denied','offline','full']){
    const {e}=fixture(),calls=[];
    e.request=async path=>{
      const u=new URL(path,origin),p=u.pathname;
      calls.push(u);
      if(p.endsWith('/contents'))return json([file]);
      if(p.endsWith('/attachments'))return json([{id:'_56_1',fileName:'Notes.pdf'}]);
      if(p.includes('/public/'))return {status:200,data:{...file,body:'Public notes'}};
      if(mode==='denied')return {status:403};
      if(mode==='offline')throw Error('Network error');
      const data=mode==='other'?{...native,courseId:'other'}:mode==='no-body'?{...native,body:null}:native;
      return {status:200,data};
    };
    await e.course(course,mode==='full');
    const lookedUp=calls.filter(u=>u.pathname.includes('/api/v1/'));
    assert.equal(lookedUp.length,mode==='full'?0:1);
    if(lookedUp.length){
      assert(lookedUp[0].pathname.endsWith('/contents/notes'));
      assert.equal(lookedUp[0].searchParams.get('includeInActivityTracking'),'false');
    }
    const matched=mode==='match';
    assert.equal(calls.filter(u=>u.pathname.endsWith('/attachments')).length,matched?0:1);
    assert.equal(calls.length,matched?2:mode==='full'?3:4);
    const record=e.model.cache.science.records.notes;
    assert(record.verified);
    assert.equal(record.fileDescription.description,matched?'Native notes':'Public notes');
    assert(record.nodes[0].url.endsWith(matched?'/_23_1/download':'/_56_1/download'));
    assert(!JSON.stringify(record).includes('ignore.invalid'));
  }
  console.log('A single file uses one matched detail read or falls back to verified public metadata.');
}

async function overlappedListings(){
  for(const mode of ['complete','cancel','inactive']){
    const {e,log}=fixture(),second=gate(),descriptions=gate(),calls=[];
    const modified=mode==='inactive'?current-500*86400:current;
    const rows=[content('essay','assignment',modified),content('notes','document',modified)];
    e.firstList=async()=>({complete:true,items:[{id:'math',name:'Math'}]});
    e.courseGrades=async()=>[];
    e.checkSizes=async()=>{};
    e.request=async path=>{
      const u=new URL(path,origin),p=u.pathname;
      if(p.includes('/calendars/'))return json([]);
      if(p.includes('/api/v1/')){
        calls.push('descriptions');
        await descriptions.wait;
        return json(rows.map(r=>({...r,body:'Body for '+r.id,courseId:'math'})));
      }
      if(p.endsWith('/attachments')){
        calls.push('attachment');
        return json([{id:'resource',fileName:'sample.pdf'}]);
      }
      if(!u.searchParams.has('offset')){
        const page=json(rows);
        page.data.paging={nextPage:path+'&offset=2'};
        return page;
      }
      calls.push('next');
      await second.wait;
      return json([]);
    };
    await e.refresh();
    await until(()=>calls.includes('next'),'Second inventory page did not start');
    assert.equal(calls.includes('descriptions'),mode!=='inactive');
    if(mode==='cancel')await e.action('/api/cancel',{});
    second.resolve();
    if(mode==='complete'){
      await until(()=>calls.filter(v=>v==='attachment').length===2,'Attachments waited for the large description listing');
      assert(!e.job.links_checked);
      assert(!e.model.cache.math);
    }else if(mode==='cancel'){
      await new Promise(done=>setImmediate(done));
      assert(!log.includes('release'),'A cancelled prefetch escaped its refresh lease');
    }
    descriptions.resolve();
    await e.running;
    assert.equal(log.at(-1),'release');
    assert.equal(e.extraReads.size,0);
    assert.equal(calls.filter(v=>v==='descriptions').length,mode==='inactive'?0:1);
    if(mode==='complete'){
      assert.equal(e.job.error,'');
      assert.equal(calls.filter(v=>v==='attachment').length,2,'Do not repeat an overlapping read');
      assert(e.job.links_checked);
      assert.equal(e.model.nodes.filter(n=>n.url.endsWith('/resource/download')).length,2);
      assert.equal(e.model.cache.math.records.essay.nodes[0].description,'Body for essay');
    }else{
      if(mode==='cancel')assert.match(e.job.error,/cancelled/);
      assert(!e.model.cache.math);
      assert(!calls.includes('attachment'));
    }
  }
  console.log('Large courses overlap pagination, bodies and attachments while cancellation drains all reads.');
}

async function independentFolders(){
  for(const mode of ['finish','cancel','session']){
    const {e,log}=fixture(),slow=gate(),path=[],held=gate();
    const folder=id=>({...content(id,'folder'),hasChildren:true,body:''});
    e.firstList=async()=>({complete:true,items:[{id:'math',name:'Math'}]});
    e.courseGrades=async()=>[];
    e.checkSizes=async()=>{};
    let active=0,peak=0;
    e.request=async url=>{
      const p=new URL(url,origin).pathname;
      if(p.includes('/calendars/')||p.endsWith('/attachments'))return json([]);
      if(p.endsWith('/contents'))return json([folder('slow'),folder('quick')]);
      if(!p.endsWith('/children'))throw Error(p);
      const parent=p.split('/').at(-2);
      path.push(parent);peak=Math.max(peak,++active);
      try{
        if(parent==='slow'){await slow.wait;return {status:403};}
        if(parent==='quick')return json(Array.from({length:13},(_,i)=>folder('unit'+i)));
        await held.wait;
        if(mode==='session'&&parent==='unit0')throw Object.assign(Error('Expired'),{auth:true});
        return json([{...content('read-'+parent,'document'),body:'Lesson'}]);
      }finally{--active;}
    };
    await e.refresh();
    await until(()=>active===10,'Nested folders waited for a slow sibling');
    assert(!e.job.links_checked&&!e.model.cache.math);
    if(mode==='cancel')await e.action('/api/cancel',{});
    held.resolve();
    if(mode==='finish'){
      await until(()=>e.state().content_nodes.filter(n=>n.name.startsWith('read-')).length===13,
        'Available descendants did not appear before the stalled sibling finished');
      assert(!e.job.links_checked);
    }else{
      await until(()=>e.cancelled&&active===1,'Outstanding requests did not drain after cancellation');
    }
    assert(!log.includes('release'),'Released the lease with a folder still in flight');
    slow.resolve();await e.running;
    assert.equal(log.at(-1),'release');
    assert.equal(peak,10);
    assert.equal(active,0);
    if(mode==='finish'){
      assert.equal(e.job.error,'');
      assert(e.job.links_checked);
      const saved=e.model.cache.math;
      assert.equal(Object.keys(saved.records).length,28);
      assert.deepEqual(saved.failures.map(f=>f.item_id),['slow']);
      assert.equal(saved.records['read-unit0'].nodes[0].parent_id,'math:unit0');
      assert.equal(path.length,16,'One recursive denial and one direct denial, all other folders once');
    }else{
      assert(!e.job.links_checked&&!e.model.cache.math);
      assert.equal(!!e.job.auth_required,mode==='session');
      assert(!e.state().content_nodes.length);
    }
  }
  console.log('Nested folders progress past a slow sibling, retain denials and drain safely on cancel or session expiry.');
}

async function deniedFolders(){
  const {e}=fixture(),course={id:'math'};
  const row={...content('chapter','folder'),hasChildren:true};
  const calls=[];
  e.request=async path=>{
    const p=new URL(path,origin).pathname;
    calls.push(p);
    if(p.endsWith('/contents'))return json([row]);
    return {status:403};
  };
  const denied=await e.inventory(course);
  assert(!denied.complete);
  assert.equal(denied.failures[0].item_id,'chapter');
  assert.equal(denied.failures[0].status,403);
  assert(calls.some(p=>p.includes('/public/')&&p.endsWith('/children')));
  assert(!calls.some(p=>p.includes('/api/v1/')&&p.endsWith('/children')));
  await e.inventory(course,{full:true});
  assert(calls.some(p=>p.includes('/api/v1/')&&p.endsWith('/children')));
  console.log('A direct folder denial stays visible, with the native fallback available on full refresh or retry.');
}

async function fallback(){
  const {e}=fixture(),course={id:'math'},requests=[];
  const root=content('root','folder'),unit={...content('week','folder'),parentId:'root'};
  const doc={...content('lesson','document'),parentId:'week'};
  e.request=async path=>{
    const url=new URL(path,origin);
    requests.push(url);
    if(url.pathname.endsWith('/contents')){
      if(url.searchParams.has('recursive'))return {status:403};
      return json([root]);
    }
    if(url.pathname.endsWith('/root/children'))return json([unit,doc]);
    assert.fail('Unneeded folder walk');
  };
  const inv=await e.inventory(course);
  assert(inv.complete&&inv.walkFolders);
  assert.deepEqual(inv.items.map(i=>i.id),['root','week','lesson']);
  assert.equal(requests.length,3);
  assert(requests.at(-1).searchParams.has('recursive'));
  requests.length=0;
  e.model.cache.math={records:{lesson:{revision:WBCore.revision(doc)}},walkFolders:true};
  const repeat=await e.inventory(course);
  assert(repeat.complete);assert.equal(requests.length,2);
  assert(requests[0].pathname.endsWith('/contents'));
  assert(requests[1].pathname.endsWith('/root/children'));
  const {e:session}=fixture();
  session.previews=new Map([['math',new Map([['private',[{name:'Private'}]]])]]);
  session.pendingCourses=new Set(['math']);
  session.expire();
  assert.equal(session.state().content_nodes.length,0);
  assert(!session.pendingCourses.size);
  console.log('Recursive fallback, every-visit checks and clearing in-flight links on sign-out passed.');
}

async function checkpoints(){
  const {e,writes}=fixture(),done=gate(),savedCourse={id:'saved',name:'Saved'},slow={id:'slow',name:'Slow'};
  e.firstList=async()=>({complete:true,items:[savedCourse,slow]});
  e.request=async path=>{
    if(path.includes('/calendars/'))return json([]);
    if(path.includes('/saved/contents'))return json([{...content('folder','folder'),body:'Instructions'}]);
    if(path.includes('/slow/contents')){await done.wait;return json([content('pending')]);}
    return json([]);
  };
  e.courseGrades=async()=>[];
  const starting=e.state();
  await e.refresh();
  await until(()=>e.model.cache.saved,'First course did not finish before the slow request');
  const visible=e.state(starting.content_token);
  assert.deepEqual(visible.content_courses,['saved']);
  assert.equal(visible.content_nodes.length,1);
  assert.equal(visible.content_count,1);
  const unchanged=e.state(visible.content_token);
  assert.equal(unchanged.content_nodes.length,0);
  assert.equal(unchanged.content_count,1);
  const empty=e.state({key:'stale',revision:visible.content_token.revision});
  assert.equal(empty.content_nodes.length,1,'Unknown versions require a full view');
  const waiting=e.action('/api/progress',{wait:{id:e.job.id,revision:e.job.revision}});
  assert(e.progressWait);
  await e.action('/api/cancel',{});
  assert.equal(e.progressWait,null);
  await waiting;
  done.resolve();await e.running;
  assert.match(e.job.error,/cancelled/);
  assert.equal(writes.length,1);
  const last=writes.at(-1).value;
  assert.deepEqual(Object.keys(last.model.cache),['saved']);
  assert(!last.model.files_indexed);
  assert.equal(last.model.baseline_ready,false);
  assert.equal(last.model.nodes.length,0,'The same node is not sent twice');
  assert(last.model.nodesInCache);
  const restart=fixture().e;
  restart.remote=async()=>structuredClone(last);
  await restart.initialize();
  assert.equal(restart.notificationBaseline,null,'A cancelled first visit resumes without false notices');
  assert.equal(restart.model.nodes[0],restart.model.cache.saved.records.folder.nodes[0]);
  assert.equal(restart.state().content_nodes.length,1);
  await e.action('/api/settings',{list_page_size:30});
  assert.deepEqual(writes.at(-1).value.model.cache,{});
  assert.equal(writes.at(-1).value.model.nodes.length,0);
  const token=e.state().content_token;
  e.expire();
  assert.notEqual(e.state(token).content_token.key,token.key);
  assert.equal(e.state(token).content_count,0);

  const {e:peer}=fixture();
  let loaded=0,identities=0,version=1;
  peer.external=true;peer.identity=async()=>{identities++;return {id:'student'};};
  peer.remote=async message=>{
    if(message.type==='load'){loaded++;return structuredClone(last);}
    if(message.type==='peer-progress')return {id:'owner',busy:true,writes:version};
  };
  for(let i=0;i<10;i++)await peer.progress();
  assert.equal(identities,1);assert.equal(loaded,1);
  version++;await peer.progress();
  assert.equal(identities,2);assert.equal(loaded,2);
  console.log('Compact snapshots, versioned updates, peer polling, cancellation and restart passed.');
}

async function firstIndexInterrupted(denied){
  const {e,writes}=fixture(),hold=gate();
  const raw={...content('notes','document'),body:'Instructions'};
  const folder={...content('private','folder'),hasChildren:true,body:''};
  const prepare=engine=>{
    engine.firstList=async()=>({complete:true,items:[{id:'art',name:'Art'}]});
    engine.courseGrades=async()=>[];
    engine.checkSizes=async()=>{};
    engine.request=async path=>{
      const u=new URL(path,origin);
      if(u.pathname.includes('/calendars/')||u.searchParams.has('modified'))return json([]);
      if(u.pathname.endsWith('/contents'))return json(denied?[raw,folder]:[raw]);
      if(u.pathname.endsWith('/children'))return {status:403};
      if(u.pathname.endsWith('/attachments'))return json([{id:'plain',fileName:'reading.txt'}]);
      assert.fail('Unexpected request');
    };
  };
  prepare(e);
  e.captureTextFiles=async()=>{await hold.wait;e.check();return [];};
  await e.refresh();
  await until(()=>e.job.links_checked&&writes.length,'A pending text read blocked the first link checkpoint');
  const saved=writes.at(-1).value;
  assert.equal(saved.model.baseline_ready,false);
  assert.equal(saved.model.cache.art.complete,!denied);
  if(denied)assert.equal(saved.model.cache.art.failures[0].status,403);
  assert(!saved.model.cache.art.records.notes.textFiles);
  assert(saved.model.cache.art.records.notes.nodes.some(n=>n.url.endsWith('/plain/download')));
  await e.action('/api/cancel',{});
  hold.resolve();
  await e.running;
  assert.match(e.job.error,/cancelled/);
  assert(e.state().content_nodes.some(n=>n.url.endsWith('/plain/download')));

  const {e:next,writes:later}=fixture();
  const remote=next.remote;
  next.remote=async message=>message.type==='load'?structuredClone(saved):remote(message);
  await next.initialize();
  assert.equal(next.notificationBaseline,null);
  assert(next.state().content_nodes.some(n=>n.url.endsWith('/plain/download')));
  prepare(next);
  let text=0;
  next.captureTextFiles=async()=>{text++;return [{key:'attachment:plain',text:'Saved'}];};
  await next.refresh();
  await next.running;
  assert.equal(next.job.error,'');
  assert.equal(next.model.stats.reused,denied?2:1);
  assert.equal(next.model.cache.art.complete,!denied);
  assert.equal(text,1);
  assert.equal(next.state().content_notifications.length,0);
  const result=later.at(-1).value;
  assert(result.model.baseline_ready);
  assert.equal(result.model.cache.art.records.notes.textFiles[0].text,'Saved');
  console.log('First-visit links survive interruption and resume unfinished text reads'+(denied?' with an inaccessible folder.':'.'));
}

async function textCheckpoint(){
  const {e,writes}=fixture(),text=gate(),sizes=gate();
  const removed=WBCore.node(content('removed','document'),'math',origin);
  e.model.nodes=[removed];
  e.model.cache.math={complete:true,records:{removed:{missing:1,nodes:[removed]}}};
  e.firstList=async()=>({complete:true,items:[{id:'math',name:'Math'}]});
  e.request=async path=>{
    const p=new URL(path,origin).pathname;
    if(p.includes('/calendars/'))return json([]);
    if(p.endsWith('/contents'))return json([{...content('notes','document'),body:'Notes'}]);
    if(p.endsWith('/attachments'))return json([{id:'plain',fileName:'readme.txt'}]);
    assert.fail('Unexpected request');
  };
  e.courseGrades=async()=>[];
  e.captureTextFiles=async()=>{await text.wait;return [{key:'attachment:plain',text:'Example'}];};
  e.checkSizes=()=>sizes.wait;
  await e.refresh();
  await until(()=>e.job.links_checked&&writes.length,'Link checkpoint did not run');
  const visible=e.state();
  assert(visible.content_nodes.some(n=>n.name==='readme.txt'));
  assert(!visible.content_nodes.some(n=>n.source_id==='removed'),'Confirmed removals must be visible at link completion');
  assert(e.visibleModel().cache.math.records.notes.verified);
  assert(writes.at(-1).value.model.cache.math.records.removed,'The saved comparison waits for text');
  assert(!writes.at(-1).value.model.cache.math.records.notes);
  assert(!writes.at(-1).value.model.baseline_ready);
  text.resolve();
  await until(()=>writes.at(-1).value.model.baseline_ready,'A slow size probe held up the notification baseline');
  const saved=writes.at(-1).value;
  assert(!saved.model.files_indexed);
  assert.equal(saved.model.cache.math.records.notes.textFiles[0].text,'Example');
  const reloaded=fixture().e;
  reloaded.remote=async()=>structuredClone(saved);
  await reloaded.initialize();
  assert(reloaded.notificationBaseline);
  assert(reloaded.state().content_nodes.some(n=>n.name==='readme.txt'));
  sizes.resolve();
  await e.running;
  assert.equal(e.job.error,'');
  console.log('Link and text checkpoints survive closing a tab before file sizes finish.');
}

async function cancelledText(){
  const {e}=fixture(),block=gate();
  // A later visit has a comparison baseline, even for a newly enrolled course.
  e.notificationBaseline={};
  e.firstList=async()=>({complete:true,items:[{id:'math',name:'Math'}]});
  const folder={...content('blocked','folder'),hasChildren:true,body:''};
  e.request=async path=>{
    const p=new URL(path,origin).pathname;
    if(p.includes('/calendars/'))return json([]);
    if(p.endsWith('/contents'))return json([folder,{...content('notes','document'),body:'Notes'}]);
    if(p.endsWith('/attachments'))return json([{id:'plain',fileName:'readme.txt'}]);
    return {status:403};
  };
  e.courseGrades=async()=>[];
  e.captureTextFiles=async()=>{await block.wait;return [];};
  e.checkSizes=async()=>{};
  await e.refresh();
  await until(()=>e.job.links_checked,'Link checks waited on a slow text file');
  const visible=e.state();
  assert.equal(visible.content_health.stats.incomplete_courses,1);
  assert.equal(visible.content_health.courses[0].failures[0].status,403);
  assert(visible.content_nodes.some(n=>n.name==='readme.txt'));
  assert(!e.model.cache.math);
  await e.action('/api/cancel',{});
  block.resolve();
  await e.running;
  assert.match(e.job.error,/cancelled/);
  assert(!e.model.cache.math);
  assert.equal(e.readyCourses.size,0);
  const reverted=e.state(visible.content_token);
  assert.deepEqual(reverted.content_courses,['math']);
  assert.equal(reverted.content_count,0);
  assert.equal(reverted.content_health.stats.incomplete_courses,0);
  console.log('Link completion includes access warnings. Cancellation undoes unpublished text comparisons.');
}

async function upgrade(){
  const {e}=fixture(),course={id:'math',name:'Math'};
  const row={...content('essay','assignment'),description:'Recovered instructions'};
  const node=WBCore.node({...row,description:undefined},course.id,origin);
  const previous={revision:WBCore.revision(row),description_version:1,verified:true,nodes:[node]};
  e.model.courses=[course];e.model.cache.math={complete:true,records:{essay:previous}};
  e.notificationBaseline=WBCore.contentSnapshot(e.model,origin);
  const paths=[];
  e.request=async path=>{
    paths.push(path);
    const url=new URL(path,origin);
    if(url.pathname.endsWith('/attachments')||url.searchParams.has('modified'))return json([]);
    return json([row]);
  };
  await e.course(course,false);
  assert(!paths[0].includes('fields='));
  assert.equal(e.model.nodes[0].description,'Recovered instructions');
  assert.equal(e.collectNotifications().length,0);
  paths.length=0;
  await e.course(course,false);
  assert(paths.some(path=>path.includes('fields=')));
  assert(!paths.some(path=>path.endsWith('/attachments')));
  assert.equal(e.model.stats.reused,1);
  e.model.cache.math.records.essay.nodes[0].name='Real edit';
  assert.equal(e.collectNotifications().length,1);
  console.log('Existing caches recover description fields once and then resume incremental comparisons.');
}

(async()=>{
  descriptionParsing();
  await upgrade();
  await checkpoints();
  await firstIndexInterrupted(false);
  await firstIndexInterrupted(true);
  await textCheckpoint();
  await cancelledText();
  await displayPriority();
  await progressive();
  await lastCourseProgress();
  await stalledLink();
  await renewedCoursePriority();
  await foregroundDuringBulk();
  await clickWhileAttachmentsLoad();
  await confirmedEmptyInstructions();
  await publicCalendar();
  await pendingReads();
  await columnLinks();
  await incremental();
  await incompleteBoundary();
  await acknowledgeBetweenWrites();
  await bulkFiles();
  await singleFiles();
  await overlappedListings();
  await independentFolders();
  await deniedFolders();
  await fallback();
})().catch(error=>{console.error(error);process.exitCode=1;});
