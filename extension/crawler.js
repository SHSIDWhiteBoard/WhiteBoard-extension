/* Account-bound, read-only crawler in the school's isolated content-script world.
   Jobs survive navigation through per-course checkpoints, not persistent threads. */
globalThis.WBCrawler = class {
  constructor(origin,remote){
    this.origin=origin;this.remote=remote;this.model={courses:[],deadlines:[],grades:[],nodes:[],cache:{}};this.settings={};
    this.user='';this.controllers=new Set();this.cancelled=false;this.running=null;this.external=false;this.cache=new Map();
    this.queue=new WBRequestQueue(info=>this.requestPriority(info));
    this.courseRanks=new Map();
    this.focus={};
    this.notificationBaseline=null;
    this.job={id:'',busy:false,revision:0,stage:'authentication',message:'Checking Blackboard session…',percent:0,error:'',timings:{}};
  }
  check(){if(this.cancelled)throw Error('Refresh cancelled. Saved course links are kept.');}
  async sleep(ms){const end=Date.now()+ms;while(Date.now()<end){this.check();await new Promise(r=>setTimeout(r,Math.min(100,end-Date.now())));}}
  cancel(){
    if(this.running||this.starting)this.cancelled=true;
    this.queue.cancel();
    for(const controller of this.controllers)controller.abort();
  }
  updateRanks(courses=this.model.courses){
    const settings=this.settings,now=Date.now()/1000;
    const filter=settings.custom_filters?.find(f=>f.id===settings.active_custom_filter);
    const active=new Set(filter?.course_ids||[]),favorites=new Set(settings.favorite_courses||[]);
    const days={'1w':7,'1m':30,'3m':90,'6m':180,'1y':365}[settings.inactivity];
    const upcoming=new Set(this.model.deadlines.filter(d=>d.kind==='assignment'&&d.ts>=now&&d.ts<now+30*86400).map(d=>d.course_id));
    this.courseRanks=new Map(courses.map(c=>{
      const seen=this.model.cache[c.id]?.latest||c.activity;
      const preferred=(filter||days)&&(!filter||active.has(c.id))&&(!days||!seen||seen>=now-days*86400);
      const rank=preferred?1:favorites.has(c.id)?2:upcoming.has(c.id)||seen>now-30*86400?3:seen&&seen<WBCore.yearAgo()?5:4;
      return [c.id,rank];
    }));
  }
  requestPriority({kind,cid,iid}){
    if(kind==='identity'||kind==='courses')return -50;
    if(kind==='calendar')return -40;
    if(kind==='sizes'||kind==='text')return 90;
    const viewing=cid&&cid===this.focus.cid;
    if(viewing&&iid&&iid===this.focus.iid)return -30;
    const rank=viewing?0:(this.courseRanks.get(cid)??4);
    return rank*10+(kind==='changes'?0:kind==='inventory'?2:kind==='grades'?8:1);
  }
  setFocus({cid,iid,assignment}={}){
    if(assignment){
      const item=this.model.deadlines.find(d=>d.id===assignment);
      if(item){cid=item.course_id;iid=item.content_id;}
    }
    this.focus={cid:typeof cid==='string'?cid:'',iid:typeof iid==='string'?iid:'',assignment};
  }
  expire(){
    this.job.auth_required=true;this.cancel();
    this.model={user:this.user,courses:[],nodes:[],deadlines:[],grades:[],cache:{}};
    this.settings={};this.cache.clear();this.notificationBaseline=null;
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
        const res=await fetch(url,{method,headers:h,credentials:'same-origin',mode:'same-origin',signal:controller.signal});
        status=res.status;
        if(new URL(res.url||url).origin!==this.origin||/\/webapps\/login|\/auth-provider/.test(new URL(res.url||url).pathname)){
          await res.body?.cancel();const error=Error('Your Blackboard session expired. Sign in on Original Blackboard.');error.auth=true;throw error;
        }
        if([429,503].includes(res.status)){
          const raw=res.headers.get('retry-after');const parsed=raw!=null&&raw.trim()!==''&&Number.isFinite(Number(raw))?Math.max(0,Number(raw)):Math.max(0,(Date.parse(raw)-Date.now())/1000);
          this.job.message='Blackboard requested a pause; you can keep browsing or cancel.';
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
    const saved=await this.remote({type:'load',user:this.user});
    if(this.validSaved(saved)){WBCore.pruneNotifications(saved);this.model=saved.model;this.settings=saved.settings||{};this.settingsUpdated=saved.settingsUpdated||0;}
    this.notificationBaseline=this.validSaved(saved)&&(this.model.files_indexed||Object.keys(this.model.cache).length)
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
  async save(settingsOnly=false,deleteNotification){
    this.check();await this.verify();this.check();
    if(!settingsOnly)this.collectNotifications();
    const result=await this.remote({type:'save',user:this.user,settingsOnly,deleteNotification,value:{schema:1,origin:this.origin,user:this.user,model:this.model,settings:this.settings,settingsUpdated:this.settingsUpdated||0,updated:Date.now()}});
    if(result?.settings){this.settings=result.settings;this.settingsUpdated=result.settingsUpdated;}
  }
  async listing(path){
    const items=[],seen=new Set(),ids=new Set();let next=path;
    for(let page=0;next&&page<30;page++){
      this.check();if(seen.has(next))return {items,complete:false,reason:'Blackboard repeated a listing page.'};seen.add(next);
      let row;
      try{row=await this.request(next);}catch(error){if(error.auth||this.cancelled)throw error;return {items,complete:false,reason:'The connection failed or timed out while reading this section.'};}
      const list=WBCore.rows(row.data);
      if(row.status!==200||list===null)return {items,complete:false,status:row.status,reason:row.status===403?'Blackboard denied access to this section.':row.status===200?'Blackboard returned an unsupported listing response.':`Could not verify this section (HTTP ${row.status}).`};
      for(const item of list){const id=String(item.id||item.columnId||item.item?.id||item.column?.id||item.courseId||item.course?.id||'');if(!id||ids.has(id))return {items,complete:false,reason:'The listing changed during refresh or contains unsupported items.'};ids.add(id);items.push(item);if(items.length>5000)return {items:items.slice(0,5000),complete:false,reason:'Course exceeds the 5,000-item limit.'};}
      next=row.data?.paging?.nextPage||row.data?.paging?.next||'';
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
      this.job.error=error.message;this.job.auth_required=!!error.auth;throw error;
    }).finally(()=>{if(!this.running){this.cancelled=false;this.job.busy=false;this.job.revision++;}this.starting=null;});
    return this.starting;
  }
  async startRefresh(options){
    this.cancelled=false;this.job.busy=true;this.job.error='';await this.verify();
    const lease=await this.remote({type:'lease',user:this.user});
    this.check();
    if(!lease.acquired){this.external=true;return {...this.job,busy:true,message:'Another Blackboard tab is refreshing this account.'};}
    this.external=false;this.cache.clear();this.started=performance.now();
    this.queue.resetMetrics();this.updateRanks();
    this.job={id:crypto.randomUUID(),busy:true,revision:this.job.revision+1,stage:'courses',kind:'refresh',message:'Loading courses…',percent:.05,error:'',timings:{},metrics:this.queue.metrics};
    this.running=this.run(options).catch(error=>{
      this.job.error=error.message;this.job.auth_required=!!error.auth;
      if(error.auth)this.expire();
    }).finally(async()=>{
      await this.remote({type:'release',user:this.user}).catch(()=>{});this.running=null;this.cancelled=false;
      this.job.busy=false;this.job.revision++;this.job.timings.elapsed=+((performance.now()-this.started)/1000).toFixed(3);
    });
    return this.job;
  }
  async progress(){
    if(this.external){
      const peer=await this.remote({type:'peer-progress',user:this.user});
      await this.verify();
      const saved=await this.remote({type:'load',user:this.user});if(this.validSaved(saved)){
        this.model=saved.model;this.settings=saved.settings||{};this.settingsUpdated=saved.settingsUpdated||0;
        if(this.notificationBaseline)this.notificationBaseline=WBCore.contentSnapshot(this.model,this.origin);
      }
      if(peer?.busy)return {...peer,message:'Another tab: '+peer.message};
      this.external=false;this.job.busy=false;this.job.revision++;
    }return this.job;
  }
  async run({full=false,retry_failed=false}={}){
    this.model.errors={};
    this.inventories=new Map();
    if(!retry_failed){
      const u=encodeURIComponent(this.user),membership=await this.firstList([
        `/learn/api/v1/users/${u}/memberships?expand=course`,`/learn/api/public/v1/users/${u}/courses`, '/learn/api/v1/users/me/memberships?expand=course']);
      if(!membership?.complete)throw Error(membership?.reason||'Could not load courses.');
      const enrolled=WBCore.courseList(membership.items),cutoff=WBCore.yearAgo();
      this.updateRanks(enrolled);
      this.stage('course_activity','Checking courses for material from the past year…',.1);
      const active=await this.parallel(enrolled,async course=>{
        let inv;
        try{inv=await this.inventory(course);}catch(error){if(error.auth||this.cancelled)throw error;return course;}
        this.inventories.set(course.id,inv);
        const dates=inv.items.map(WBCore.modified),latest=inv.items.length?Math.max(...dates):course.activity;
        // Missing dates or transport failures cannot prove inactivity. Explicitly
        // denied folders have no material available to this student. Last access
        // is ignored: opening an old course does not add new material.
        if((inv.activity_complete??inv.complete)&&dates.every(Boolean)&&latest>0&&latest<cutoff)return null;
        return {...course,activity:latest};
      },6);
      this.model.courses=active.filter(Boolean);const ids=new Set(this.model.courses.map(c=>c.id));
      const excluded=new Set(enrolled.filter(c=>!ids.has(c.id)).map(c=>c.id));
      this.model.nodes=(this.model.nodes||[]).filter(n=>ids.has(n.course_id));
      this.model.grades=(this.model.grades||[]).filter(g=>ids.has(g.course_id));
      this.model.cache=Object.fromEntries(Object.entries(this.model.cache||{}).filter(([id])=>ids.has(id)));
      const start=encodeURIComponent(new Date(Date.now()-186*86400000).toISOString()),end=encodeURIComponent(new Date(Date.now()+366*86400000).toISOString());
      const calendars=await this.parallel([
        `/learn/api/v1/calendars/dueDateCalendarItems?startDate=${start}&endDate=${end}`,
        `/learn/api/v1/calendars/calendarItems?startDate=${start}&endDate=${end}`,
        `/learn/api/public/v1/calendars/items?since=${start}&until=${end}`],p=>this.request(p));
      const good=calendars.filter(r=>r.status===200&&WBCore.rows(r.data));
      if(good.length){const all=good.flatMap(r=>WBCore.calendar(r.data,this.model.courses,this.origin));this.model.deadlines=[...new Map(all.map(d=>[d.course_id+':'+d.id,d])).values()];}
      else this.model.errors.calendar='Calendar could not be refreshed; previously saved dates are shown.';
      this.model.deadlines=WBCore.classify((this.model.deadlines||[]).filter(d=>!excluded.has(d.course_id)),this.model.nodes||[],this.model.cache);
      this.stage('deadlines','Deadlines ready. Checking grades and course files…',.2);await this.save();
    }
    const gradeCourses=this.model.courses.filter(c=>!retry_failed||this.model.grade_errors?.[c.id]);
    if(!retry_failed)this.model.grade_errors={};
    await this.parallel(gradeCourses,async course=>{
      const values=await this.courseGrades(course);
      this.model.grades=this.model.grades.filter(g=>g.course_id!==course.id).concat(values);
      this.job.revision++;
    },6);
    if(Object.keys(this.model.grade_errors||{}).length)this.model.errors.grades='Some course grades could not be verified; available and saved grades are shown. Use Retry failed courses to try again.';
    this.stage('dashboard','Dashboard ready. Checking file links…',.3);await this.save();
    this.model.files_indexed=false;this.model.stats={reused:0,added:0,changed:0,removed:0,pending_removal:0};
    const courses=this.model.courses.filter(c=>!retry_failed||this.model.cache?.[c.id]?.complete===false);
    let completed=0;
    // Parallelize courses; each has a bounded sequential pagination chain.
    await this.parallel(courses,async course=>{
      await this.course(course,full,retry_failed);completed++;
      this.stage('file_links',`Checked ${completed} of ${courses.length} courses. File links are available.`,.3+.55*completed/Math.max(1,courses.length));
      // Serialize writes so late writes cannot replace a newer checkpoint.
      this.saving=(this.saving||Promise.resolve()).catch(()=>{}).then(()=>this.save());await this.saving;
    },6);
    this.stage('file_sizes','File links ready. Checking missing sizes…',.87);
    const pending=this.model.nodes.filter(n=>n.kind==='file'&&n.size==null&&new URL(n.url).origin===this.origin&&(!n.size_checked||Date.now()-n.size_checked>86400000));
    await this.parallel(pending,async node=>{
      const api=/\/attachments\/[^/]+\/download/.test(node.url);
      let row;
      try{
        row=await this.request(node.url,{method:api?'GET':'HEAD',headers:api?{Range:'bytes=0-0'}:{},metadata:true,cache:false});
        if(!api&&![200,403,404].includes(row.status))row=await this.request(node.url,{headers:{Range:'bytes=0-0'},metadata:true,cache:false});
      }catch(error){
        if(error.auth||this.cancelled||!node.folder_link)throw error;
        node.size_checked=Date.now();return;
      }
      const h=row.headers||{},range=/^bytes 0-0\/(\d+)$/.exec(h['content-range']),mime=h['content-type'];
      if((!h['content-encoding']||h['content-encoding']==='identity')&&mime&&(!/html|json/i.test(mime)||(api&&row.status===206&&range))){
        if(row.status===206&&range)node.size=Number(range[1]);
        else if(row.status===200&&/^\d+$/.test(h['content-length']))node.size=Number(h['content-length']);
      }node.size_checked=Date.now();
    },8);
    await this.verify();this.model.files_indexed=true;
    if(!retry_failed)this.model.fetched_at=Date.now()/1000;
    this.model.deadlines=WBCore.classify(this.model.deadlines||[],this.model.nodes,this.model.cache);
    await this.save();this.stage('complete',Object.values(this.model.cache).some(c=>!c.complete)||Object.keys(this.model.grade_errors||{}).length?'Refresh finished; some courses need attention.':'Refresh complete.',1);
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
  async inventory(course){
    const id=encodeURIComponent(course.id),base=`/learn/api/public/v1/courses/${id}/contents`;
    let inv=await this.listing(base+'?recursive=true&limit=200');
    if(!inv.complete){
      inv=await this.firstList([base+'?limit=200',`/learn/api/v1/courses/${id}/contents?limit=200`]);
    }
    inv.activity_complete=inv.complete;
    inv.failures=inv.complete?[]:[{item_id:'',scope:'course',reason:inv.reason,status:inv.status}];
    // Some Learn versions accept recursive=true but still return only the root.
    // Always verify folder inventories before treating missing children as removed.
    {
      const queue=inv.items.filter(r=>r.hasChildren||/folder|lesson/.test(WBCore.handler(r))).map(r=>r.id),seen=new Set(),known=new Set(inv.items.map(r=>r.id));
      while(queue.length&&seen.size<500&&inv.items.length<5000){
        const parent=queue.shift();if(seen.has(parent))continue;seen.add(parent);
        const children=await this.firstList([base+'/'+encodeURIComponent(parent)+'/children?limit=200',`/learn/api/v1/courses/${id}/contents/${encodeURIComponent(parent)}/children?limit=200`]);
        if(!children.complete){
          inv.complete=false;inv.reason=children.reason;
          inv.failures.push({item_id:String(parent),scope:'folder',reason:children.reason,status:children.status});
          if(children.items.length||children.reason!=='Blackboard denied access to this section.')inv.activity_complete=false;
        }
        for(const child of children.items){
          if(known.has(child.id)){
            const existing=inv.items.find(r=>r.id===child.id);
            if(existing){existing.parentId||=parent;existing.body??=child.body;existing.description??=child.description;}
            continue;
          }
          known.add(child.id);child.parentId||=parent;inv.items.push(child);if(child.hasChildren||/folder|lesson/.test(WBCore.handler(child)))queue.push(child.id);
        }
      }if(queue.length||inv.items.length>=5000){
        inv.complete=false;inv.activity_complete=false;inv.reason='Course exceeds the crawl limit.';
        for(const item_id of queue.length?queue:[''])inv.failures.push({item_id:String(item_id),scope:item_id?'folder':'course',reason:inv.reason});
      }
    }
    return inv;
  }
  async captureTextFiles(nodes){
    const files=[];
    for(const node of nodes){
      if(node.kind!=='file'||!(/^(txt|md|markdown|csv|tsv|json|log|py|js|java|cpp|c|h|css|xml)$/i.test(node.extension))||
         node.size>65536||new URL(node.url).origin!==this.origin)continue;
      this.check();
      try{
        const text=await this.request(node.url,{json:false,cache:false,textFile:true,headers:{Range:'bytes=0-65536'}});
        if(typeof text==='string')files.push({key:WBCore.fileKey(node),name:node.name,text});
      }catch(error){if(error.auth||this.cancelled)throw error;}
    }
    return files;
  }
  async course(course,full,retry){
    const cid=course.id,id=encodeURIComponent(cid),base=`/learn/api/public/v1/courses/${id}/contents`,old=this.model.cache[cid]||{records:{}};
    const inv=this.inventories?.get(cid)||await this.inventory(course);
    const records=structuredClone(old.records||{}),seen=new Set(),pathItems=[...inv.items];
    const failures=[...(inv.failures||(inv.complete?[]:[{item_id:'',scope:'course',reason:inv.reason}]))];let complete=inv.complete;
    for(const raw of inv.items){
      this.check();const iid=String(raw.id),previous=records[iid],rev=WBCore.revision(raw);seen.add(iid);
      const folder=raw.hasChildren||/folder|lesson/.test(WBCore.handler(raw))||previous?.nodes?.[0]?.kind==='folder';
      const descriptionVersion=folder?2:1;
      if(!full&&previous?.verified&&previous.description_version===descriptionVersion&&rev&&JSON.stringify(previous.revision)===JSON.stringify(rev)){
        previous.textFiles??=await this.captureTextFiles(previous.nodes);
        previous.missing=0;this.model.stats.reused++;continue;
      }
      let item=raw,detailStatus,detailReason='Item details could not be read.',verified=true;
      if(!item.title||(folder&&item.body==null&&item.description==null)){
        // Some listings omit the folder description even when they include
        // its title. Keep the browsable listing if optional details are absent.
        try{
          const detail=await this.request(base+'/'+encodeURIComponent(iid)+'?includeInActivityTracking=false');
          detailStatus=detail.status;
          if(detail.status===200&&String(detail.data?.id)===iid)item={...raw,...detail.data};
          else verified=false;
        }catch(error){if(error.auth||this.cancelled)throw error;verified=false;detailReason='The connection failed or timed out while reading item details.';}
        if(!verified&&raw.title&&detailStatus===404&&!previous?.nodes?.some(n=>n.folder_link))verified=true;
        if(!verified){
          complete=false;failures.push({item_id:iid,scope:'details',reason:detailReason,status:detailStatus});
          if(previous||!raw.title)continue;
        }
      }
      pathItems.push({...raw,...item});
      const parent=WBCore.node(item,cid,this.origin),nodes=[parent];
      if(parent.kind==='folder'){
        for(const link of parent.attachments){
          const suffix=/\.([a-z0-9]{1,8})$/i;
          const extension=(link.name.match(suffix)||new URL(link.url).pathname.match(suffix))?.[1]?.toLowerCase()||'';
          nodes.push({id:parent.id+':link:'+link.url,course_id:cid,source_id:iid,parent_id:parent.id,folder_link:true,
            name:link.name,url:link.url,kind:'file',extension,size:null,date_ts:parent.date_ts});
        }
      }else{
        const result=await this.listing(base+'/'+encodeURIComponent(iid)+'/attachments');
        if(result.complete){for(const attachment of result.items){const node=WBCore.attachment(attachment,parent,this.origin);if(node){nodes.push(node);if(parent.kind==='assignment'&&!parent.attachments.some(a=>a.url===node.url))parent.attachments.push({name:node.name,url:node.url});}}}
        else if(parent.kind==='file'){verified=false;complete=false;failures.push({item_id:iid,scope:'attachments',reason:result.reason,status:result.status});}
        for(const [index,link] of (parent.attachments||[]).entries()){
          if(nodes.some(n=>n!==parent&&n.url===link.url))continue;
          const work=WBCore.isWork(link.url),extension=(new URL(link.url).pathname.match(/\.([a-z0-9]{1,8})$/i)||[])[1]||'';
          nodes.push({id:parent.id+':embedded:'+index,course_id:cid,source_id:iid,parent_id:parent.parent_id,name:link.name,url:link.url,kind:work?'assignment':extension||/\/bbcswebdav\/|\/attachments\//.test(link.url)?'file':'link',extension,size:null,date_ts:parent.date_ts});
        }
        if(parent.kind==='file'&&nodes.some(n=>n.id!==parent.id&&n.kind==='file'))nodes.shift();
      }
      if(!verified&&previous){records[iid]={...previous,verified:false,missing:0};continue;}
      const oldNodes=new Map((previous?.nodes||[]).map(n=>[n.url,n]));
      for(const n of nodes){const prior=oldNodes.get(n.url);if(prior&&JSON.stringify(previous?.revision)===JSON.stringify(rev)){n.size=prior.size;n.size_checked=prior.size_checked;}}
      const textFiles=await this.captureTextFiles(nodes);
      const fileDescription=nodes[0]!==parent?{description:parent.description,description_html:parent.description_html}:null;
      records[iid]={revision:rev,verified,nodes,missing:0,description_version:descriptionVersion,textFiles,fileDescription};this.model.stats[previous?'changed':'added']++;
    }
    if(complete){for(const iid of Object.keys(records)){if(seen.has(iid))continue;records[iid].missing=(records[iid].missing||0)+1;if(records[iid].missing>=2){delete records[iid];this.model.stats.removed++;}else this.model.stats.pending_removal++;}}
    else for(const [iid,prior] of Object.entries(old.records||{}))if(records[iid])records[iid].missing=prior.missing||0;
    this.model.cache[cid]={records,complete,inventory_complete:inv.complete,reasons:[...new Set(failures.map(f=>f.reason))],failures:WBCore.contentFailures(cid,pathItems,old.records,failures),checked:Date.now()};
    this.model.nodes=this.model.nodes.filter(n=>n.course_id!==cid).concat(Object.values(records).flatMap(r=>r.nodes));
    this.model.deadlines=WBCore.classify(this.model.deadlines||[],this.model.nodes,this.model.cache);
  }
  collectNotifications(){
    WBCore.pruneNotifications(this);
    const feed=this.model.content_notifications||=[];
    if(!this.notificationBaseline)return feed;
    const current=WBCore.contentSnapshot(this.model,this.origin);
    for(const change of WBCore.contentChanges(this.notificationBaseline,this.model,this.origin,current)){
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
  state(){
    const result=WBCore.presentation(this.model,this.settings,this.job,this.origin),read=new Set(this.settings.acknowledged_notifications||[]);
    result.auth_required=!!this.job.auth_required;
    result.content_notifications=this.collectNotifications().map(({revision_key,details,...notice})=>{
      const version=details?.after||details?.before||(revision_key&&WBCore.legacyNoticeDetails({...notice,revision_key}));
      // Older comparisons saved directory names only. Keep the actual diff out of the dashboard.
      const location=version?.folder_ids?{folder_ids:version.folder_ids}:{folder_names:version?.path?.slice(1,-1)};
      return {...notice,...location,acknowledged:read.has(notice.id)};
    });
    return result;
  }
  async action(path,body){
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
    if(path==='/api/state'){await this.progress();return this.state();}
    if(path==='/api/progress')return this.progress();
    if(path==='/api/session'){
      await this.verify();
      return {auth_required:!!this.job.auth_required,notification_cutoff:Date.now()-WBCore.notificationLifetime};
    }
    if(path==='/api/refresh')return this.refresh({full:body.full===true,retry_failed:body.retry_failed===true});
    if(path==='/api/cancel'){this.cancel();return this.job;}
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
      this.updateRanks();this.settingsUpdated=Date.now();await this.save(true);return this.state();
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
      await this.remote({type:'clear',user:this.user});this.model={user:this.user,courses:[],nodes:[],deadlines:[],grades:[],cache:{}};this.notificationBaseline=null;await this.save();return {ok:true};
    }
    if(path==='/api/download'){
      if(body.folders?.length||body.ids?.length!==1)throw Error('This preview opens one selected file in Blackboard. Folder ZIP downloads are available in the desktop app.');
      const node=this.model.nodes.find(n=>n.id===body.ids[0]);if(!node||node.kind!=='file')throw Error('Select one file.');await this.verify();await this.remote({type:'open',url:node.url});return {ok:true,message:'Opened the file in Blackboard; use your browser to save it.'};
    }
    if(path==='/api/download/cancel')return {ok:true};
    throw Error('This action is not available in the extension preview.');
  }
};
