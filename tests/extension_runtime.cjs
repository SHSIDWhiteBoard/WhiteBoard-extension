/* Regression checks for MV3 message boundaries and refresh lifecycle. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');
const origin = 'https://school.example';
const files = ['config','messaging','core','refresh-queue','crawler','content','background','adapter','extension-ui'];
for (const name of files) new vm.Script(fs.readFileSync(`extension/${name}.js`, 'utf8'));

async function reconnect() {
  const channel='A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received';
  const runtime={},delays=[],timers=new Set();
  const context=vm.createContext({chrome:{runtime},setTimeout(fn,ms){
    if(ms<1000){delays.push(ms);queueMicrotask(fn);return;}
    const timer=setImmediate(fn);timers.add(timer);return timer;
  },clearTimeout(timer){timers.delete(timer);clearImmediate(timer);}});
  vm.runInContext(fs.readFileSync('extension/messaging.js','utf8'),context);
  const {send}=context.WBMessaging;
  const ui=path=>({type:'ui',path,body:{}});
  for(const [message,value] of [
    [{type:'mode'},false],[{type:'load',user:'test'},null],[{type:'lease',user:'test'},{acquired:true}],
    [ui('/api/state'),{has_snapshot:true}],[ui('/api/ready'),{ok:true}],[ui('/api/progress'),{busy:true}],
  ]){
    let calls=0;
    delays.length=0;
    runtime.sendMessage=async request=>{
      assert.equal(request,message);
      if(++calls===1)throw Error(channel);
      if(calls===2)return {ok:false,error:'Could not establish connection. Receiving end does not exist.'};
      if(calls===3)return undefined;
      return {ok:true,value};
    };
    assert.equal(await send(message),value);
    assert.deepEqual(delays,[100,300,900]);
    assert.equal(calls,4);
  }
  for(const message of [{type:'mode'},{type:'load'},ui('/api/ready')]){
    let calls=0,late;
    runtime.sendMessage=()=>++calls===1 ? new Promise(resolve=>{late=resolve;}) : Promise.resolve({ok:true,value:false});
    assert.equal(await send(message),false);
    late({ok:true,value:true});
    assert.equal(calls,2,'A silent first listener must not block startup');
    calls=0;
    runtime.sendMessage=()=>{calls++;return new Promise(()=>{});};
    await assert.rejects(send(message),/could not reconnect/);
    assert.equal(calls,4);
    assert.equal(timers.size,0,'Startup timers must be cleaned up');
  }
  let calls=0;
  runtime.sendMessage=async()=>{calls++;throw Error('The message port closed before a response was received.');};
  await assert.rejects(send({type:'load'}),/Refresh this Blackboard tab/);
  assert.equal(calls,4,'Persistent connection loss must stop retrying');
  for(const message of [{type:'open'},{type:'dashboard'},{type:'save'},{type:'clear'},{type:'release'},
    ui('/api/refresh'),ui('/api/assignments'),ui('/api/settings'),ui('/api/open'),ui('/api/download'),ui('/api/storage/clear')]){
    calls=0;
    await assert.rejects(send(message),/Check the result/);
    assert.equal(calls,1,'Never repeat a user action after losing its reply');
  }
  calls=0;
  runtime.sendMessage=async()=>{calls++;return {ok:true,value:{__wbError:true,error:'Sign in on Blackboard first.'}};};
  await assert.rejects(send(ui('/api/state')),/Sign in on Blackboard first/);
  assert.equal(calls,1);
  calls=0;
  runtime.sendMessage=async()=>{calls++;return {ok:false,error:'Invalid action.'};};
  await assert.rejects(send(ui('/api/ready')),/Invalid action/);
  assert.equal(calls,1);
  calls=0;
  runtime.sendMessage=async()=>{calls++;throw Error('Extension context invalidated.');};
  await assert.rejects(send({type:'mode'}),/Refresh this Blackboard tab/);
  assert.equal(calls,1);
  console.log('Closed message channels reconnect on startup, stop after bounded retries and never replay user actions.');
}

async function main() {
  await reconnect();
  const stored = {}, opened = [], forwarded = [], focused = [], tabEvents = {};
  const chrome = {
    runtime: {id:'fixture', getURL:path=>`chrome-extension://fixture/${path}`, onMessage:{addListener(){}}},
    storage: {session: {
      get:async key=>Object.fromEntries((Array.isArray(key)?key:[key]).map(k=>[k,stored[k]])), set:async value=>Object.assign(stored,value),
      remove:async key=>{for(const k of Array.isArray(key)?key:[key])delete stored[k];},
    }},
    tabs: {
      create:async value=>{opened.push(value);return {id:42};},
      get:async id=>({id,windowId:7,index:3,url:origin+'/'}),
      update:async (id,value)=>{assert(!value.url,'Native links must open without a second navigation');focused.push(id);},
      sendMessage:async (id,value)=>{forwarded.push(value);return {ok:true};},
      ...Object.fromEntries(['onRemoved','onActivated','onMoved','onDetached'].map(name=>[name,{addListener(fn){tabEvents[name]=fn;}}])),
    }, action:{onClicked:{addListener(){}}},
  };
  const worker = vm.createContext({chrome, URL, setTimeout, clearTimeout, WB_CONFIG:{origin}, importScripts(){}});
  vm.runInContext(fs.readFileSync('extension/core.js','utf8'),worker);
  vm.runInContext(fs.readFileSync('extension/background.js','utf8'),worker);
  const school = {id:'fixture',tab:{id:1,url:origin+'/'},url:origin+'/',frameId:0};
  const ui = {...school,frameId:1,url:'chrome-extension://fixture/ui/index.html'};
  await worker.dispatch({type:'ui',path:'/api/state',body:{}},ui);
  assert.equal(forwarded.length,1);
  const dashboardURL=ui.url+'?view=active';
  await worker.dispatch({type:'ui',path:'/api/ready',body:{frameURL:'ignored'},frameURL:'ignored'},
    {...ui,url:dashboardURL+'#/home'});
  assert.equal(forwarded.at(-1).frameURL,dashboardURL,'Only the sending dashboard can announce that it is ready');
  for (const sender of [{...ui,id:'other'}, {...ui,url:origin+'/'}, {...ui,frameId:0}, {...ui,tab:{id:1,url:'https://evil.example'}}])
    await assert.rejects(worker.dispatch({type:'ui',path:'/api/state',body:{}},sender));
  await assert.rejects(worker.dispatch({type:'ui',path:'/api/arbitrary',body:{}},ui));
  await assert.rejects(worker.dispatch({type:'load',user:'victim'},ui));
  const login={...school,url:origin+'/webapps/login/'};
  await assert.rejects(worker.dispatch({type:'prepare'},ui));
  await assert.rejects(worker.dispatch({type:'prepare'},school));
  let openedStores=0;
  worker.indexedDB={open(){
    const request={result:{}};
    queueMicrotask(()=>++openedStores===1?request.onerror():request.onsuccess());
    return request;
  }};
  await assert.rejects(worker.dispatch({type:'prepare'},login),/storage/);
  assert.equal(await worker.dispatch({type:'prepare'},login),true);
  await worker.dispatch({type:'prepare'},login);
  assert.equal(openedStores,2,'An empty local store can be opened and reused without an account read');
  vm.runInContext('dbPromise=null',worker);
  await assert.rejects(worker.dispatch({type:'save',user:'a',value:{user:'b',origin}},school));
  for(const url of ['javascript:alert(1)','file:///secret','https://user:password@school.example','https://school.example/\nsecret'])
    await assert.rejects(worker.dispatch({type:'open',url},school));
  const url=origin+'/webapps/assignment/uploadAssignment?course_id=_1_1&content_id=_2_1#attempt';
  // Simulate the new tab's document_start script sending its mode check
  // while chrome.tabs.create still has not returned a tab ID.
  let earlyMode;
  const create=chrome.tabs.create;
  chrome.tabs.create=async value=>{
    const tab=await create(value);
    earlyMode=worker.dispatch({type:'mode'},{...school,tab:{...tab,url},url});
    return tab;
  };
  await worker.dispatch({type:'open',url},school);
  chrome.tabs.create=create;
  assert.equal(await earlyMode,true);
  assert.equal(opened.length,1);
  assert.equal(opened[0].url,url);
  assert.equal(opened[0].index,4);assert.equal(opened[0].windowId,7);
  assert.equal(opened[0].active,true);
  assert.equal(stored['returnToWhiteBoard:42'],1);
  assert.equal(await worker.dispatch({type:'mode'},school),false);
  const flushTabs=()=>vm.runInContext('tabQueue',worker);
  tabEvents.onActivated({tabId:42,windowId:7});await flushTabs();
  tabEvents.onRemoved(42,{windowId:7,isWindowClosing:false});await flushTabs();
  assert.deepEqual(focused,[1]);assert.equal(stored['native:42'],undefined);
  assert.equal(stored['returnToWhiteBoard:42'],undefined);
  for(const event of ['onMoved','onDetached','background','windowClose']){
    await worker.dispatch({type:'open',url},school);
    tabEvents.onActivated({tabId:42,windowId:7});await flushTabs();
    if(event==='background')tabEvents.onActivated({tabId:99,windowId:7});
    else if(event!=='windowClose')tabEvents[event](42,{});
    tabEvents.onRemoved(42,{windowId:7,isWindowClosing:event==='windowClose'});await flushTabs();
    assert.deepEqual(focused,[1],event+' must not redirect focus');
  }
  for(const parentState of ['closed','otherWindow','navigated']){
    await worker.dispatch({type:'open',url},school);
    tabEvents.onActivated({tabId:42,windowId:7});await flushTabs();
    const get=chrome.tabs.get;
    chrome.tabs.get=async id=>{
      if(parentState==='closed')throw Error('Tab closed');
      return {...await get(id),...(parentState==='otherWindow'?{windowId:8}:{url:'https://elsewhere.example/'})};
    };
    tabEvents.onRemoved(42,{windowId:7,isWindowClosing:false});await flushTabs();
    chrome.tabs.get=get;
    assert.deepEqual(focused,[1],parentState+' parent must not redirect focus');
  }
  await worker.dispatch({type:'open',url},school);
  tabEvents.onActivated({tabId:42,windowId:7});await flushTabs();
  const restarted=vm.createContext({chrome,URL,WB_CONFIG:{origin},importScripts(){}});
  vm.runInContext(fs.readFileSync('extension/background.js','utf8'),restarted);
  tabEvents.onRemoved(42,{windowId:7,isWindowClosing:false});await vm.runInContext('tabQueue',restarted);
  assert.deepEqual(focused,[1,1],'Return target survives a service-worker restart');
  assert.equal((await worker.dispatch({type:'lease',user:'a'},school)).acquired,true);
  await worker.dispatch({type:'release',user:'a'},school);
  vm.runInContext(`
    let notificationSaved={user:'a',origin:WB_CONFIG.origin,settingsUpdated:20,settings:{acknowledged_notifications:['first']},model:{}};
    record=async(action,key,value)=>{if(action==='get')return notificationSaved;notificationSaved=value;return null;};
  `,worker);
  const mergedRead=await worker.dispatch({type:'save',user:'a',settingsOnly:true,value:{user:'a',origin,settingsUpdated:10,settings:{acknowledged_notifications:['second']},model:{}}},school);
  assert.deepEqual(Array.from(mergedRead.settings.acknowledged_notifications),['first','second'],'Stale preference saves cannot undo acknowledgments');
  const week=7*24*60*60*1000, now=Date.now();
  const savedFeed={user:'a',origin,updated:now-5000,settings:{acknowledged_notifications:['expired','recent']},
    model:{content_notifications:[{id:'expired',detected:now-week-1,details:{text:'old'}},{id:'recent',detected:now-1000},{id:'legacy'}]}};
  Object.assign(vm.runInContext('notificationSaved',worker),structuredClone(savedFeed));
  const cleaned=await worker.dispatch({type:'load',user:'a'},school);
  assert.deepEqual(Array.from(cleaned.model.content_notifications,n=>n.id),['recent','legacy']);
  assert.equal(cleaned.model.content_notifications[1].detected,savedFeed.updated);
  await worker.dispatch({type:'save',user:'a',value:structuredClone(savedFeed)},school);
  const storedFeed=vm.runInContext('notificationSaved',worker);
  assert.deepEqual(Array.from(storedFeed.model.content_notifications,n=>n.id),['recent','legacy']);
  assert.deepEqual(Array.from(storedFeed.settings.acknowledged_notifications),['recent']);
  const staleSave=structuredClone(storedFeed);
  await worker.dispatch({type:'save',user:'a',settingsOnly:true,deleteNotification:'recent',value:structuredClone(staleSave)},school);
  await worker.dispatch({type:'save',user:'a',value:staleSave},school);
  const afterDelete=await worker.dispatch({type:'load',user:'a'},school);
  assert.deepEqual(Array.from(afterDelete.model.content_notifications,n=>n.id),['legacy'],'A stale save cannot restore a deleted notice');
  assert.equal(afterDelete.settings.acknowledged_notifications.length,0);
  assert.equal(afterDelete.settings.deleted_notifications.recent,now-1000);

  const context=vm.createContext({URL,URLSearchParams,performance,crypto:webcrypto,structuredClone,AbortController,setTimeout,clearTimeout,WB_CONFIG:{version:'test'}});
  vm.runInContext(fs.readFileSync('extension/core.js','utf8'),context);
  vm.runInContext(fs.readFileSync('extension/refresh-queue.js','utf8'),context);
  vm.runInContext(fs.readFileSync('extension/crawler.js','utf8'),context);
  const Engine=context.WBCrawler, core=context.WBCore;
  const priorities=new Engine(origin,async()=>({}));
  priorities.model.courses=['filter','favorite','soon','other','view'].map(id=>({id}));
  priorities.settings={active_custom_filter:'chosen',custom_filters:[{id:'chosen',course_ids:['filter']}],favorite_courses:['favorite']};
  priorities.model.deadlines=[{kind:'assignment',id:'essay',course_id:'soon',content_id:'work',ts:Date.now()/1000+100}];
  priorities.updateRanks();
  const queue=priorities.queue, order=[];
  queue.limit=1;
  await queue.acquire({});
  const pendingPriorities=['other','favorite','soon','filter','view'].map(cid=>{
    const info={kind:'inventory',cid};
    return queue.acquire(info).then(()=>{order.push(cid);queue.release(info,cid,0,200,800);});
  });
  await priorities.action('/api/priority',{cid:'view'});
  queue.limit=1;
  queue.release({},'start',0,200,1100);
  await Promise.all(pendingPriorities);
  assert.deepEqual(order,['view','filter','favorite','soon','other']);
  await priorities.action('/api/priority',{assignment:'essay'});
  assert(priorities.requestPriority({cid:'soon',iid:'work',kind:'details'})<priorities.requestPriority({cid:'soon',kind:'inventory'}));
  assert(priorities.requestPriority({cid:'soon',iid:'work',kind:'details'})<priorities.requestPriority({kind:'calendar'}));
  const adaptive=new context.WBRequestQueue(()=>0);
  const sampleRequest=async elapsed=>{await adaptive.acquire({});adaptive.release({kind:'inventory'},'list',0,200,elapsed);};
  for(let i=0;i<50;i++)await sampleRequest(650);
  assert.equal(adaptive.limit,6,'Moderate responses should keep the initial window');
  for(let i=0;i<150;i++)await sampleRequest(100);
  assert.equal(adaptive.limit,16);
  const bursts=Array.from({length:40},(_,i)=>{
    const info={kind:'inventory'};
    return adaptive.acquire(info).then(()=>adaptive.release(info,'list'+i,0,200,600));
  });
  await Promise.all(bursts);
  assert.equal(adaptive.metrics.peak,16,'All courses share the same upper bound');
  for(let i=0;i<45;i++)await sampleRequest(2000);
  assert.equal(adaptive.limit,3);
  adaptive.pause(60000);
  const blocked=adaptive.acquire({});
  adaptive.cancel();
  await assert.rejects(blocked,/cancelled/);
  assert.equal(adaptive.active,0);
  console.log('Adaptive global request limits, cancellation and live course and assignment priority passed.');
  const boundary={model:{content_notifications:[{id:'exact',detected:now-week},{id:'older',detected:now-week-1}]}};
  assert(core.pruneNotifications(boundary,now));
  assert.deepEqual(Array.from(boundary.model.content_notifications,n=>n.id),['exact']);
  assert(!core.pruneNotifications(boundary,now));
  assert(core.pruneNotifications(afterDelete,now+week));
  assert.equal(Object.keys(afterDelete.settings.deleted_notifications).length,0);
  const notificationRecord=(id,name=id)=>({verified:true,revision:['2026-12-01','',false],nodes:[{id:'math:'+id,source_id:id,course_id:'math',kind:'link',name,url:origin+'/'+id,description:'Instructions',description_html:'<p>Instructions</p>'}]});
  const notificationModel={courses:[{id:'math',name:'Math',ink:'#123456'}],nodes:[],deadlines:[],grades:[],cache:{math:{complete:true,records:{a:notificationRecord('a'),b:notificationRecord('b')}}}};
  const baseline=core.contentSnapshot(notificationModel,origin);
  assert.equal(core.contentChanges(null,notificationModel,origin).length,0);
  assert.equal(core.contentChanges(baseline,notificationModel,origin).length,0);
  notificationModel.cache.math.records.a.nodes[0].size=512;
  notificationModel.cache.math.records.a.nodes[0].size_checked=123;
  notificationModel.cache.math.records.a.description_version=2;
  notificationModel.cache.math.records.b.missing=1;
  assert.equal(core.contentChanges(baseline,notificationModel,origin).length,0,'Cache metadata is not new school content');
  notificationModel.cache.math.records.a.nodes[0].name='Updated lesson';
  notificationModel.cache.math.records.c=notificationRecord('c','New material');
  delete notificationModel.cache.math.records.b;
  let notices=core.contentChanges(baseline,notificationModel,origin);
  assert.deepEqual(Array.from(notices,n=>n.change).sort(),['added','removed','updated']);
  assert.equal(notices.find(n=>n.change==='removed').url,'');
  assert.equal(notices.find(n=>n.change==='updated').title,'Updated lesson');
  assert.equal(core.contentChanges(baseline,notificationModel,origin).length,3,'Polling and refresh must not consume notices');
  notificationModel.cache.math.complete=false;
  assert.equal(core.contentChanges(baseline,notificationModel,origin).filter(n=>n.change==='removed').length,0);
  notificationModel.cache.math.records.a.verified=false;
  assert(!core.contentChanges(baseline,notificationModel,origin).some(n=>n.id==='math:a'));
  notificationModel.cache.math.records.a.verified=true;
  const partialBaseline=structuredClone(baseline);partialBaseline.math.complete=false;
  assert(!core.contentChanges(partialBaseline,notificationModel,origin).some(n=>n.change==='added'),'Unknown items in previously failed folders are not new content');
  notificationModel.cache.math.records.a=notificationRecord('a');
  notificationModel.cache.math.records.a.nodes[0].description_html='<p><b>Instructions</b></p>';
  assert(core.contentChanges(baseline,notificationModel,origin).some(n=>n.id==='math:a'),'Formatting-only edits are content changes');
  const legacyBaseline=structuredClone(baseline);legacyBaseline.math.records.a.html=null;
  assert(!core.contentChanges(legacyBaseline,notificationModel,origin).some(n=>n.id==='math:a'),'Recovering previously discarded HTML is not an edit');
  const newBaseline=core.contentSnapshot(notificationModel,origin);
  assert.equal(core.contentChanges(newBaseline,notificationModel,origin).length,0,'Next page load starts from the latest saved data');
  const excludedModel={...notificationModel,courses:[]};
  assert.equal(core.contentChanges(baseline,excludedModel,origin).length,0,'Inactive or unenrolled courses are not deleted items');
  const initialEngine=new Engine(origin,async()=>null);initialEngine.identity=async()=>({id:'a'});
  await initialEngine.initialize();initialEngine.model=structuredClone(notificationModel);
  assert.equal(initialEngine.state().content_notifications.length,0,'The entire first page load is silent');
  const savedNotifications={schema:1,user:'a',origin,model:structuredClone(notificationModel)};
  const returningEngine=new Engine(origin,async()=>structuredClone(savedNotifications));returningEngine.identity=async()=>({id:'a'});
  await returningEngine.initialize();
  returningEngine.model.cache.math.records.a.nodes[0].name='Changed since last visit';
  assert.equal(returningEngine.state().content_notifications.length,1);
  const notice=returningEngine.state().content_notifications[0];
  assert.equal(notice.summary,'Location changed');
  assert(!('details' in notice),'Large text snapshots are only sent when details open');
  const log=await returningEngine.action('/api/notification',{id:notice.id});
  assert.equal(log.before.path.join(' / '),'Math / a');
  assert.equal(log.after.path.join(' / '),'Math / Changed since last visit');
  await assert.rejects(returningEngine.action('/api/notification',{id:'not-known'}));
  const legacy=core.legacyNoticeDetails({title:'Notes',course_id:'math',course:'Math',
    revision_key:JSON.stringify(['updated',JSON.stringify([null,[{name:'Notes',description:'Saved text',parent:'math:unit'}]]),null])});
  assert.equal(legacy.path.join(' / '),'Math / Folder ID unit / Notes');
  assert.equal(legacy.description,'Saved text');
  assert.equal(notice.acknowledged,false);
  assert.equal(returningEngine.state().content_notifications[0].id,notice.id,'Polling must not create duplicates');
  await returningEngine.action('/api/settings',{acknowledge_notifications:[notice.id,'unknown']});
  assert.equal(returningEngine.state().content_notifications[0].acknowledged,true);
  assert.deepEqual(Array.from(returningEngine.settings.acknowledged_notifications),[notice.id]);
  const readSnapshot={schema:1,user:'a',origin,model:structuredClone(returningEngine.model),settings:structuredClone(returningEngine.settings)};
  const reloadEngine=new Engine(origin,async()=>structuredClone(readSnapshot));reloadEngine.identity=async()=>({id:'a'});
  await reloadEngine.initialize();
  assert.equal(reloadEngine.state().content_notifications[0].acknowledged,true,'Acknowledgment persists across loads');
  reloadEngine.model.cache.math.records.a.nodes[0].name='A further edit';
  assert.equal(reloadEngine.state().content_notifications.length,2);
  assert.equal(reloadEngine.state().content_notifications[0].acknowledged,false,'A later edit needs a new acknowledgment');
  const latest=reloadEngine.state().content_notifications[0];
  reloadEngine.model.cache.math.records.a.nodes[0].name='Changed since last visit';
  const reversal=reloadEngine.state().content_notifications[0];
  assert.notEqual(reversal.id,notice.id);
  assert.equal((await reloadEngine.action('/api/notification',{id:reversal.id})).before.path.at(-1),'A further edit');
  assert.equal((await reloadEngine.action('/api/notification',{id:latest.id})).after.path.at(-1),'A further edit');
  reloadEngine.model.content_notifications.find(n=>n.id===notice.id).detected=now-week-1;
  reloadEngine.model.content_notifications.find(n=>n.id===latest.id).detected=now-week-1;
  let pruned=false;
  reloadEngine.remote=async message=>{pruned=message.type==='prune';};
  const session=await reloadEngine.action('/api/session',{});
  assert(pruned&&session.notification_cutoff>=now-week);
  assert.deepEqual(Array.from(reloadEngine.state().content_notifications,n=>n.id),[reversal.id]);
  assert.equal(reloadEngine.settings.acknowledged_notifications.length,0);
  await assert.rejects(reloadEngine.action('/api/notification',{id:latest.id}));
  await assert.rejects(reloadEngine.action('/api/settings',{delete_notification:'unknown'}));
  await assert.rejects(reloadEngine.action('/api/settings',{delete_notification:[reversal.id]}));
  reloadEngine.remote=async message=>structuredClone(await worker.dispatch(structuredClone(message),school));
  await reloadEngine.save();
  const deleted=await reloadEngine.action('/api/settings',{delete_notification:reversal.id});
  assert.equal(deleted.content_notifications.length,0);
  await assert.rejects(reloadEngine.action('/api/notification',{id:reversal.id}));
  reloadEngine.model.cache.math.records.a.nodes[0].name='An edit after deletion';
  assert.equal(reloadEngine.state().content_notifications.length,1,'A new edit still notifies after deletion');
  console.log('Individual notification deletion, stale tabs, cleanup and later changes passed.');
  console.log('Notification expiration: seven-day boundary, old timestamps, saved details and read state passed.');
  const sample=new Engine(origin,async()=>({}));
  context.document={cookie:''};context.TextDecoder=TextDecoder;
  for(const [type,range,expected] of [['text/plain','bytes 0-3/4','test'],['text/plain','bytes 0-3/8',null],['text/plain','bytes 0-7/8',null],['text/html','bytes 0-3/4',null],['text/plain','bytes 0-65536/65537',null]]){
    context.fetch=async()=>new Response('test',{status:206,headers:{'Content-Type':type,'Content-Range':range}});
    assert.equal(await sample.request('/sample.txt',{textFile:true,cache:false}),expected);
  }
  let reads=0;
  sample.request=async()=>{reads++;return 'sample';};
  const textNode={id:'math:doc',kind:'file',extension:'txt',url:origin+'/sample.txt'};
  await sample.captureTextFiles([textNode,{...textNode,url:'https://elsewhere.example/a.txt'},{...textNode,extension:'pdf'},{...textNode,size:65537}]);
  assert.equal(reads,1,'Only small, school-hosted text files are fetched');
  await assert.rejects(reloadEngine.action('/api/settings',{acknowledge_notifications:'all'}));
  returningEngine.expire();assert.equal(returningEngine.state().content_notifications.length,0);
  console.log('Notifications: session baselines, first-load silence, changes, safe removals, cache upgrades and account isolation passed.');
  // Older verified records must be upgraded even when Blackboard's revision
  // is unchanged, then return to normal incremental reuse on the next refresh.
  const migration=new Engine(origin,async()=>({}));
  const rawWork={id:'work',title:'Essay',modified:'2026-12-01',body:'<p><strong>Read carefully.</strong></p>'};
  migration.model.stats={reused:0,changed:0};
  migration.model.cache.math={records:{work:{verified:true,revision:core.revision(rawWork),nodes:[],missing:0}}};
  migration.inventory=async()=>({complete:true,items:[rawWork]});
  let attachmentCalls=0;
  migration.listing=async()=>{attachmentCalls++;return {complete:true,items:[]};};
  const normalize=core.node;
  core.node=raw=>({id:'math:work',source_id:'work',course_id:'math',name:raw.title,kind:'assignment',description:'Read carefully.',description_html:raw.body,attachments:[]});
  await migration.course({id:'math'},false);
  core.node=normalize;
  assert.equal(migration.model.cache.math.records.work.description_version,1);
  assert.equal(migration.model.nodes[0].description_html,rawWork.body);
  await migration.course({id:'math'},false);
  assert.equal(attachmentCalls,1);assert.equal(migration.model.stats.reused,1);
  const deadline={course_id:'math',content_id:'work',title:'Essay',description:'Calendar summary',description_html:'<p>Calendar summary</p>'};
  assert.equal(core.classify([deadline],migration.model.nodes)[0].description_html,rawWork.body);
  assert.equal(core.classify([deadline],[{...migration.model.nodes[0],description_html:undefined}])[0].description_html,'');
  assert.equal(core.safeURL('javascript:alert(1)',origin),'');
  assert.equal(core.safeURL('/rubric.pdf#page=2',origin),origin+'/rubric.pdf#page=2');
  const folderRaw={id:'unit',title:'Unit',hasChildren:true,modified:'2026-12-01',body:'<a href="/guide">Guide</a>'};
  const folderNode={id:'math:unit',source_id:'unit',course_id:'math',name:'Unit',kind:'folder',description_html:folderRaw.body,attachments:[{name:'Guide',url:origin+'/guide'}]};
  const folders=new Engine(origin,async()=>({}));
  folders.model.courses=[{id:'math',name:'Math'}];
  folders.model.stats={changed:0,reused:0};
  folders.model.cache.math={complete:true,records:{unit:{verified:true,revision:core.revision(folderRaw),description_version:1,nodes:[folderNode]}}};
  const previousFolders=core.contentSnapshot(folders.model,origin);
  folders.inventory=async()=>({complete:true,items:[folderRaw]});
  core.node=()=>folderNode;
  await folders.course({id:'math'},false);
  core.node=normalize;
  assert.equal(folders.model.nodes[1].parent_id,'math:unit');
  assert.equal(core.contentChanges(previousFolders,folders.model,origin).length,0,'Indexing old folder links does not announce a change');
  await folders.course({id:'math'},false);
  assert.equal(folders.model.stats.reused,1);
  folders.inventory=async()=>({complete:true,items:[{...folderRaw,modified:'2026-12-02',body:undefined}]});
  folders.request=async()=>({status:503});
  await folders.course({id:'math'},false);
  assert.equal(folders.model.nodes[1].url,origin+'/guide','A failed detail request preserves saved folder links');
  assert.equal(folders.model.cache.math.failures[0].scope,'details');
  const wrapper=origin+'/webapps/blackboard/execute/displayIndividualContent?course_id=_course_1&content_id=_work_1';
  const direct=origin+'/webapps/assignment/uploadAssignment?content_id=_work_1&course_id=_course_1&group_id=&mode=view';
  assert.equal(core.launch(origin,'_course_1','_work_1','resource/x-bb-assignment',wrapper),direct);
  assert.equal(core.launch(origin,'','','resource/x-bb-assignment',wrapper),direct);
  assert.equal(new URL(core.launch(origin,'_course_1','_work_1','resource/x-bb-assignment',wrapper+'&group_id=_group_1')).searchParams.get('group_id'),'_group_1');
  for(const [type,link] of [
    ['resource/x-bb-asmt-test-link',wrapper],['resource/x-bb-document',wrapper],['',wrapper],
    ['resource/x-bb-assignment',direct+'&attempt_id=_attempt_1#attempt'],
    ['resource/x-bb-assignment','https://external.example/assignment'],
    ['resource/x-bb-assignment',wrapper.replace('_work_1','_different_1')],
  ])assert.equal(core.launch(origin,'_course_1','_work_1',type,link),link);
  const cachedWork={id:'_course_1:_work_1',source_id:'_work_1',course_id:'_course_1',name:'Essay',kind:'assignment',handler:'resource/x-bb-assignment',url:wrapper};
  const cachedView=core.presentation({courses:[{id:'_course_1',name:'Course',ink:'#123456'}],nodes:[cachedWork],
    deadlines:[{id:'deadline',course_id:'_course_1',content_id:'_work_1',title:'Essay',kind:'assignment',url:wrapper}],
    grades:[{id:'grade',course_id:'_course_1',title:'Essay',label:'8 / 10',assignment_id:'_work_1'}]}, {}, {}, origin);
  assert.equal(cachedView.assignments[0].url,direct);
  assert.equal(cachedView.calendar[0].url,direct);
  assert.equal(cachedView.graded[0].url,direct);
  assert.equal(cachedView.content_nodes[0].url,direct);
  assert.equal(cachedWork.url,wrapper,'Do not mutate stored crawl records');
  assert.equal(core.revision({title:'no revision'}),null);
  const scoreCourses=[{id:'math',name:'Math',ink:'#123456',fill:'#12345615'},{id:'empty',name:'No numeric grades'}];
  const scoreGrades=[
    {course_id:'math',title:'Essay',label:'8 / 10'},
    {course_id:'math',title:'Quiz',label:'0',points_earned:0,points_possible:20},
    {course_id:'math',title:'Awaiting score',label:'Submitted',points_earned:0,points_possible:100},
    {course_id:'math',title:'Total',label:'999 / 1000'},
    {course_id:'math',title:'Letter grade',label:'A'},
    {course_id:'math',title:'Unknown maximum',label:'90'},
    {course_id:'math',title:'Invalid denominator',label:'4 / 0'},
    {course_id:'empty',title:'Pending',label:'Not graded'},
  ];
  const scores=core.courseScores(scoreCourses,scoreGrades);
  assert.equal(scores.length,1);assert.equal(scores[0].percent,26.7);
  assert.equal(scores[0].earned,8);assert.equal(scores[0].possible,30);
  assert.equal(scores[0].ink,'#123456');
  assert.equal(core.gradePoints({label:'80%'}),null);
  assert.equal(core.gradePoints({label:'0',points_earned:null,points_possible:null}),null);
  assert.equal(core.courseScores(scoreCourses,[{course_id:'math',label:'11 / 10'}])[0].percent,110);
  const cachedScoreView=core.presentation({courses:scoreCourses,grades:scoreGrades},{course_colors:{math:'#abcdef'}},{},origin);
  assert.equal(cachedScoreView.score_lines[0].percent,26.7);
  assert.equal(cachedScoreView.score_lines[0].ink,'#abcdef');
  const failurePaths=core.contentFailures('math',[
    {id:'unit',title:'Unit <3>'},{id:'week',title:'Worksheets',parentId:'unit'},
    {id:'file',parentId:'week'}, {id:'cycle',title:'Loop',parentId:'cycle'},
  ],{file:{nodes:[{id:'math:file',name:'Saved.pdf',parent_id:'math:week'}]}},[
    {item_id:'week',scope:'folder',reason:'Denied',status:403},
    {item_id:'file',scope:'details',reason:'Unavailable',status:500},
    {item_id:'week',scope:'folder',reason:'Denied',status:403},
    {item_id:'',scope:'course',reason:'Unavailable'},
    {item_id:'missing',scope:'folder',reason:'Unavailable'},
    {item_id:'cycle',scope:'folder',reason:'Unavailable'},
  ]);
  assert.equal(failurePaths.length,5);
  assert.equal(failurePaths[0].path.join(' / '),'Course contents / Unit <3> / Worksheets');
  assert.equal(failurePaths[1].path.join(' / '),'Course contents / Unit <3> / Worksheets / Saved.pdf');
  assert.equal(failurePaths[2].path.join(' / '),'Course contents');
  assert.equal(failurePaths[3].path.at(-1),'Item missing');
  assert.equal(failurePaths[4].path.length,3); // Malformed parent cycles cannot loop forever.
  const listingEngine=new Engine(origin,async()=>({}));
  listingEngine.request=async path=>{if(path==='/first')return {status:200,data:{results:[{id:'kept'}],paging:{nextPage:'/failed'}}};throw Error('Network unavailable');};
  const partialListing=await listingEngine.listing('/first');
  assert.equal(partialListing.complete,false);assert.equal(partialListing.items[0].id,'kept');
  assert.match(partialListing.reason,/connection failed or timed out/);
  listingEngine.request=async()=>{const e=Error('Session expired');e.auth=true;throw e;};
  await assert.rejects(listingEngine.listing('/first'),e=>e.auth===true);
  const cutoff=core.yearAgo(now);
  const old={id:'old',course_id:'math',content_id:'old',title:'Old assignment',kind:'assignment',ts:cutoff-1,status:'todo'};
  const current={...old,id:'current',ts:now/1000};
  let view=core.presentation({courses:[],deadlines:[old,current,{...old,id:'undated',ts:0}],grades:[],nodes:[]},{},{},origin);
  assert.equal(view.assignments[0].finished,true);
  assert.equal(view.assignments[0].auto_completed,true);
  assert.equal(view.assignments[0].manual,true); // Must say locally done, not submitted on Blackboard.
  assert.equal(view.assignments[1].finished,false);
  assert.equal(view.assignments[2].finished,false);
  assert(!view.home_due.some(d=>d.id==='old'));
  assert.equal(old.status,'todo'); // No remote submission or mutation of submission evidence.
  const pending={id:'pending',course_id:'math',title:'Assembly',kind:'other',classification_pending:true};
  assert.equal(core.classify([pending],[],{math:{inventory_complete:true,complete:false}})[0].classification_pending,false);
  assert.equal(core.classify([pending],[],{math:{inventory_complete:false}})[0].classification_pending,true);
  assert.equal(core.courseList([{id:'membership-id',courseId:'math',modifiedDate:'2020-01-01',lastAccessDate:new Date().toISOString()}])[0].id,'math');

  // Only inventory metadata is read for old courses. Nested recent content,
  // unknown dates and failed inventories must not be discarded.
  const recent=new Date(now).toISOString(),ancient='2020-01-01T00:00:00Z';
  const ids=['old','current','nested','unknown','failed','empty','locked'];
  const activity=new Engine(origin,async()=>({}));
  activity.user='a';activity.started=performance.now();activity.save=async()=>{};activity.verify=async()=>{};
  activity.model.nodes=[{id:'stale',course_id:'old',kind:'link'}];
  activity.model.grades=[{id:'stale',course_id:'old'}];activity.model.cache={old:{records:{}}};
  activity.firstList=async paths=>({complete:true,items:paths[0].includes('gradebook')?[]:ids.map(id=>({id:'membership-'+id,course:{id,name:id,modifiedDate:ancient},lastAccessDate:recent}))});
  let revived=false;
  activity.inventory=async c=>({complete:!['failed','locked'].includes(c.id),activity_complete:c.id==='locked'?true:undefined,items:c.id==='empty'?[]:c.id==='nested'?[{modified:ancient},{modified:recent}]:[{modified:c.id==='unknown'?null:c.id==='current'||c.id==='old'&&revived?recent:ancient}]});
  activity.request=async path=>({status:path.includes('myGrades')?404:200,data:[]});
  const gradeCalls=[],contentCalls=[];
  activity.courseGrades=async c=>{gradeCalls.push(c.id);return [];};
  activity.course=async c=>{contentCalls.push(c.id);};
  await activity.run();
  assert.deepEqual(Array.from(activity.model.courses,c=>c.id),['current','nested','unknown','failed']);
  assert(!gradeCalls.includes('old')&&!contentCalls.includes('old'));
  assert.equal(activity.model.nodes.length,0);assert.equal(activity.model.grades.length,0);
  assert.equal(activity.model.cache.old,undefined);
  revived=true;await activity.run();assert(activity.model.courses.some(c=>c.id==='old'));

  const gradesEngine=new Engine(origin,async()=>({}));gradesEngine.user='a';
  const savedGrade={id:'saved',course_id:'math',title:'Essay',label:'8 / 10'};
  gradesEngine.model.grades=[savedGrade];
  gradesEngine.request=async()=>{throw Error('Network unavailable');};
  gradesEngine.listing=async()=>({complete:false,items:[]});
  assert.equal((await gradesEngine.courseGrades({id:'math'}))[0],savedGrade);
  assert.equal(gradesEngine.model.grade_errors.math,true);
  gradesEngine.request=async()=>{const e=Error('Session expired');e.auth=true;throw e;};
  await assert.rejects(gradesEngine.courseGrades({id:'math'}),e=>e.auth===true);
  const calls=[];let finish;
  const engine=new Engine(origin,async message=>{calls.push(message.type);return {acquired:true};});
  engine.user='a';engine.identity=async()=>({id:'a'});
  engine.run=()=>new Promise(resolve=>{finish=resolve;});
  const [a,b]=await Promise.all([engine.refresh(),engine.refresh()]);
  assert.equal(a.id,b.id);assert.equal(calls.filter(c=>c==='lease').length,1);
  engine.cancel();assert.throws(()=>engine.check());finish();await engine.running;
  assert.doesNotThrow(()=>engine.check());
  engine.cancel();assert.doesNotThrow(()=>engine.check()); // Idle cancel must not poison settings/session requests.
  await engine.action('/api/settings',{course_color:{id:'math',color:'#abcdef'}});
  assert.equal(engine.settings.course_colors.math,'#abcdef');
  engine.model.courses=[{id:'math'}];
  await engine.action('/api/settings',{add_custom_filter:{name:'Current',course_ids:['math','unknown']}});
  assert.equal(engine.settings.custom_filters[0].course_ids.length,1);
  await engine.action('/api/assignments',{action:'submitted',ids:['essay']});
  await engine.action('/api/assignments',{action:'unsubmit',ids:['essay']});
  assert.equal(engine.settings.marked.length,0);
  engine.identity=async()=>({id:'b'});engine.model.nodes=[{name:'private'}];
  await assert.rejects(engine.verify(),e=>e.auth===true);
  assert.equal(engine.model.nodes.length,0);assert.equal(engine.job.auth_required,true);
  const auth=new Engine(origin,async()=>{});let scheduled=0;
  await assert.rejects(auth.parallel([1,2,3,4,5],async()=>{scheduled++;const error=Error('expired');error.auth=true;throw error;},1));
  assert.equal(scheduled,1);
  console.log('Extension sender validation, native links, account isolation, refresh mutex, cancellation and preferences passed.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
