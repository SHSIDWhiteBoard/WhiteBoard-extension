/* Account-bound, read-only crawler in the school's isolated content-script world.
   Jobs survive navigation through per-course checkpoints, not persistent threads. */
globalThis.WBCrawler = class {
  constructor(origin,remote,{dashboard=false}={}){
    this.dashboardAttached=dashboard;
    this.origin=origin;this.remote=remote;this.model={courses:[],deadlines:[],grades:[],nodes:[],cache:{}};this.settings={};
    this.user='';this.controllers=new Set();this.cancelled=false;this.running=null;this.external=false;this.cache=new Map();
    this.queue=new WBRequestQueue(info=>this.requestPriority(info));
    this.courseRanks=new Map();this.resetContentVersion();
    this.focus={};
    this.notificationBaseline=null;
    this.job={id:'',busy:false,revision:0,stage:'authentication',message:'Checking Blackboard session…',percent:0,error:'',timings:{}};
  }
  resetContentVersion(){
    this.contentKey=crypto.randomUUID();this.contentRevision=0;this.contentUpdates=new Map();
    this.calendarSource=null;this.calendarRevision=0;
  }
  contentChanged(cid){
    this.contentUpdates.set(cid,++this.contentRevision);
  }
  check(){if(this.cancelled)throw Error('Refresh cancelled. Saved course links are kept.');}
  async sleep(ms){const end=Date.now()+ms;while(Date.now()<end){this.check();await new Promise(r=>setTimeout(r,Math.min(100,end-Date.now())));}}
  cancel(){
    if(this.running||this.starting)this.cancelled=true;
    this.queue.cancel();
    this.resumeSizes?.();
    this.wakeDashboard();
    for(const controller of this.controllers)controller.abort();
  }
  updateRanks(courses=this.model.courses){
    const settings=this.settings,now=Date.now()/1000;
    const filter=settings.custom_filters?.find(f=>f.id===settings.active_custom_filter);
    const active=new Set(filter?.course_ids||[]),favorites=new Set(settings.favorite_courses||[]);
    const days={'1w':7,'1m':30,'3m':90,'6m':180,'1y':365}[settings.inactivity];
    const upcoming=new Set(this.model.deadlines.filter(d=>d.kind==='assignment'&&d.ts>=now&&d.ts<now+30*86400).map(d=>d.course_id));
    this.courseRanks=new Map(courses.map(c=>{
      const seen=Math.max(this.observedActivity?.get(c.id)||0,this.model.cache[c.id]?.latest||c.activity||0);
      const preferred=(filter||days)&&(!filter||active.has(c.id))&&(!days||!seen||seen>=now-days*86400);
      const rank=preferred?1:favorites.has(c.id)?2:upcoming.has(c.id)||seen>now-30*86400?3:seen&&seen<WBCore.yearAgo()?5:4;
      return [c.id,rank];
    }));
  }
  requestPriority({kind,cid,iid}){
    if(kind==='identity'||kind==='courses')return -50;
    if(kind==='sizes'||kind==='text')return 90;
    const viewing=cid&&cid===this.focus.cid;
    if(viewing&&iid&&iid===this.focus.iid)return kind==='details'?-45:-44;
    if(kind==='calendar')return -40;
    const rank=viewing?0:(this.courseRanks.get(cid)??4);
    if(kind==='grades')return 60+rank;
    // A course can predate the material in it. Give its inventory a turn
    // after ordinary inventories, before unrelated attachment backlogs.
    if(rank===5&&kind==='inventory')return 22;
    // Keep new inventories moving across all courses even in a course with
    // hundreds of attachments. A course in view always takes the next slot.
    return rank*5+({changes:0,inventory:1,bulk:2,folder_links:3,attachments:6,details:8}[kind]??8);
  }
  setFocus({cid,iid,assignment}={}){
    if(assignment){
      const item=this.assignment(assignment);
      if(item){cid=item.course_id;iid=item.content_id;}
    }
    this.focus={cid:typeof cid==='string'?cid:'',iid:typeof iid==='string'?iid:'',assignment};
    if(assignment&&this.running&&this.pendingCourses?.has(cid)){
      this.trackRead(this.prioritizeAssignment());
    }
  }
  trackRead(request){
    // A clicked assignment or speculative listing can outlive the code
    // that asked for it. Observe failures immediately and drain these reads
    // before giving another tab the refresh lease.
    const observed=request.catch(error=>{if(error.auth)this.expire();});
    this.extraReads.add(observed);
    observed.then(()=>this.extraReads.delete(observed));
    return request;
  }
  assignment(id){
    const item=this.model.deadlines.find(d=>d.id===id);
    if(!item||item.content_id&&item.kind==='assignment')return item;
    return WBCore.classify([item],this.visibleModel().nodes,this.model.cache)[0];
  }
  itemDetail(cid,iid){
    const key=cid+':'+iid;
    this.detailRequests||=new Map();
    if(!this.detailRequests.has(key)){
      const path='/learn/api/public/v1/courses/'+encodeURIComponent(cid)+'/contents/'+encodeURIComponent(iid)+'?includeInActivityTracking=false';
      this.detailRequests.set(key,this.request(path));
    }
    return this.detailRequests.get(key);
  }
  async selectedDetail(cid,iid,revision){
    // A click may overlap either the inventory or the attachment listing.
    // Use the same read in both places, but never attach it to a different
    // course or to a revision that arrived while the request was in flight.
    let detail;
    try{detail=await this.itemDetail(cid,iid);}
    catch(error){if(error.auth||this.cancelled)throw error;return null;}
    const raw=detail.data;
    if(detail.status!==200||!raw?.id||String(raw.id)!==iid||raw.courseId&&raw.courseId!==cid)return null;
    return revision&&WBCore.revision(raw)&&!this.sameRevision(raw,revision)?null:raw;
  }
  async prioritizeAssignment(){
    const {cid,iid,assignment}=this.focus;
    if(!cid||!iid||!this.pendingCourses?.has(cid))return;
    const item=this.assignment(assignment),preview=this.previews.get(cid)?.get(iid);
    if(item?.kind!=='assignment'||item.course_id!==cid||item.content_id!==iid||preview?.some(n=>n.description||n.details_available))return;
    if(!preview&&this.model.cache[cid]?.records?.[iid]?.nodes?.some(n=>n.description))return;
    const job=this.job,raw=await this.selectedDetail(cid,iid);
    if(!raw||job!==this.job||this.cancelled||!this.pendingCourses.has(cid))return;
    const parent=WBCore.node({...raw,title:raw.title||item.title,contentHandler:raw.contentHandler||item.handler||'assignment'},cid,this.origin);
    const current=this.previews.get(cid)?.get(iid);
    if(!current?.some(n=>n.description||n.id.includes(':attachment:')))this.preview(cid,iid,this.linkNodes(parent,[]));
  }
  expire(){
    this.job.auth_required=true;this.cancel();
    this.model={user:this.user,courses:[],nodes:[],deadlines:[],grades:[],cache:{}};
    this.settings={};this.cache.clear();this.notificationBaseline=null;this.resetContentVersion();
    this.previews?.clear();this.readyCourses?.clear();this.pendingCourses?.clear();this.detailRequests?.clear();this.focus={};
  }
  watchLastLink(info,controller){
    const progress=this.linkProgress;
    if(!progress?.quickRetry||!progress.remaining.has(info.cid)||
       !['inventory','changes','bulk','folder_links','attachments','details'].includes(info.kind))return;
    // If one unanswered GET is holding up an otherwise responsive refresh,
    // use its first normal retry early. Never race the original request,
    // interrupt a streaming body or multiply retries on a slow connection.
    const check=()=>{
      if(controller.signal.aborted||this.cancelled||this.linkProgress!==progress||
         !progress.quickRetry||!progress.remaining.has(info.cid))return;
      if(progress.remaining.size>1||this.queue.active>1||this.queue.waiting.length||
         this.queue.limit<6||this.queue.pauseUntil>Date.now()||document.hidden){
        timer=setTimeout(check,1000);
        return;
      }
      progress.quickRetry=false;
      this.queue.metrics.stalled_link_retry=true;
      controller.abort();
    };
    let timer=setTimeout(check,6000);
    return ()=>clearTimeout(timer);
  }
  async request(path,{json=true,cache=true,method='GET',headers={},metadata=false,textFile=false,kind}={}){
    const url=new URL(path,this.origin);
    if(url.origin!==this.origin||url.protocol!=='https:'||url.username||url.password)throw Error('Blocked a request outside the school origin.');
    const key=method+':'+url.href;
    if(cache&&!metadata&&this.cache.has(key)){this.queue.metrics.cache_hits++;return this.cache.get(key);}
    const info=this.queue.describe(url,textFile?'text':metadata?'sizes':kind);
    for(let attempt=0;attempt<3;attempt++){
      this.check();
      await this.queue.acquire(info);
      const started=performance.now();let status=0;
      const controller=new AbortController();this.controllers.add(controller);const timer=setTimeout(()=>controller.abort(),25000);
      try{
        this.check();
        const h={Accept:json?'application/json':'text/html,application/xhtml+xml','X-Requested-With':'XMLHttpRequest',...headers};
        for(const part of document.cookie.split(';')){const [name,...value]=part.trim().split('=');if(/xsrf/i.test(name))h['X-Blackboard-XSRF']=value.join('=');}
        const priority=metadata||textFile||info.kind==='grades'?'low':
          info.cid&&info.cid===this.focus.cid?'high':'auto';
        const stopWatch=!attempt&&method==='GET'?this.watchLastLink(info,controller):null;
        let res;
        try{res=await fetch(url,{method,headers:h,priority,credentials:'same-origin',mode:'same-origin',signal:controller.signal});}
        finally{stopWatch?.();}
        status=res.status;
        if(new URL(res.url||url).origin!==this.origin||/\/webapps\/login|\/auth-provider/.test(new URL(res.url||url).pathname)){
          await res.body?.cancel();const error=Error('Your Blackboard session expired. Sign in on Original Blackboard.');error.auth=true;throw error;
        }
        if([429,503].includes(res.status)){
          const raw=res.headers.get('retry-after');const parsed=raw!=null&&raw.trim()!==''&&Number.isFinite(Number(raw))?Math.max(0,Number(raw)):Math.max(0,(Date.parse(raw)-Date.now())/1000);
          this.queue.pause(1000*(Number.isFinite(parsed)?parsed:2**attempt+Math.random()));await res.body?.cancel();
          if(attempt<2)continue;return {status:res.status,data:null,text:''};
        }
        if(metadata){const row={status:res.status,headers:Object.fromEntries(['content-type','content-length','content-range','content-encoding'].map(k=>[k,res.headers.get(k)||'']))};await res.body?.cancel();return row;}
        let rangeSize;
        if(textFile){
          const mime=res.headers.get('content-type')||'';
          const range=/^bytes 0-(\d+)\/(\d+)$/.exec(res.headers.get('content-range')||'');
          if(res.status===206&&range&&Number(range[1])+1===Number(range[2]))rangeSize=Number(range[2]);
          if((res.status!==200&&!rangeSize)||rangeSize>65536||Number(res.headers.get('content-length'))>65536||
             !/^(text\/(plain|csv|markdown|tab-separated-values|javascript|xml|x-[\w-]+)|application\/(json|javascript|xml|octet-stream))(;|$)/i.test(mime)){
            await res.body?.cancel();return null;
          }
        }
        let text='',bytes=0;
        if(res.body){
          const reader=res.body.getReader(),decoder=new TextDecoder();
          try{
            while(true){
              const {done,value}=await reader.read();if(done)break;
              bytes+=value.byteLength;
              if(textFile&&bytes>65536)return null;
              if(bytes>8*1024*1024)throw Error('Blackboard response exceeded the 8 MB safety limit.');
              text+=decoder.decode(value,{stream:true});
            }
            text+=decoder.decode();
          }finally{await reader.cancel();}
        }
        if(textFile){
          if((rangeSize&&rangeSize!==bytes)||/[\x00\ufffd]/.test(text)||/^\s*<(?:!doctype html|html|form)\b/i.test(text))return null;
          return text.replace(/\r\n?/g,'\n');
        }
        if(/id\s*=\s*["']loginForm["']/i.test(text)){const error=Error('Your Blackboard session expired.');error.auth=true;throw error;}
        let data=null;if(json&&text){try{data=JSON.parse(text);}catch{}}
        const row={status:res.status,data,text};
        if(cache&&res.status===200&&(!json||data!==null)&&text.length<250000&&this.cache.size<256)this.cache.set(key,row);
        return row;
      }catch(error){this.check();if(error.auth)throw error;if(attempt===2)throw Error('Could not read a Blackboard response. Check the connection and retry.');await this.sleep(250*(attempt+1));}
      finally{
        clearTimeout(timer);this.controllers.delete(controller);
        this.queue.release(info,key,attempt,status,performance.now()-started);
      }
    }
  }
  async identity(){
    for(const path of ['/learn/api/v1/users/me','/learn/api/public/v1/users/me']){
      const row=await this.request(path,{cache:false});
      if(row.status===200&&(row.data?.id||row.data?.uuid))return row.data;
      if(row.status===401||row.status===403){const error=Error('Sign in on Blackboard to open WhiteBoard.');error.auth=true;throw error;}
    }throw Error('Blackboard did not return your account. Open Original Blackboard and retry.');
  }
  async initialize(){
    this.cancelled=false;const user=await this.identity();this.user=String(user.id||user.uuid);
    this.verifiedAt=performance.now();
    const saved=await this.remote({type:'load',user:this.user});
    if(this.validSaved(saved)){WBCore.pruneNotifications(saved);this.restore(saved);}
    this.notificationBaseline=this.validSaved(saved)&&(this.model.baseline_ready??(this.model.files_indexed||Object.keys(this.model.cache).length))
      ?WBCore.contentSnapshot(this.model,this.origin):null;
    this.model.user=this.user;this.model.username=user.userName||user.username||'';
    this.model.user_name=typeof user.name==='object'?[user.name.given,user.name.family].filter(Boolean).join(' '):user.name||user.userName||'Blackboard account';
    this.job.message='Ready';this.job.revision++;
  }
  async verify(){
    if(this.verifying)return this.verifying;
    this.verifying=(async()=>{try{
      const user=await this.identity();if(String(user.id||user.uuid)!==this.user){const error=Error('The Blackboard account changed. Reload this page.');error.auth=true;throw error;}
    }catch(error){if(error.auth)this.expire();throw error;}})().finally(()=>this.verifying=null);
    return this.verifying;
  }
  validSaved(saved){
    return saved?.origin===this.origin&&saved.user===this.user&&saved.schema===1&&
      ['courses','deadlines','grades','nodes'].every(k=>Array.isArray(saved.model?.[k]))&&saved.model?.cache&&typeof saved.model.cache==='object';
  }
  restore(saved){
    const model=saved.model;
    this.resetContentVersion();
    // Chrome's runtime bridge uses JSON. Reconnect the view to the canonical
    // records so that a size update is also saved on subsequent refreshes.
    const nodes=Object.values(model.cache).flatMap(c=>Object.values(c.records||{}).flatMap(r=>r.nodes||[]));
    const cached=new Map(nodes.map(node=>[node.id,node]));
    if(model.nodesInCache)model.nodes.push(...nodes);
    else model.nodes=model.nodes.map(node=>cached.get(node.id)||node);
    delete model.nodesInCache;
    this.model=model;this.settings=saved.settings||{};this.settingsUpdated=saved.settingsUpdated||0;
  }
  snapshot(settingsOnly,deleteNotification){
    // Never transfer every description twice (through both nodes and cache).
    // A settings edit needs no coursework, even before the first checkpoint.
    if(settingsOnly){
      const value={courses:[],nodes:[],deadlines:[],grades:[],cache:{}};
      if(deleteNotification){
        const notice=this.model.content_notifications?.find(n=>n.id===deleteNotification);
        if(notice)value.content_notifications=[{id:notice.id,detected:notice.detected}];
      }
      return value;
    }
    const model=this.model;
    const nodes=model.nodes.filter(n=>!model.cache[n.course_id]?.records?.[n.source_id]?.nodes?.some(v=>v.id===n.id));
    return {...model,nodes,nodesInCache:true};
  }
  async save(settingsOnly=false,deleteNotification){
    this.check();await this.verify();this.check();
    if(!settingsOnly)this.collectNotifications();
    const result=await this.remote({type:'save',user:this.user,settingsOnly,deleteNotification,
      value:{schema:1,origin:this.origin,user:this.user,model:this.snapshot(settingsOnly,deleteNotification),
        settings:this.settings,settingsUpdated:this.settingsUpdated||0,updated:Date.now()}});
    if(result?.settings&&(result.settingsUpdated||0)>=(this.settingsUpdated||0)){this.settings=result.settings;this.settingsUpdated=result.settingsUpdated;}
    if(!settingsOnly){
      this.job.writes=(this.job.writes||0)+1;delete this.job.checkpoint_warning;
      this.job.revision++;
    }
  }
  async listing(path,onPage,kind){
    const items=[],seen=new Set(),ids=new Set();let next=path;
    for(let page=0;next&&page<30;page++){
      this.check();if(seen.has(next))return {items,complete:false,reason:'Blackboard repeated a listing page.'};seen.add(next);
      let row;
      try{row=await this.request(next,{kind,cache:kind!=='bulk'});}catch(error){if(error.auth||this.cancelled)throw error;return {items,complete:false,reason:'The connection failed or timed out while reading this section.'};}
      const list=WBCore.rows(row.data);
      if(row.status!==200||list===null)return {items,complete:false,status:row.status,reason:row.status===403?'Blackboard denied access to this section.':row.status===200?'Blackboard returned an unsupported listing response.':`Could not verify this section (HTTP ${row.status}).`};
      for(const item of list){const id=String(item.id||item.itemSourceId||item.columnId||item.item?.id||item.column?.id||item.courseId||item.course?.id||'');if(!id||ids.has(id))return {items,complete:false,reason:'The listing changed during refresh or contains unsupported items.'};ids.add(id);items.push(item);if(items.length>5000)return {items:items.slice(0,5000),complete:false,reason:'Course exceeds the 5,000-item limit.'};}
      next=row.data?.paging?.nextPage||row.data?.paging?.next||'';
      if(onPage)onPage(list,!!next);
    }return {items,complete:!next,reason:next?'The listing exceeds the pagination limit.':''};
  }
  async firstList(paths){let last;for(const path of paths){last=await this.listing(path);if(last.complete)return last;}return last;}
  stage(name,message,percent){this.job.stage=name;this.job.message=message;this.job.percent=percent;this.job.revision++;this.job.timings[name]=+( (performance.now()-this.started)/1000).toFixed(3);}
  async parallel(items,fn,limit=8){
    let cursor=0,stop=false;const result=new Array(items.length),errors=[];
    await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(cursor<items.length&&!stop){const i=cursor++;try{this.check();result[i]=await fn(items[i],i);}catch(error){errors.push(error);if(error.auth||this.cancelled){stop=true;if(error.auth)this.expire();}}}}));
    if(errors.some(e=>e.auth))throw errors.find(e=>e.auth);
    this.check();if(errors.length)throw errors[0];return result;
  }
  async refresh(options={}){
    if(this.running)return this.job;
    if(this.starting)return this.starting;
    this.starting=this.startRefresh(options).catch(error=>{
      this.job.error=error.message;this.job.auth_required||=!!error.auth;throw error;
    }).finally(()=>{if(!this.running){this.cancelled=false;this.job.busy=false;this.job.revision++;}this.starting=null;});
    return this.starting;
  }
  async startRefresh(options){
    this.flushOnCancel=false;this.cancelled=false;this.job.busy=true;this.job.error='';
    // Only the content script's immediate, first refresh can use the identity
    // just fetched by initialize(). UI actions cannot pass this flag through.
    const current=options.initial&&!this.job.id&&performance.now()-this.verifiedAt<1000;
    this.verifiedAt=undefined;
    if(!current)await this.verify();
    const lease=await this.remote({type:'lease',user:this.user});
    if(this.cancelled&&lease.acquired)await this.remote({type:'release',user:this.user}).catch(()=>{});
    this.check();
    if(!lease.acquired){this.external=true;this.peerVersion='';return {...this.job,busy:true,message:'Another Blackboard tab is refreshing this account.'};}
    this.external=false;this.cache.clear();this.started=performance.now();
    this.queue.resetMetrics();this.updateRanks();
    this.job={id:crypto.randomUUID(),busy:true,revision:this.job.revision+1,stage:'courses',kind:'refresh',message:'Loading courses…',percent:.05,error:'',timings:{},metrics:this.queue.metrics};
    this.running=this.run(options).catch(error=>{
      this.job.error=error.message;this.job.auth_required||=!!error.auth;
      if(error.auth)this.expire();
    }).finally(async()=>{
      await this.remote({type:'release',user:this.user}).catch(()=>{});this.running=null;this.cancelled=false;
      this.job.busy=false;this.job.revision++;this.job.timings.elapsed=+((performance.now()-this.started)/1000).toFixed(3);
      this.wakeDashboard();
      this.queue.resetMetrics();
    });
    return this.job;
  }
  wakeDashboard(){
    this.urgentRevision=this.job.revision;
    this.endWait?.();
  }
  localProgress(){
    // The status line can change on each poll without rebuilding the
    // dashboard, saving a course name or waking a tab for a timer tick.
    const job=this.job;
    if(!job.busy||job.auth_required||this.cancelled)return job;
    const pause=this.queue.pauseUntil-Date.now();
    if(pause>0)return {...job,message:`Blackboard requested a pause. Resuming in ${Math.ceil(pause/1000)} s.`};
    const links=this.linkProgress;
    if(links?.remaining.size===1){
      const [[cid,work]]=links.remaining;
      const name=this.model.courses.find(c=>c.id===cid)?.name;
      const course=name?(name.length>45?name.slice(0,44)+'…':name):'Checking course activity';
      const elapsed=Math.floor((performance.now()-links.since)/1000);
      const count=links.total>1?`Checked ${links.total-1} of ${links.total} courses. `:'';
      let step=work.folders?`${work.folders} folder${work.folders===1?'':'s'} checked`:'Reading contents';
      if(work.items)step=work.items.done<work.items.total
        ?`${work.items.done} of ${work.items.total} items checked`:'Finishing link checks';
      return {...job,message:count+course+' · '+step+(elapsed>0?` · ${elapsed} s`:'')};
    }
    if(links&&!links.remaining.size&&job.timings.deadlines==null)
      return {...job,message:'Courses checked. Waiting for calendar dates…'};
    const sizes=this.sizeProgress;
    if(job.links_checked&&sizes&&sizes.done<sizes.total)
      return {...job,message:`Course links checked. Checking file sizes in the background · ${sizes.done} of ${sizes.total}`};
    return job;
  }
  async progress(wait){
    // Hold the dashboard's next poll here instead of sleeping in the UI.
    // A selected assignment or the final link check can wake it immediately.
    // Coalesce ordinary updates and share the timer across overlapping polls.
    if(wait?.id&&wait.id===this.job.id&&this.job.busy&&!this.external&&
       !this.job.links_checked&&wait.revision>=(this.urgentRevision||0)){
      this.progressWait??=new Promise(resolve=>{
        const timer=setTimeout(()=>this.endWait?.(),300);
        this.endWait=()=>{
          clearTimeout(timer);
          this.endWait=null;
          this.progressWait=null;
          resolve();
        };
      });
      await this.progressWait;
    }
    if(this.external){
      const peer=await this.remote({type:'peer-progress',user:this.user});
      const version=peer?.id+':'+(peer?.writes||0);
      if(!peer?.busy||this.peerVersion!==version){
        // The owner advances writes only after a verified checkpoint lands.
        // Progress polling between checkpoints stays local to the browser.
        await this.verify();
        const saved=await this.remote({type:'load',user:this.user});
        if(this.validSaved(saved)){
          this.restore(saved);
          if(this.notificationBaseline)this.notificationBaseline=WBCore.contentSnapshot(this.model,this.origin);
        }
        this.peerVersion=version;
      }
      if(peer?.busy)return {...peer,external:true,message:'Another tab: '+peer.message};
      this.external=false;this.job.busy=false;this.job.revision++;
    }return this.localProgress();
  }
  async join(promises){
    // Never release the refresh lease while another branch can still publish.
    const results=await Promise.allSettled(promises);
    const failure=results.find(r=>r.reason?.auth)||results.find(r=>r.status==='rejected');
    if(failure)throw failure.reason;
    this.check();
    return results.map(result=>result.value);
  }
  markTime(name){
    if(this.job.timings[name]!=null)return;
    this.job.timings[name]=+((performance.now()-this.started)/1000).toFixed(3);
    if(name==='first_file'||name==='first_assignment')this.wakeDashboard();
  }
  calendarReads(){
    const start=encodeURIComponent(new Date(Date.now()-186*86400000).toISOString());
    const end=encodeURIComponent(new Date(Date.now()+366*86400000).toISOString());
    const paths=[
      `/learn/api/v1/calendars/dueDateCalendarItems?startDate=${start}&endDate=${end}`,
      `/learn/api/v1/calendars/calendarItems?startDate=${start}&endDate=${end}`];
    // Read dates while memberships are on the wire. Only interpret course
    // names and IDs after this account's current enrollments are known.
    return paths.map(path=>this.request(path).catch(error=>({error})));
  }
  async calendars(courses,reads=this.calendarReads()){
    const previous=this.model.deadlines,native=[],extra=[];
    const publish=(keepSaved)=>{
      // The public fallback can also return dates already supplied by the
      // native feed. Prefer native rows and their richer launch metadata.
      const dates=[...(keepSaved?previous:[]),...extra.flat(),...native.flat()];
      const visible=dates.filter(item=>!this.excluded.has(item.course_id));
      this.model.deadlines=[...new Map(visible.map(d=>[d.course_id+':'+d.id,d])).values()];
      this.updateRanks(courses);
      this.job.revision++;
      if(this.model.deadlines.some(d=>d.kind==='assignment'))this.markTime('first_assignment');
    };
    let partial=false;
    await this.parallel(reads,async (pending,index)=>{
      const result=await pending;
      if(result.error){if(result.error.auth||this.cancelled)throw result.error;return;}
      if(result.status!==200||!WBCore.rows(result.data))return;
      native[index]=WBCore.calendar(result.data,courses,this.origin);
      if(native[index].length)publish(true);
      const next=result.data?.paging?.nextPage||result.data?.paging?.next;
      if(next){
        const rest=await this.listing(next,page=>{
          native[index].push(...WBCore.calendar(page,courses,this.origin));
          publish(true);
        },'calendar');
        if(!rest.complete)partial=true;
      }
    },2);
    // A native feed can contain both due dates and events. The public API
    // rejects a single 552-day window, so fill gaps in overlapping windows
    // shorter than its 16-week maximum. Boundary duplicates share one ID.
    const haveDates=native[0]||native[1]?.some(d=>d.kind==='assignment');
    const haveEvents=native[1]||native[0]?.some(d=>d.kind==='other'&&!d.classification_pending);
    if(partial||!haveDates||!haveEvents){
      const day=86400000,now=Date.now(),paths=[];
      for(let from=-186;from<366;from+=111){
        const since=encodeURIComponent(new Date(now+from*day).toISOString());
        const until=encodeURIComponent(new Date(now+Math.min(366,from+111)*day).toISOString());
        paths.push(`/learn/api/public/v1/calendars/items?since=${since}&until=${until}&limit=200`);
      }
      const complete=await this.parallel(paths,async(path,index)=>{
        extra[index]=[];
        const result=await this.listing(path,page=>{
          extra[index].push(...WBCore.calendar(page,courses,this.origin));
          if(page.length)publish(true);
        },'calendar');
        return result.complete;
      },2);
      partial=!complete.every(Boolean);
    }
    if(partial)this.model.errors.calendar='Some calendar dates could not be verified. Saved dates were retained.';
    publish(partial);
    this.markTime('deadlines');
    this.job.revision++;
  }
  async run({full=false,retry_failed=false}={}){
    this.model.errors={};
    this.inventories=new Map();this.excluded=new Set();this.observedActivity=new Map();
    this.lastWrite=this.started;this.forceCheckpoint=false;this.detailRequests=new Map();
    this.dirtyCourses=new Set();this.commits=0;this.savedCommits=0;
    this.previews=new Map();this.readyCourses=new Map();
    this.prepared=new WeakMap();this.textTasks=[];this.pendingCourses=new Set();this.extraReads=new Set();
    this.model.stats={reused:0,added:0,changed:0,removed:0,pending_removal:0};
    const previous=this.model.courses;
    let courses=previous,calendarRequests;
    if(!retry_failed){
      const u=encodeURIComponent(this.user),enrollments=this.firstList([
        `/learn/api/v1/users/${u}/memberships?expand=course`,`/learn/api/public/v1/users/${u}/courses`, '/learn/api/v1/users/me/memberships?expand=course']);
      calendarRequests=this.calendarReads();
      let membership;
      try{
        membership=await enrollments;
        if(!membership?.complete)throw Error(membership?.reason||'Could not load courses.');
      }catch(error){
        if(error.auth)this.expire();
        await Promise.allSettled(calendarRequests);
        throw error;
      }
      courses=WBCore.courseList(membership.items);
      const ids=new Set(courses.map(c=>c.id));
      const known=new Map(previous.map(c=>[c.id,c]));
      this.model.courses=courses.filter(c=>known.has(c.id)).map(c=>({...c,activity:known.get(c.id).activity}));
      for(const old of previous)if(!ids.has(old.id))this.contentChanged(old.id);
      this.model.nodes=this.model.nodes.filter(n=>ids.has(n.course_id));
      this.model.grades=this.model.grades.filter(g=>ids.has(g.course_id));
      this.model.cache=Object.fromEntries(Object.entries(this.model.cache).filter(([id])=>ids.has(id)));
      this.model.grade_errors={};
    }
    // A cancelled first index is still a first visit after it resumes.
    this.model.baseline_ready??=!!this.notificationBaseline;
    this.model.files_indexed=false;
    this.updateRanks(courses);
    this.stage('course_activity','Checking assignments and course links…',.1);
    const cutoff=WBCore.yearAgo();
    const active=new Map(this.model.courses.map(c=>[c.id,c]));
    const showCourse=(course,activity)=>{
      active.set(course.id,{...course,activity});
      this.model.courses=courses.filter(c=>active.has(c.id)).map(c=>active.get(c.id));
    };
    const progress=this.linkProgress={total:courses.length,since:performance.now(),quickRetry:!full&&!retry_failed&&courses.length>1,
      remaining:new Map(courses.map(c=>[c.id,{folders:0}]))};
    let completed=0;
    const gradeTasks=[];
    const loadGrades=async course=>{
      const values=await this.courseGrades(course);
      this.check();
      this.model.grades=this.model.grades.filter(g=>g.course_id!==course.id).concat(values);
      this.job.revision++;
    };
    const checkCourse=async course=>{
      const cid=course.id,checkFiles=!retry_failed||this.model.cache[cid]?.complete===false;
      if(checkFiles){
        this.pendingCourses.add(cid);
        if(this.focus.assignment&&this.focus.cid===cid)this.trackRead(this.prioritizeAssignment());
        const publish=rows=>{
          const latest=Math.max(0,...rows.map(WBCore.modified));
          // Keep fresh evidence across calendar updates, even when the
          // enrollment date or the previous snapshot made this course old.
          if(latest>=cutoff&&latest>(this.observedActivity.get(cid)||this.model.cache[cid]?.latest||course.activity||0)){
            this.observedActivity.set(cid,latest);
            this.updateRanks(courses);
          }
          if(!active.has(cid)){
            if(latest<cutoff)return;
            showCourse(course,latest);
          }
          this.previewRows(course,rows);
        };
        const inv=await this.inventory(course,{full:full||retry_failed,publish});
        this.check();
        const dates=inv.items.map(WBCore.modified);
        const latest=dates.length?Math.max(...dates):course.activity;
        // Recheck every enrollment on every run, including inactive courses.
        if(!retry_failed&&(inv.activity_complete??inv.complete)&&dates.every(Boolean)&&latest>0&&latest<cutoff){
          this.excluded.add(cid);active.delete(cid);this.pendingCourses.delete(cid);
          this.model.courses=this.model.courses.filter(c=>c.id!==cid);
          this.model.nodes=this.model.nodes.filter(n=>n.course_id!==cid);
          this.model.grades=this.model.grades.filter(g=>g.course_id!==cid);
          this.model.deadlines=this.model.deadlines.filter(d=>d.course_id!==cid);
          delete this.model.cache[cid];this.previews.delete(cid);this.contentChanged(cid);
          this.job.revision++;
          return;
        }
        showCourse(course,latest);inv.latest=latest;
        this.inventories.set(cid,inv);
      }
      if(!retry_failed||this.model.grade_errors?.[cid]){
        // Observe errors now, then wait for the independent grade work later.
        gradeTasks.push(loadGrades(course).catch(error=>{if(error.auth)this.expire();return error;}));
      }
      if(checkFiles){
        await this.course(course,full,retry_failed);
        this.inventories.delete(cid);
      }
    };
    const ordered=courses.slice().sort((a,b)=>this.courseRanks.get(a.id)-this.courseRanks.get(b.id));
    const calendar=retry_failed?null:this.calendars(courses,calendarRequests);
    const links=this.parallel(ordered,async course=>{
      await checkCourse(course);
      progress.remaining.delete(course.id);
      if(progress.remaining.size===1)progress.since=performance.now();
      if(!progress.remaining.size)this.job.timings.last_course_wait=+((performance.now()-progress.since)/1000).toFixed(3);
      this.stage('checking_links',`Checked ${++completed} of ${courses.length} courses. New links appear as they arrive.`,.1+.7*completed/Math.max(1,courses.length));
    },ordered.length);
    try{
      await this.join([calendar,links]);
      this.linkProgress=null;
      // Retain raw calendar evidence. The dashboard matches it against the
      // currently visible rows, so replaced attachment links cannot accumulate.
      this.stage('file_links','Course links checked. Finishing grades, text and sizes…',.82);
      this.job.links_checked=true;
      this.wakeDashboard();
      if(!retry_failed&&!this.textTasks.length)this.model.baseline_ready=true;
      this.scheduleCheckpoint(true);
      const text=this.parallel(this.textTasks,task=>task(),6);
      await this.join([text.then(()=>{
        if(!retry_failed)this.model.baseline_ready=true;
        // A last course waiting for a text comparison should be available on
        // the next visit even if the user closes the tab during size checks.
        if(this.textTasks.length)this.scheduleCheckpoint(true);
      }),this.checkSizes()]);
    }finally{
      this.linkProgress=null;this.sizeProgress=null;
      const errors=await Promise.all(gradeTasks);
      this.pendingCourses.clear();
      await Promise.all(this.extraReads);
      for(const cid of this.previews.keys())this.contentChanged(cid);
      for(const cid of this.readyCourses.keys())this.contentChanged(cid);
      this.readyCourses.clear();
      this.previews.clear();this.inventories.clear();this.observedActivity.clear();this.detailRequests.clear();this.cache.clear();
      this.textTasks=null;this.prepared=null;
      await this.finishCheckpoints();
      const error=errors.find(e=>e?.auth)||errors.find(Boolean);
      if(error)throw error;
    }
    if(Object.keys(this.model.grade_errors||{}).length)this.model.errors.grades='Some course grades could not be verified; available and saved grades are shown. Use Retry failed courses to try again.';
    this.check();this.model.files_indexed=true;
    this.stage('saving','Saving the refreshed dashboard…',.99);
    if(!retry_failed)this.model.fetched_at=Date.now()/1000;
    await this.save();this.stage('complete',Object.values(this.model.cache).some(c=>!c.complete)||Object.keys(this.model.grade_errors||{}).length?'Refresh finished; some courses need attention.':'Refresh complete.',1);
  }
  scheduleCheckpoint(force=false){
    if(!this.running||this.cancelled)return;
    if(this.checkpoint){this.forceCheckpoint||=force;return;}
    const now=performance.now();
    if(!force&&now-this.lastWrite<2200)return;
    this.lastWrite=now;
    const completed=this.commits;
    this.checkpoint=this.save().then(()=>{this.savedCommits=completed;}).catch(error=>{
      if(error.auth)this.expire();
      // A later checkpoint and the final save will retry transient failures.
      else if(!this.cancelled)this.job.checkpoint_warning=true;
    }).finally(()=>{
      this.checkpoint=null;
      if(this.forceCheckpoint){
        this.forceCheckpoint=false;
        if(this.savedCommits<this.commits)this.scheduleCheckpoint(true);
      }
    });
  }
  async finishCheckpoints(){
    while(this.checkpoint)await this.checkpoint;
    if(this.job.auth_required){const error=Error('Blackboard session expired.');error.auth=true;throw error;}
    // A user cancellation can keep completed courses. Never persist previews,
    // resume a cancelled branch, or bypass a rate limit to do this.
    if(this.flushOnCancel&&this.cancelled&&this.commits>this.savedCommits&&this.queue.pauseUntil<=Date.now()){
      this.cancelled=false;
      try{await this.save();}finally{this.cancelled=true;}
    }
  }
  async waitForLinkDisplay(){
    // Give the dashboard its first frame with the checked URLs before
    // competing for bandwidth with potentially thousands of size probes.
    // A hidden, missing or suspended frame must not stall the refresh.
    if(!this.dashboardAttached||document.hidden||this.job.timings.links_displayed!=null)return;
    await new Promise(resolve=>{
      const timer=setTimeout(()=>this.resumeSizes?.(),3000);
      this.resumeSizes=()=>{
        clearTimeout(timer);
        this.resumeSizes=null;
        resolve();
      };
    });
    this.check();
  }
  async checkSizes(){
    const pending=this.visibleModel().nodes.filter(n=>n.kind==='file'&&n.size==null&&new URL(n.url).origin===this.origin&&(!n.size_checked||Date.now()-n.size_checked>86400000));
    if(pending.length)await this.waitForLinkDisplay();
    // Probe a shared link once even when it occurs in several courses.
    const byURL=new Map();
    for(const node of pending){
      if(!byURL.has(node.url))byURL.set(node.url,[]);
      byURL.get(node.url).push(node);
    }
    const sizes=this.sizeProgress={done:0,total:byURL.size};
    const probe=async group=>{
      const node=group[0];
      const api=/\/attachments\/[^/]+\/download/.test(node.url);
      let row;
      try{
        row=await this.request(node.url,{method:api?'GET':'HEAD',headers:api?{Range:'bytes=0-0'}:{},metadata:true,cache:false});
        if(!api&&![200,403,404].includes(row.status))row=await this.request(node.url,{headers:{Range:'bytes=0-0'},metadata:true,cache:false});
      }catch(error){if(error.auth||this.cancelled)throw error;}
      const h=row?.headers||{},range=/^bytes 0-0\/(\d+)$/.exec(h['content-range']),mime=h['content-type'];
      if((!h['content-encoding']||h['content-encoding']==='identity')&&mime&&(!/html|json/i.test(mime)||(api&&row.status===206&&range))){
        if(row.status===206&&range)node.size=Number(range[1]);
        else if(row.status===200&&/^\d+$/.test(h['content-length']))node.size=Number(h['content-length']);
      }
      for(const target of group){
        target.size=node.size;target.size_checked=Date.now();
        if(node.size!=null)this.contentChanged(target.course_id);
      }
      // The dashboard polls progress separately from the content snapshot.
      // Move the bar with each finished URL without rebuilding the file list.
      sizes.done++;
      this.job.percent=.82+.15*sizes.done/sizes.total;
      if(sizes.done%128===0)this.job.revision++;
      if(sizes.done%512===0)this.scheduleCheckpoint();
    };
    // When a busy browser missed the display window, let a single probe
    // make progress without filling every connection before the first frame.
    const groups=[...byURL.values()];
    while(groups.length&&this.dashboardAttached&&!document.hidden&&this.job.timings.links_displayed==null){
      this.check();
      await probe(groups.pop());
    }
    await this.parallel(groups,probe,10);
  }
  async courseGrades(course){
    const id=encodeURIComponent(course.id),u=encodeURIComponent(this.user);
    this.model.grade_errors||={};
    const paths=[{path:'/webapps/bb-mygrades-BBLEARN/myGrades?course_id='+id+'&stream_name=mygrades&is_stream=false',html:true},
      {path:`/learn/api/v1/users/${u}/courses/${id}/gradebook/grades`},{path:`/learn/api/v1/courses/${id}/gradebook/grades?userId=${u}`}];
    for(const {path,html} of paths){
      try{
        if(html){
          const page=await this.request(path,{json:false});
          if(page.status!==200)continue;
          const values=WBCore.htmlGrades(page.text,course.id,this.origin);
          if(!values.length&&!WBCore.gradePageComplete(page.text))continue;
          delete this.model.grade_errors[course.id];return values;
        }
        const result=await this.listing(path);
        if(result.complete){delete this.model.grade_errors[course.id];return WBCore.grades(result.items,course.id,this.origin);}
      }catch(error){if(error.auth||this.cancelled)throw error;}
    }
    this.model.grade_errors[course.id]=true;
    return this.model.grades.filter(g=>g.course_id===course.id);
  }
  async inventory(course,{full=false,publish}={}){
    const cid=course.id,id=encodeURIComponent(cid),base=`/learn/api/public/v1/courses/${id}/contents`;
    const saved=this.model.cache[cid],old=saved?.records||{};
    // On upgrade, request the complete listing once. The previous parser
    // retained only one description field, so a compact manifest is insufficient.
    const compact=!full&&Object.keys(old).length>0&&!Object.values(old).some(r=>r.verified&&!r.missing&&!r.resource_version);
    const fields='&fields=id,parentId,created,modified,hasChildren,contentHandler';
    const started=Math.floor(Date.now()/1000);
    // Inclusive, whole-second overlap also covers edits while the previous
    // refresh was in progress. A filtered listing is never deletion evidence.
    const since=compact&&saved.cursor?Math.floor(Math.min(started,saved.cursor))-1:0;
    const root=base+'?recursive=true&limit=200';
    const plain=base+'?limit=200';
    const query=since>0?'&modified='+encodeURIComponent(new Date(since*1000).toISOString())+'&modifiedCompare=greaterOrEqual':'';
    const changes=path=>this.listing(path+query,page=>publish?.(page.filter(row=>WBCore.stamp(row.modified)>=since)),'changes');
    const read=async (path,onPage=publish)=>{
      let response=await this.listing(path+(compact?fields:''),compact?null:onPage);
      if(compact&&[400,422].includes(response.status))response=await this.listing(path,onPage);
      response.path=path;
      return response;
    };
    // If recursion was forbidden, go directly to the root and every accessible
    // branch on the next visit. Full refresh tries recursive access again.
    const useFolders=compact&&saved.walkFolders;
    // Start a second paged listing while a large, active course is still
    // sending the public inventory. Never prefetch inactive or cached courses.
    let earlyBulk;
    const prefetch=!full&&!saved&&this.extraReads&&this.pendingCourses?.has(cid);
    const firstPages=(rows,more)=>{
      publish?.(rows);
      if(prefetch&&more&&!earlyBulk&&rows.some(r=>WBCore.modified(r)>=WBCore.yearAgo())&&
          rows.filter(r=>this.bulkCandidate(r,false)).length>=2)
        earlyBulk=this.trackRead(this.nativeListing(root));
    };
    const [primary,delta]=await this.join([read(useFolders?plain:root,firstPages),query&&saved.recursive&&!useFolders?changes(root):null]);
    let inv=primary;
    if(!inv.complete&&!useFolders){
      const fallback=await read(plain);
      if(fallback.complete||!inv.items.length)inv=fallback;
    }
    if(!inv.complete){
      const path=`/learn/api/v1/courses/${id}/contents?limit=200&includeInActivityTracking=false`;
      const fallback=await this.listing(path,publish);
      if(fallback.complete||!inv.items.length)inv={...fallback,path};
    }
    inv.activity_complete=inv.complete;
    inv.failures=inv.complete?[]:[{item_id:'',scope:'course',reason:inv.reason,status:inv.status}];
    const known=new Map(inv.items.map(row=>[String(row.id),row]));
    const sources=new Map(inv.items.map(row=>[String(row.id),inv.path]));
    const folders=rows=>rows.filter(row=>row.hasChildren||/folder|lesson/.test(WBCore.handler(row))||old[row.id]?.nodes?.[0]?.kind==='folder');
    const parents=new Set(inv.items.map(row=>String(row.parentId||'')).filter(Boolean));
    // Learn can accept recursive=true but return only the root. Revisit every
    // ambiguous branch and check the last known parent of missing children.
    const missingParents=new Map();
    for(const [key,record] of Object.entries(old)){
      if(known.has(key))continue;
      const parent=record.revision?.[1]||record.nodes?.[0]?.parent_id?.slice(cid.length+1);
      if(parent){
        if(!missingParents.has(parent))missingParents.set(parent,[]);
        missingParents.get(parent).push(key);
      }
    }
    const recursive=inv.path===root&&inv.complete&&(parents.size>0||!folders(inv.items).length);
    const expand=(rows,descendants,all)=>folders(rows).filter(f=>all||missingParents.get(String(f.id))?.some(key=>!known.has(key))||
      (f.hasChildren&&!descendants.has(String(f.id))&&!saved?.emptyFolders?.includes(String(f.id))));
    const queue=expand(inv.items,parents,full||!recursive);
    const empty=new Set(full?[]:saved?.emptyFolders||[]),seen=new Set();
    const previouslyDenied=new Set((saved?.failures||[]).filter(f=>f.scope==='folder'&&f.status===403).map(f=>f.item_id));
    for(const p of parents)empty.delete(p);
    const readFolder=async row=>{
      const suffix='/'+encodeURIComponent(row.id)+'/children?limit=200&includeInActivityTracking=false';
      const notify=page=>publish?.(page.map(child=>({...child,parentId:child.parentId||row.id})));
      // A new child can live under an old parent. Walk all returned folders.
      const oldBranch=(useFolders||primary.status===403)&&WBCore.modified(row)<WBCore.yearAgo();
      const descend=!full&&!oldBranch&&!previouslyDenied.has(String(row.id));
      let result=await read(base+suffix+(descend?'&recursive=true':''),notify);
      if(!result.complete&&descend){
        const other=await read(base+suffix,notify);
        if(other.complete||!result.items.length)result=other;
      }
      // A direct 403 is already a useful answer. Report the exact folder,
      // keep its old links, and retry the public path on every visit. An
      // explicit full refresh or retry also checks the native alternative.
      if(!result.complete&&(full||result.status!==403)){
        const path=`/learn/api/v1/courses/${id}/contents`+suffix;
        const other=await this.listing(path,notify);
        if(other.complete||!result.items.length)result={...other,path};
      }
      return {parent:String(row.id),children:result};
    };
    // Start the next level as each branch arrives. One slow sibling must
    // not hold up a whole level of folders. Keep the same per-course cap.
    const reading=new Map();
    const work=this.linkProgress?.remaining.get(cid);
    try{
      while(queue.length||reading.size){
        while(queue.length&&reading.size<10&&seen.size<500&&inv.items.length<5000){
          const row=queue.shift(),key=String(row.id);
          if(seen.has(key))continue;
          seen.add(key);
          reading.set(key,readFolder(row));
        }
        if(!reading.size)break;
        const {parent,children}=await Promise.race(reading.values());
        reading.delete(parent);
        this.check();
        if(work)work.folders++;
        if(!children.complete){
          inv.complete=false;inv.reason=children.reason;
          inv.failures.push({item_id:parent,scope:'folder',reason:children.reason,status:children.status});
          if(children.items.length||children.status!==403)inv.activity_complete=false;
        }else if(!children.items.length)empty.add(parent);
        else empty.delete(parent);
        const descendants=new Set();
        for(const child of children.items){
          const key=String(child.id),existing=known.get(key);
          if(child.parentId&&String(child.parentId)!==parent)descendants.add(String(child.parentId));
          if(existing){
            if(existing.id!==parent)existing.parentId||=parent;
            existing.body??=child.body;existing.description??=child.description;
            continue;
          }
          if(inv.items.length>=5000)break;
          child.parentId||=parent;known.set(key,child);inv.items.push(child);
          sources.set(key,children.path);
        }
        for(const p of descendants)empty.delete(p);
        queue.push(...expand(children.items,descendants,full||!children.complete||!descendants.size).filter(row=>!seen.has(String(row.id))));
      }
    }catch(error){
      if(error.auth)this.expire();
      // Keep the lease until all sibling reads and their callbacks settle.
      await this.join([...reading.values()]);
      throw error;
    }
    if(queue.length||inv.items.length>=5000){
      inv.complete=false;inv.activity_complete=false;inv.reason='Course exceeds the crawl limit.';
      for(const row of queue.length?queue:[{}])inv.failures.push({item_id:String(row.id||''),scope:'folder',reason:inv.reason});
    }
    // Compact rows catch moves, removals and older content newly made visible.
    // Only hydrate matching revisions from the overlapping changes response.
    const merge=result=>{
      if(!result?.complete)return;
      for(const item of result.items){
        const current=known.get(String(item.id));
        if(!current||WBCore.stamp(item.modified)<since||!item.title)continue;
        if(!this.sameRevision(item,WBCore.revision(current)))continue;
        Object.assign(current,item);
      }
    };
    merge(delta);
    const scopes=new Set();
    for(const row of inv.items){
      const time=WBCore.stamp(row.modified);
      if(!query||!time||time<since)continue;
      // An edit can share a timestamp with an item fetched after the
      // previous scan started. Recheck the entire overlap on the next pass.
      row.recheck=true;
      const path=sources.get(String(row.id));
      if(!row.title&&path!==root&&path?.includes('/public/')&&!this.reusable(row,old[row.id]))scopes.add(path);
    }
    let valid=!delta||delta.complete;
    await this.parallel([...scopes],async path=>{
      const result=await changes(path);
      if(!result.complete)valid=false;
      merge(result);
    });
    inv.started=started;inv.sources=sources;
    if(earlyBulk&&inv.path===root)inv.earlyBulk=earlyBulk;
    inv.recursive=recursive;inv.walkFolders=useFolders||primary.status===403;
    inv.emptyFolders=[...empty].filter(id=>known.has(id));
    inv.cursor=inv.complete&&valid?started:saved?.cursor;
    return inv;
  }
  sameRevision(raw,revision){
    const next=WBCore.revision(raw);
    return !!next&&next.every((field,i)=>field===revision?.[i]);
  }
  preview(cid,iid,nodes){
    if(!this.previews||!this.pendingCourses.has(cid)||this.cancelled||this.job.auth_required)return;
    let course=this.previews.get(cid);
    if(!course){course=new Map();this.previews.set(cid,course);}
    course.set(iid,nodes);this.contentChanged(cid);
    this.job.revision++;
    if(nodes.some(n=>n.kind==='file'&&n.url))this.markTime('first_file');
    if(this.focus.cid===cid&&this.focus.iid===iid&&this.focus.assignment&&
       nodes.some(n=>n.description_html||n.attachments?.length))this.wakeDashboard();
  }
  previewRows(course,rows){
    // An early view is disposable. Keep the last verified snapshot for
    // notification comparisons, cancellation and failed attachment lookups.
    for(const item of rows){
      if(!item?.title)continue;
      const cid=course.id,iid=String(item.id),record=this.model.cache[cid]?.records?.[iid];
      if(this.reusable(item,record))continue;
      const parent=WBCore.node(item,cid,this.origin);
      this.prepared?.set(item,parent);
      // A selected assignment may already have its full instructions. An
      // inventory placeholder must not turn the open page back into a spinner.
      if(parent.kind==='assignment'&&!parent.description_html&&!parent.attachments.length&&
         this.previews?.get(cid)?.get(iid)?.some(n=>n.description_html||n.attachments?.length))continue;
      const nodes=this.linkNodes(parent,[]);
      if(parent.kind==='file'&&nodes[0]===parent)nodes.shift();
      if(nodes.length)this.preview(cid,iid,nodes);
    }
  }
  visibleModel(){
    if(this.job.auth_required||!this.previews?.size&&!this.readyCourses?.size)return this.model;
    const nodes=this.model.nodes.filter(n=>!this.readyCourses?.has(n.course_id)&&!this.previews?.get(n.course_id)?.has(n.source_id));
    for(const course of this.previews?.values()||[])for(const group of course.values())nodes.push(...group);
    const cache={...this.model.cache};
    for(const [cid,course] of this.readyCourses||[]){
      cache[cid]=course;
      for(const record of Object.values(course.records))nodes.push(...record.nodes);
    }
    return {...this.model,nodes,cache};
  }
  reusable(raw,previous,checkResources=true){
    const folder=raw.hasChildren||/folder|lesson/.test(WBCore.handler(raw))||previous?.nodes?.[0]?.kind==='folder';
    return !!(!raw.recheck&&!previous?.boundaryEdit&&previous?.verified&&(!checkResources||previous.resource_version===1)&&previous.description_version===(folder?2:1)&&
      this.sameRevision(raw,previous.revision));
  }
  linkNodes(parent,attachments){
    const nodes=[parent],cid=parent.course_id,iid=parent.source_id;
    if(parent.kind==='folder'){
      for(const link of parent.attachments){
        const suffix=/\.([a-z0-9]{1,8})$/i;
        const extension=(link.name.match(suffix)||new URL(link.url).pathname.match(suffix))?.[1]?.toLowerCase()||'';
        nodes.push({id:parent.id+':link:'+link.url,course_id:cid,source_id:iid,parent_id:parent.id,folder_link:true,
          name:link.name,url:link.url,kind:'file',extension,size:null,date_ts:parent.date_ts});
      }
      return nodes;
    }
    for(const attachment of attachments){
      const node=WBCore.attachment(attachment,parent,this.origin);
      if(node){
        nodes.push(node);
        if(parent.kind==='assignment'&&!parent.attachments.some(a=>a.url===node.url))parent.attachments.push({name:node.name,url:node.url});
      }
    }
    for(const [index,link] of (parent.attachments||[]).entries()){
      if(nodes.some(n=>n!==parent&&n.url===link.url))continue;
      const work=WBCore.isWork(link.url),suffix=/\.([a-z0-9]{1,8})$/i;
      const extension=(new URL(link.url).pathname.match(suffix)||link.name.match(suffix))?.[1]?.toLowerCase()||'';
      nodes.push({id:parent.id+':embedded:'+index,course_id:cid,source_id:iid,parent_id:parent.parent_id,name:link.name,url:link.url,
        kind:work?'assignment':extension||/\/bbcswebdav\/|\/attachments\//.test(link.url)?'file':'link',extension,size:null,date_ts:parent.date_ts});
    }
    if(parent.kind==='file'&&nodes.some(n=>n.id.startsWith(parent.id+':attachment:')))nodes.shift();
    return nodes;
  }
  canReadText(node){
    return node.kind==='file'&&/^(txt|md|markdown|csv|tsv|json|log|py|js|java|cpp|c|h|css|xml)$/i.test(node.extension)&&
      !(node.size>65536)&&!!node.url&&new URL(node.url).origin===this.origin;
  }
  async captureTextFiles(nodes){
    const files=[];
    for(const node of nodes){
      if(!this.canReadText(node))continue;
      this.check();
      try{
        const text=await this.request(node.url,{json:false,cache:false,textFile:true,headers:{Range:'bytes=0-65536'}});
        if(typeof text==='string')files.push({key:WBCore.fileKey(node),name:node.name,text});
      }catch(error){if(error.auth||this.cancelled)throw error;}
    }
    return files;
  }
  folderReads(cid,rows,records,full){
    const groups=new Map(),reads=new Map();
    for(const raw of rows){
      if(!raw.parentId||!/^resource\/x-bb-(assignment|document)$/.test(WBCore.handler(raw)))continue;
      const prior=records[raw.id];
      // Keep the same type of direct URL for an existing attachment. Otherwise
      // changing from an API download to a native link would look like an edit.
      if(prior&&!prior.nativeAttachments&&prior.nodes?.some(n=>n.id.includes(':attachment:')))continue;
      if(!groups.has(raw.parentId))groups.set(raw.parentId,[]);
      groups.get(raw.parentId).push(raw);
    }
    for(const [parent,items] of groups){
      const previouslyNative=items.some(raw=>records[raw.id]?.nativeAttachments);
      if(!previouslyNative&&(items.length<3||full))continue;
      const path='/webapps/blackboard/content/listContent.jsp?'+new URLSearchParams({
        course_id:cid,content_id:parent,includeInActivityTracking:'false'
      });
      const request=this.request(path,{kind:'folder_links',json:false,cache:false}).then(row=>
        row.status===200?WBCore.folderAttachments(row.text,items,this.origin):new Map()
      ).catch(error=>{
        if(error.auth)this.expire();
        return new Map();
      });
      for(const item of items)reads.set(item,request);
    }
    return reads;
  }
  canHaveAttachments(parent,previous){
    // Learn's public attachment API supports files, documents and Classic
    // assignments. Continue probing unfamiliar handlers and known attachments.
    return parent.kind==='file'||!/^resource\//i.test(parent.handler)||
      /^resource\/x-bb-(document|assignment)$/i.test(parent.handler)||
      previous?.nodes?.some(n=>n.id.includes(':attachment:'));
  }
  bulkCandidate(row,full){
    return !WBCore.handler(row)||!full&&
      (row.contentHandler?.file?.fileName||!row.title||row.body==null&&row.description==null);
  }
  nativeListing(path){
    const url=new URL(path.replace('/api/public/v1/','/api/v1/'),this.origin);
    url.searchParams.set('includeInActivityTracking','false');
    return this.listing(url.pathname+url.search,null,'bulk');
  }
  async singleFile(cid,raw){
    // For one file a native detail can verify the description and the
    // download ID in one read. On any mismatch use the public endpoints.
    const path='/learn/api/v1/courses/'+encodeURIComponent(cid)+'/contents/'+encodeURIComponent(raw.id);
    const result=new Map();
    try{
      const row=await this.request(path+'?includeInActivityTracking=false',{kind:'bulk',cache:false});
      const item=row.status===200&&WBCore.bulkItem(raw,row.data,cid);
      if(item?.bodyChecked&&item.bulkAttachment)result.set(raw,item);
    }catch(error){if(error.auth||this.cancelled)throw error;}
    return result;
  }
  bulkDetails(course,changed,inv,full){
    const groups=new Map(),reads=new Map();
    if(!inv.sources)return reads;
    for(const row of changed){
      const path=inv.sources.get(String(row.id));
      if(!path?.startsWith('/learn/api/public/v1/')||!this.bulkCandidate(row,full))continue;
      if(!groups.has(path))groups.set(path,[]);
      groups.get(path).push(row);
    }
    for(const [path,items] of groups){
      const early=path===inv.path&&inv.earlyBulk;
      if(!early&&items.length===1){
        const row=items[0];
        if(!full&&WBCore.handler(row)==='resource/x-bb-file'&&row.title&&row.contentHandler.file?.fileName&&
            row.body==null&&row.description==null){
          reads.set(row,this.singleFile(course.id,row));
          continue;
        }
        if(WBCore.handler(row)||!(row.hasGradebookColumns||
          this.model.cache[course.id]?.records?.[row.id]?.nodes?.[0]?.kind==='assignment'))continue;
      }
      const read=(early||this.nativeListing(path)).then(result=>{
        const data=new Map(result.items.map(item=>[String(item.id),item]));
        const matched=new Map();
        for(const raw of items){
          const item=WBCore.bulkItem(raw,data.get(String(raw.id)),course.id);
          if(item)matched.set(raw,item);
        }
        return matched;
      });
      for(const row of items)reads.set(row,read);
    }
    return reads;
  }
  async course(course,full,retry){
    const cid=course.id,id=encodeURIComponent(cid),base=`/learn/api/public/v1/courses/${id}/contents`,old=this.model.cache[cid]||{records:{}};
    const inv=this.inventories?.get(cid)||await this.inventory(course,{full});
    const records={...old.records},seen=new Set(),pathItems=[...inv.items],texts=[];
    const failures=[...(inv.failures||(inv.complete?[]:[{item_id:'',scope:'course',reason:inv.reason}]))];let complete=inv.complete;
    const needText=record=>{
      if(record.nodes.some(n=>this.canReadText(n)))texts.push(record);
      else record.textFiles=[];
    };
    // Start all changed records but let the shared queue bound actual fetches.
    // A selected assignment can therefore jump ahead even in a very large course.
    const changed=[];
    for(const raw of inv.items){
      const iid=String(raw.id),previous=records[iid];seen.add(iid);
      if(!full&&this.reusable(raw,previous)){
        records[iid]={...previous,missing:0};
        if(!previous.textFiles)needText(records[iid]);
        this.model.stats.reused++;
      }else changed.push(raw);
    }
    const bulk=this.bulkDetails(course,changed,inv,full);
    const folderReads=this.folderReads(cid,changed,records,full);
    const attachmentReads=new Map(),attachmentsFor=raw=>this.listing(base+'/'+encodeURIComponent(raw.id)+'/attachments');
    for(const raw of changed){
      // Document and assignment attachments are independent of the body.
      // A grouped folder read or a cache upgrade may already cover them.
      if(raw.hasChildren||folderReads.has(raw)||!/^resource\/x-bb-(assignment|document)$/.test(WBCore.handler(raw)))continue;
      if(!bulk.has(raw)&&raw.title&&(raw.body!=null||raw.description!=null))continue;
      const prior=records[raw.id];
      if(!full&&!prior?.resource_version&&this.reusable(raw,prior,false)&&prior.nodes.some(n=>n.id.includes(':attachment:')))continue;
      attachmentReads.set(raw,attachmentsFor(raw));
    }
    const progress=this.linkProgress?.remaining.get(cid);
    if(progress)progress.items={done:inv.items.length-changed.length,total:inv.items.length};
    const resolveItem=async raw=>{
      this.check();
      const iid=String(raw.id),previous=records[iid],rev=WBCore.revision(raw);
      const folder=raw.hasChildren||/folder|lesson/.test(WBCore.handler(raw))||previous?.nodes?.[0]?.kind==='folder';
      let item=bulk.has(raw)?(await bulk.get(raw)).get(raw)||raw:raw;
      const file=/x-bb-file/.test(WBCore.handler(item))||item.fileName;
      const work=WBCore.isWork(item.url,WBCore.handler(item));
      let verified=true;
      const needsDetail=!item.title||((folder||work||file||/x-bb-document/.test(WBCore.handler(item)))&&
        !item.bodyChecked&&item.body==null&&item.description==null);
      if(needsDetail){
        let detail,reason='Item details could not be read.';
        try{detail=await this.itemDetail(cid,iid);}
        catch(error){if(error.auth||this.cancelled)throw error;reason='The connection failed or timed out while reading item details.';}
        if(detail?.status===200&&String(detail.data?.id)===iid&&(!detail.data.courseId||detail.data.courseId===cid)){
          // A click may have prefetched the item before this inventory. Do not
          // label that body as the new revision if another edit intervened.
          if(rev&&WBCore.revision(detail.data)&&!this.sameRevision(detail.data,rev)){
            verified=false;reason='This item changed while Blackboard was loading it.';
          }else item={...item,...detail.data};
        }else if(!item.title||detail?.status!==404||previous?.fileDescription?.description_html||
          previous?.nodes?.some(n=>n.folder_link||n.description_html))verified=false;
        if(!verified){
          complete=false;
          failures.push({item_id:iid,scope:'details',reason,status:detail?.status});
          if(previous){records[iid]={...previous,verified:false,missing:0};return;}
          if(!item.title)return;
        }
      }
      pathItems.push(item);
      let parent=this.prepared?.get(item)||WBCore.node(item,cid,this.origin);
      const embeddedFile=item.bulkAttachment&&parent.kind==='file'&&
        !(previous?.nodes?.filter(n=>n.id.includes(':attachment:')).length>1);
      if(parent.kind==='assignment'&&item!==raw&&(parent.description_html||!this.previews?.get(cid)?.get(iid)?.some(n=>n.description_html)))
        this.preview(cid,iid,this.linkNodes(parent,[]));
      let attachments=[],nativeAttachments=false;
      const listed=folderReads.has(raw)?(await folderReads.get(raw)).get(raw):null;
      const upgrade=!full&&!previous?.resource_version&&this.reusable(raw,previous,false);
      const retained=upgrade?previous.nodes.filter(n=>n.id.includes(':attachment:')):[];
      this.check();
      if(embeddedFile){
        attachments=[item.bulkAttachment];
        this.queue.metrics.bulk_files=(this.queue.metrics.bulk_files||0)+1;
      }else if(retained.length){
        attachments=retained.map(n=>({id:WBCore.fileKey(n).slice('attachment:'.length),fileName:n.name,url:n.url,size:n.size}));
      }else if(parent.kind!=='folder'&&this.canHaveAttachments(parent,previous)){
        const suspectEmpty=!listed?.length&&previous?.nodes?.some(n=>n.id.includes(':attachment:'));
        if(listed&&!suspectEmpty&&!full){
          attachments=listed;nativeAttachments=true;
          this.queue.metrics.folder_items=(this.queue.metrics.folder_items||0)+1;
        }else{
          const result=await (attachmentReads.get(raw)||attachmentsFor(raw));
          if(result.complete){
            attachments=result.items;
            if(listed&&listed.length===attachments.length&&listed.every((a,i)=>a.fileName===attachments[i].fileName)){
              attachments=listed;nativeAttachments=true;
            }
          }else if(parent.kind==='file'||previous?.nodes?.some(n=>n.id.includes(':attachment:'))||
              ![400,404].includes(result.status)){
            verified=false;complete=false;failures.push({item_id:iid,scope:'attachments',reason:result.reason,status:result.status});
          }
        }
      }
      if(!verified&&previous){records[iid]={...previous,verified:false,missing:0};return;}
      if(parent.kind==='assignment'&&!needsDetail&&this.detailRequests?.has(cid+':'+iid)){
        // A public detail and a bulk listing can carry different links for
        // the same assignment. Merge them after the last attachment wait.
        const selected=await this.selectedDetail(cid,iid,rev);
        if(selected)parent=WBCore.node(WBCore.withDescriptions(item,selected),cid,this.origin);
      }
      // Even an empty set of instructions can be final while other items
      // in the course are pending. Do not start an untracked late lookup.
      if(parent.kind==='assignment'&&verified)parent.details_available=true;
      const nodes=this.linkNodes(parent,attachments);
      const oldNodes=new Map((previous?.nodes||[]).map(n=>[n.url,n]));
      for(const n of nodes){
        const prior=oldNodes.get(n.url);
        if(!full&&prior&&this.sameRevision(raw,previous.revision)){n.size=prior.size;n.size_checked=prior.size_checked;}
      }
      const fileDescription=nodes[0]!==parent?{description:parent.description,description_html:parent.description_html}:null;
      const record={revision:rev,verified,nodes,nativeAttachments,resource_version:1,missing:0,description_version:parent.kind==='folder'?2:1,fileDescription};
      // A partially accessible course may not have a successful cursor yet.
      // Re-read records edited during this scan on their next observation.
      if(inv.started&&WBCore.stamp(raw.modified)>=inv.started-1)record.boundaryEdit=true;
      records[iid]=record;
      needText(record);
      this.model.stats[previous?'changed':'added']++;
      this.preview(cid,iid,nodes);
    };
    const resolveItems=this.parallel(changed,async raw=>{
      await resolveItem(raw);
      if(progress)progress.items.done++;
    },changed.length);
    // Wait for overlapping reads even when an earlier detail check failed.
    await this.join([resolveItems,...new Set(bulk.values()),...new Set(folderReads.values()),...attachmentReads.values()]);
    if(complete){
      for(const iid of Object.keys(records)){
        if(seen.has(iid))continue;
        const missing=(records[iid].missing||0)+1;
        if(missing>=2){delete records[iid];this.model.stats.removed++;}
        else{records[iid]={...records[iid],missing};this.model.stats.pending_removal++;}
      }
    }else for(const [iid,prior] of Object.entries(old.records||{}))if(records[iid])records[iid].missing=prior.missing||0;
    const result={records,complete,inventory_complete:inv.complete,latest:inv.latest,
      recursive:inv.recursive,walkFolders:inv.walkFolders,emptyFolders:inv.emptyFolders,cursor:complete?inv.cursor:old.cursor,
      reasons:[...new Set(failures.map(f=>f.reason))],failures:WBCore.contentFailures(cid,pathItems,old.records,failures),checked:Date.now()};
    const commit=()=>{
      this.check();
      this.readyCourses?.delete(cid);
      this.model.cache[cid]=result;
      this.model.nodes=this.model.nodes.filter(n=>n.course_id!==cid).concat(Object.values(records).flatMap(r=>r.nodes));
      if(changed.length||this.previews?.has(cid)||Object.keys(old.records).length!==Object.keys(records).length)this.contentChanged(cid);
      this.previews?.delete(cid);
      this.pendingCourses?.delete(cid);
      this.dirtyCourses?.add(cid);
      this.commits=(this.commits||0)+1;
      this.job.revision++;
      this.scheduleCheckpoint();
    };
    // Publish direct links first. Only the verified cache participates in
    // notifications, so delayed text cannot turn one edit into two changes.
    if(!texts.length){commit();return;}
    // On a first index there is no comparison to preserve. A denied
    // folder does not invalidate links verified elsewhere in the course.
    // Keep its warning and retry it, along with any missing textFiles.
    const linksVerified=complete||failures.length>0&&failures.every(f=>f.scope==='folder'&&f.status===403);
    const initial=this.readyCourses&&linksVerified&&!retry&&!this.model.cache[cid]&&
      !this.notificationBaseline&&this.model.baseline_ready===false;
    if(initial)commit();
    // On subsequent visits leave the saved comparison untouched until
    // all text is ready, or discard this view if the user cancels.
    else if(this.readyCourses){
      this.readyCourses.set(cid,result);
      this.previews.delete(cid);
      this.pendingCourses.delete(cid);
      this.contentChanged(cid);
      this.job.revision++;
    }
    let remaining=texts.length;
    const tasks=texts.map(record=>async()=>{
      record.textFiles=await this.captureTextFiles(record.nodes);
      if(--remaining===0){
        if(!initial)commit();
        else{
          // Count the completed text so an in-flight link save cannot
          // suppress the checkpoint for the notification baseline.
          this.check();
          this.commits++;
          this.job.revision++;
        }
      }
    });
    if(this.textTasks)this.textTasks.push(...tasks);
    else await this.parallel(tasks,task=>task());
  }
  collectNotifications(){
    WBCore.pruneNotifications(this);
    const feed=this.model.content_notifications||=[];
    if(!this.notificationBaseline)return feed;
    // An in-flight preview does not change the comparison baseline. Only
    // inspect courses that committed since the previous dashboard poll.
    const model=this.running&&this.dirtyCourses?
      {...this.model,courses:this.model.courses.filter(c=>this.dirtyCourses.has(c.id))}:this.model;
    if(!model.courses.length)return feed;
    this.dirtyCourses?.clear();
    const current=WBCore.contentSnapshot(model,this.origin);
    for(const change of WBCore.contentChanges(this.notificationBaseline,model,this.origin,current)){
      feed.unshift({...change,item_id:change.id,id:crypto.randomUUID(),detected:Date.now()});
    }
    // Compare each subsequent edit with the last observed version, including
    // reversions. Keep the previous evidence for inaccessible records.
    for(const [id,course] of Object.entries(current)){
      if(!this.model.cache[id])continue;
      const prior=this.notificationBaseline[id];
      if(prior&&!course.complete){
        Object.assign(prior.records,course.records);
        prior.known=[...new Set([...prior.known,...course.known])];
      }else this.notificationBaseline[id]=course;
    }
    return feed;
  }
  state(token){
    // A token belongs to one in-memory, authenticated snapshot. Pollers get
    // whole replacement courses so removals and moves need no special rules.
    const incremental=token?.key===this.contentKey&&Number.isInteger(token.revision)&&token.revision>=0&&token.revision<=this.contentRevision;
    const changed=incremental?new Set([...this.contentUpdates].filter(([,v])=>v>token.revision).map(([id])=>id)):null;
    const result=WBCore.presentation(this.visibleModel(),this.settings,this.job,this.origin,changed),read=new Set(this.settings.acknowledged_notifications||[]);
    if(this.calendarSource!==this.model.deadlines){
      this.calendarSource=this.model.deadlines;
      this.calendarRevision++;
    }
    result.content_token={key:this.contentKey,revision:this.contentRevision,calendar:this.calendarRevision};
    if(changed)result.content_courses=[...changed];
    result.auth_required=!!this.job.auth_required;
    result.content_notifications=this.collectNotifications().map(({revision_key,details,...notice})=>{
      const version=details?.after||details?.before||(revision_key&&WBCore.legacyNoticeDetails({...notice,revision_key}));
      // Older comparisons saved directory names only. Keep the actual diff out of the dashboard.
      const location=version?.folder_ids?{folder_ids:version.folder_ids}:{folder_names:version?.path?.slice(1,-1)};
      return {...notice,...location,acknowledged:read.has(notice.id)};
    });
    return result;
  }
  dashboard(token){
    const result=this.state(token);
    // Chrome serializes references as duplicate JSON at both message hops,
    // including on the first visit when there is no incremental token.
    // Reuse each date once across Home, Assignments and the course pages.
    const indexes=new Map(result.calendar.map((day,i)=>[day,i]));
    result.home_due=result.home_due.map(day=>indexes.get(day));
    for(const page of Object.values(result.course_pages))page.upcoming=page.upcoming.map(day=>indexes.get(day));
    delete result.assignments;
    result.calendar_references=true;
    if(result.content_courses&&result.content_token.calendar===token?.calendar){
      // The deadline array is replaced when the calendar changes. While it
      // stays the same, only a course update can change embedded instructions.
      const changed=new Set(result.content_courses);
      for(const day of result.calendar){
        if(changed.has(day.course_id))continue;
        delete day.description;delete day.description_html;delete day.attachments;
        day.cached_details=true;
      }
    }
    return result;
  }
  async action(path,body){
    if(path==='/api/links-displayed'){
      if(body.id===this.job.id&&this.job.links_checked&&!this.cancelled&&!this.job.auth_required){
        this.markTime('links_displayed');
        this.resumeSizes?.();
      }
      return {ok:true};
    }
    if(path==='/api/priority'){
      this.setFocus(body);
      if(this.external)await this.remote({type:'peer-priority',user:this.user,focus:this.focus});
      return {ok:true};
    }
    if(path==='/api/content/search-text'){
      // Only transfer cached text when Contents is searched. The query stays in the UI.
      if(this.job.auth_required)throw Error('Sign in to search saved content.');
      const entries=[];
      for(const course of this.model.courses){
        for(const record of Object.values(this.model.cache[course.id]?.records||{})){
          const files=new Map((record.textFiles||[]).map(f=>[f.key,f.text]));
          for(const node of record.nodes||[]){
            const text=files.get(WBCore.fileKey(node));
            const description=record.fileDescription?.description;
            if(text||description)entries.push([node.id,{text,description}]);
          }
        }
      }
      return entries;
    }
    if(path==='/api/state'||path==='/api/notification'||path==='/api/session'){
      if(WBCore.pruneNotifications(this))await this.remote({type:'prune',user:this.user});
    }
    if(path==='/api/notification'){
      const notice=this.model.content_notifications?.find(n=>n.id===body.id);
      if(!notice||this.job.auth_required)throw Error('This notification is no longer available.');
      return notice.details||WBCore.legacyNoticeDetails(notice);
    }
    if(path==='/api/state'){
      await this.progress();
      return body?.calendar_references?this.dashboard(body.content_token):this.state(body?.content_token);
    }
    if(path==='/api/progress')return this.progress(body?.wait);
    if(path==='/api/session'){
      await this.verify();
      return {auth_required:!!this.job.auth_required,notification_cutoff:Date.now()-WBCore.notificationLifetime};
    }
    if(path==='/api/refresh')return this.refresh({full:body.full===true,retry_failed:body.retry_failed===true});
    if(path==='/api/cancel'){this.flushOnCancel=true;this.cancel();return this.job;}
    if(path==='/api/content'){const s=this.state();return {content_nodes:s.content_nodes,content_loaded:true,content_notice:s.content_notice,content_health:s.content_health,files_indexed:s.files_indexed,revision:s.revision};}
    if(path==='/api/course')return {course_pages:this.state().course_pages};
    if(path==='/api/open'){await this.verify();return this.remote({type:'open',url:WBCore.safeURL(body.url,this.origin)});}
    if(path==='/api/settings'){
      if(Object.hasOwn(body,'delete_notification')){
        const id=body.delete_notification;
        if(typeof id!=='string'||!id||!this.collectNotifications().some(n=>n.id===id))throw Error('Unknown notification.');
        await this.save(true,id);
        return this.state();
      }
      if(Object.hasOwn(body,'acknowledge_notifications')){
        if(!Array.isArray(body.acknowledge_notifications)||body.acknowledge_notifications.some(id=>typeof id!=='string'))throw Error('Invalid notification selection.');
        const known=new Set(this.collectNotifications().map(n=>n.id)),read=new Set(this.settings.acknowledged_notifications||[]);
        for(const id of body.acknowledge_notifications)if(known.has(id))read.add(id);
        this.settings.acknowledged_notifications=[...read];
      }
      const allowed=['sidebar_collapsed','motion_effects','favorite_courses','list_page_size','hide_calendar_events','contents_view_mode','ui_font','inactivity','custom_filters','active_custom_filter','hide_filtered_assignments','assignment_history','assignment_history_date'];
      for(const key of allowed)if(Object.hasOwn(body,key))this.settings[key]=body[key];
      for(const [field,key] of [['course_color','course_colors'],['deadline_color','deadline_colors']]){
        const value=body[field],id=value?.id||value?.key;if(typeof id==='string'&&/^#[0-9a-f]{6}$/i.test(value?.color||''))this.settings[key]={...this.settings[key],[id]:value.color};
      }
      if(body.reset_course_colors)this.settings.course_colors={};if(body.reset_deadline_colors)this.settings.deadline_colors={};
      if(body.reset_course_color)delete this.settings.course_colors?.[body.reset_course_color];
      if(body.delete_custom_filter){
        this.settings.custom_filters=(this.settings.custom_filters||[]).filter(f=>f.id!==body.delete_custom_filter);
        if(this.settings.active_custom_filter===body.delete_custom_filter)this.settings.active_custom_filter='';
      }
      if(body.add_custom_filter){
        const raw=body.add_custom_filter,ids=new Set(this.model.courses.map(c=>c.id));
        const course_ids=Array.isArray(raw.course_ids)?raw.course_ids.filter(id=>ids.has(id)):[];
        if(typeof raw.name!=='string'||!raw.name.trim()||!course_ids.length)throw Error('Choose a filter name and at least one course.');
        const filter={id:crypto.randomUUID(),name:raw.name.trim().slice(0,120),course_ids};
        this.settings.custom_filters=[...(this.settings.custom_filters||[]),filter];this.settings.active_custom_filter=filter.id;
      }
      this.updateRanks();this.settingsUpdated=Date.now();
      // An owner can publish a new notice between checkpoints. Save its
      // evidence with the acknowledgment or pruning would discard the read ID.
      const includeFeed=this.running&&Object.hasOwn(body,'acknowledge_notifications');
      await this.save(!includeFeed);return this.state();
    }
    if(path==='/api/assignments'){
      if(!Array.isArray(body.ids)||body.ids.length>10000)throw Error('Invalid assignment selection.');
      const key=['ignore','restore'].includes(body.action)?'ignored':'marked',set=new Set(this.settings[key]||[]);
      if(!['ignore','restore','unsubmit','undo_not_due','submitted'].includes(body.action))throw Error('Invalid assignment action.');
      if(body.action==='undo_not_due')for(const row of this.model.deadlines||[])if(row.ts>Date.now()/1000)set.delete(row.id);
      for(const id of body.ids){if(['restore','unsubmit'].includes(body.action))set.delete(id);else if(['ignore','submitted'].includes(body.action))set.add(id);}
      this.settings[key]=[...set];this.settingsUpdated=Date.now();await this.save(true);return {updates:this.state().assignments};
    }
    if(path==='/api/storage/clear'){
      if(this.running||this.external)throw Error('Cancel refresh before clearing cached data.');
      await this.remote({type:'clear',user:this.user});this.model={user:this.user,courses:[],nodes:[],deadlines:[],grades:[],cache:{}};this.notificationBaseline=null;this.resetContentVersion();await this.save();return {ok:true};
    }
    if(path==='/api/download'){
      if(body.folders?.length||body.ids?.length!==1)throw Error('This preview opens one selected file in Blackboard. Folder ZIP downloads are available in the desktop app.');
      const node=this.visibleModel().nodes.find(n=>n.id===body.ids[0]);if(!node||node.kind!=='file')throw Error('Select one file.');await this.verify();await this.remote({type:'open',url:node.url});return {ok:true,message:'Opened the file in Blackboard; use your browser to save it.'};
    }
    if(path==='/api/download/cancel')return {ok:true};
    throw Error('This action is not available in the extension preview.');
  }
};
