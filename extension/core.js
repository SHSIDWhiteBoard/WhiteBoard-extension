/* Browser-native normalization. Description HTML must be sanitized at display. */
globalThis.WBCore = (()=>{
  const colors=['#2563eb','#7c3aed','#059669','#c2410c','#be185d','#0e7490'];
  const pick=(obj,...keys)=>keys.map(k=>obj?.[k]).find(v=>v!==undefined&&v!==null&&v!=='');
  function rows(data){
    if(Array.isArray(data))return data;
    for(const key of ['results','items','courses','memberships','calendarItems','grades','contents','attachments'])if(Array.isArray(data?.[key]))return data[key];
    return null;
  }
  function safeURL(value,origin){
    if(typeof value!=='string'||!value.trim()||/[\x00-\x1f\\]/.test(value))return '';
    try{const url=new URL(value.replace(/^@x@embeddedfile\.requesturlstub@x@\/*/i,'/'),origin);
      return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password?url.href:'';
    }catch{return '';}
  }
  const stamp=value=>{if(!value)return 0;const n=typeof value==='number'?(value<1e12?value*1000:value):Date.parse(value);return Number.isFinite(n)?Math.floor(n/1000):0;};
  const date=ts=>ts?new Date(ts*1000).toLocaleString():'No date';
  const yearAgo=(now=Date.now())=>{const d=new Date(now);d.setUTCFullYear(d.getUTCFullYear()-1);return d.getTime()/1000;};
  const modified=raw=>Math.max(...['modified','modifiedDate','created','createdDate','lastUpdated'].map(k=>stamp(raw?.[k])));
  const handler=raw=>String(typeof raw?.contentHandler==='object'?raw.contentHandler?.id||'':raw?.contentHandler||'');
  const isWork=(url,type='')=>/assignment|assessment|asmt|forumlink|test-link/i.test(type)||/\/webapps\/(assignment|assessment)|\/assessment\/|\/discussionboard\//i.test(url||'');
  const revision=raw=>stamp(raw.modified)?[raw.modified,raw.parentId||'',raw.created||'',!!raw.hasChildren]:null;
  const rawHTML=value=>String(typeof value==='object'?pick(value,'rawText','displayText','text')||'':value||'');
  function textHTML(value){
    const raw=rawHTML(value);
    if(!raw)return '';
    return documentText(new DOMParser().parseFromString(raw,'text/html'));
  }
  function documentText(doc){
    doc.querySelectorAll('script,style,template,noscript').forEach(n=>n.remove());
    doc.querySelectorAll('br,p,div,li').forEach(n=>n.append('\n'));
    return (doc.body.textContent||'').replace(/[ \t]+/g,' ').replace(/\n\s*\n/g,'\n').trim();
  }
  function resources(value,origin,linksOnly=false){
    const raw=rawHTML(value);
    if(!raw.includes('<'))return [];
    return documentResources(new DOMParser().parseFromString(raw,'text/html'),origin,linksOnly);
  }
  function documentResources(doc,origin,linksOnly){
    const seen=new Set(),found=[];
    for(const element of doc.querySelectorAll(linksOnly?'a[href]':'a[href],iframe[src],embed[src],object[data],video[src],audio[src],source[src],img[src]')){
      const target=(element.getAttribute('href')||element.getAttribute('src')||element.getAttribute('data')||'').trim();
      if(target.startsWith('#'))continue;
      const url=safeURL(target,origin);
      if(!url||seen.has(url))continue;seen.add(url);
      const name=element.textContent.trim()||element.getAttribute('title')?.trim()||element.getAttribute('alt')?.trim()||element.querySelector('img[alt]')?.alt.trim()||decodeName(url)||'Embedded resource';
      found.push({url,name});
    }return found;
  }
  function contentDescription(raw,origin,primary,linksOnly=false){
    const links=[],seen=new Set(),parsed=new Set();
    let main;
    for(const value of [raw.body,raw.description,...(raw.extraDescriptions||[])]){
      const html=rawHTML(value);
      if(!html.includes('<')||parsed.has(html))continue;
      parsed.add(html);
      const doc=new DOMParser().parseFromString(html,'text/html');
      if(html===primary)main=doc;
      for(const link of documentResources(doc,origin,linksOnly)){
        if(!seen.has(link.url)){links.push(link);seen.add(link.url);}
      }
    }
    // Collect links before text extraction changes the detached document.
    // Keep the original HTML for safe rendering and notification comparisons.
    return {description:main?documentText(main):textHTML(primary),description_html:primary,attachments:links};
  }
  function withDescriptions(item,source){
    const body=rawHTML(source.body),description=rawHTML(source.description);
    if(!body&&!description&&!(source.body&&typeof source.body==='object'&&Object.hasOwn(source.body,'rawText')))return item;
    return {...item,body:rawHTML(item.body)||body,description:rawHTML(item.description)||description,
      extraDescriptions:[...(item.extraDescriptions||[]),body,description].filter(Boolean),bodyChecked:true};
  }
  // The native listing can include the exact public attachment identifier.
  // Its other contentDetail fields (including grade information) stay private
  // to the response. Never persist them or use a URL provided by that object.
  function bulkItem(raw,native,cid){
    const given=handler(raw),type=handler(native);
    if(!native||native.courseId!==cid||!raw.id||native.id!==raw.id||
        (native.parentId||'')!==(raw.parentId||'')||(raw.title&&native.title!==raw.title))return null;
    const merged={...raw,title:raw.title||native.title};
    if(given){
      if(type!==given)return null;
    }else{
      // Classic surveys and media can have no public handler. Only supplement
      // the known types on exact matches, never infer a file ID from a title.
      if(!raw.title||!/^resource\/x-bb-(asmt-survey-link|audio|video|image)$/.test(type))return null;
      merged.contentHandler={id:type};
      const column=native.contentDetail?.[type]?.survey?.gradingColumn?.id;
      if(type==='resource/x-bb-asmt-survey-link'&&typeof column==='string'&&/^_\d+_\d+$/.test(column))
        merged.contentHandler.gradeColumnId=column;
    }
    const file=native.contentDetail?.[type]?.file;
    if(type==='resource/x-bb-file'&&file?.fileName&&file.fileName===raw.contentHandler?.file?.fileName&&
        typeof file.existingFileReference==='string'&&/^_\d+_\d+$/.test(file.existingFileReference)){
      merged.bulkAttachment={id:file.existingFileReference,fileName:file.fileName};
    }
    return withDescriptions(merged,native);
  }
  function decodeName(url){try{return decodeURIComponent(new URL(url).pathname.split('/').pop());}catch{return '';}}
  function courseList(payload){return (rows(payload)||[]).map((raw,i)=>{
    const c=raw.course||raw,id=String((raw.course?pick(c,'id','courseId','uuid'):pick(raw,'courseId','id','uuid'))||'');
    return {id,name:String(pick(c,'name','displayName','courseName')||'Untitled course'),term:typeof c.term==='object'?c.term.name||'':c.term||'',instructor:typeof c.instructor==='string'?c.instructor:'',activity:modified(c),ink:colors[i%colors.length],fill:colors[i%colors.length]+'15'};
  }).filter(c=>c.id);}
  function launch(origin,cid,iid,type='',explicit=''){
    const safe=safeURL(explicit,origin),link=safe?new URL(safe):null;
    const wrapper=link&&link.origin===origin&&['/webapps/blackboard/execute/displayIndividualContent','/webapps/blackboard/content/listContent.jsp'].includes(link.pathname);
    // Blackboard's alternate link can describe the content rather than launch it.
    // Rewrite only a known assignment's matching wrapper; preserve direct tests,
    // external tools and existing assignment attempt/group URLs exactly.
    if(wrapper&&/assignment/i.test(type)){
      const course=cid||link.searchParams.get('course_id'),content=iid||link.searchParams.get('content_id');
      if(course&&content&&(!link.searchParams.get('course_id')||link.searchParams.get('course_id')===course)&&(!link.searchParams.get('content_id')||link.searchParams.get('content_id')===content))
        return origin+'/webapps/assignment/uploadAssignment?'+new URLSearchParams({content_id:content,course_id:course,group_id:link.searchParams.get('group_id')||'',mode:'view'});
    }
    if(safe&&!/\/learn\/api\//.test(safe))return safe;
    const query=new URLSearchParams({course_id:cid,content_id:iid});
    if(/assignment/i.test(type))return origin+'/webapps/assignment/uploadAssignment?'+query+'&group_id=&mode=view';
    if(/asmt|assessment|test-link/i.test(type))return origin+'/webapps/assessment/take/launchAssessment.jsp?'+query;
    return origin+'/webapps/blackboard/content/listContent.jsp?'+query+'&mode=reset';
  }
  function explicitURL(raw){return pick(raw,'url','launchUrl','itemUrl','href')||raw.links?.find?.(l=>['alternate','launch'].includes(l.rel))?.href||'';}
  function calendar(payload,courses,origin){return (rows(payload)||[]).filter(r=>r&&typeof r==='object').map(raw=>{
    const title=String(pick(raw,'title','name','subject')||'Untitled');
    const cid=String(pick(raw,'courseId','rawCourseId','contentHandlerCourseId')||courses.find(c=>c.id===raw.calendarId||c.name.toLowerCase()===String(raw.calendarName||'').toLowerCase())?.id||raw.calendarId||'');
    const iid=String(pick(raw,'contentId','content_id','courseContentId')||raw.dynamicCalendarItemProps?.contentId||'');
    const type=handler(raw),explicit=explicitURL(raw),ts=stamp(pick(raw,'startDate','start','dueDate','endDate','date'));
    const source=String(pick(raw,'type','itemType','calendarType','itemSourceType')||'');
    const work=isWork(explicit,type)||/assignment|assessment|test|due.?date|GradableItem|GradebookColumn/i.test(source);
    const event=/personal|event|calendarentry/i.test(source)||/^(Course|Institution|OfficeHours)$/i.test(source)||raw.userCreated===true;
    return {id:String(pick(raw,'id','itemId','uuid','itemSourceId')||cid+':'+title+':'+ts),course_id:cid,content_id:iid,title,ts,
      kind:work?'assignment':'other',classification_pending:!work&&!!cid&&!event,
      column_id:work?String(pick(raw,'gradeColumnId','gradableItemId','itemSourceId')||(/^GradebookColumn$/i.test(source)?raw.id:'')||''):'',
      handler:type,url:work?(iid||explicit?launch(origin,cid,iid,type,explicit):origin+'/webapps/bb-mygrades-BBLEARN/myGrades?course_id='+encodeURIComponent(cid)):safeURL(explicit,origin),
      status:/submitted|completed|graded/i.test(String(raw.status||''))?'submitted':'todo',...contentDescription(raw,origin,rawHTML(raw.description||raw.body))};
  });}
  function node(raw,cid,origin){
    const iid=String(raw.id||raw.contentId||''),type=handler(raw),h=typeof raw.contentHandler==='object'&&raw.contentHandler||{};
    const name=String(raw.title||raw.name||h.fileName||'Untitled'),explicit=explicitURL(raw)||h.url||'';
    const folder=!!raw.hasChildren||/folder|lesson/.test(type),work=isWork(explicit,type);
    const ext=(String(h.file?.fileName||h.fileName||raw.fileName||name).match(/\.([a-z0-9]{1,8})$/i)||[])[1]||'';
    let url=launch(origin,cid,iid,type,explicit),kind=work?'assignment':folder?'folder':/x-bb-file/.test(type)||h.fileName||raw.fileName?'file':'link';
    // The Classic course page uses these view-only launchers. Require the
    // corresponding handler metadata and an exact wrapper for this item.
    // Preserve direct attempts, external tools, groups and custom parameters.
    const page=type==='resource/x-bb-forumlink'&&h.discussionId?'launchLink':
      (type==='resource/x-bb-asmt-test-link'&&h.assessmentId||
       type==='resource/x-bb-asmt-survey-link'&&h.gradeColumnId)?'launchAssessment':'';
    if(page){
      const wrapper=new URL(url),params=wrapper.searchParams;
      if(wrapper.origin===origin&&wrapper.pathname==='/webapps/blackboard/execute/displayIndividualContent'&&
          !wrapper.hash&&params.get('course_id')===cid&&params.get('content_id')===iid&&
          [...params].length===2){
        url=origin+'/webapps/blackboard/content/'+page+'.jsp?'+new URLSearchParams({course_id:cid,content_id:iid,mode:'view'});
      }
    }
    if(kind==='file'&&!safeURL(explicit,origin))url=origin+'/webapps/blackboard/execute/content/file?'+new URLSearchParams({cmd:'view',course_id:cid,content_id:iid});
    const body=rawHTML(raw.body)||rawHTML(raw.description);
    const size=Number(pick(raw,'size','sizeBytes','fileSize')??pick(h,'size','sizeBytes','fileSize'));
    return {id:cid+':'+iid,source_id:iid,course_id:cid,parent_id:raw.parentId?cid+':'+raw.parentId:'',name,kind,handler:type,extension:ext.toLowerCase(),url,
      column_id:work?String(h.gradeColumnId||''):'',
      size:Number.isFinite(size)&&size>=0?size:null,date_ts:stamp(raw.created||raw.modified),...contentDescription(raw,origin,body,folder),due:stamp(raw.dueDate||raw.availability?.adaptiveRelease?.endDate)};
  }
  // Classic Learn lists attachments separately from rich text. Parse a
  // disconnected template so the page cannot run scripts or load its media.
  // Missing or ambiguous rows are intentionally left for the public API.
  function folderAttachments(html,items,origin){
    const template=document.createElement('template');
    template.innerHTML=html;
    const container=template.content.getElementById('content_listContainer');
    const results=new Map();
    if(!container)return results;
    const rows=new Map();
    for(const row of container.children){
      if(!row.matches('li.liItem[id^="contentListItem:"]'))continue;
      const id=row.id.slice('contentListItem:'.length);
      rows.set(id,rows.has(id)?null:row);
    }
    for(const item of items){
      const row=rows.get(String(item.id));
      const details=row?.querySelector('.details');
      if(!details||!row.querySelector('.item'))continue;
      const sections=[...details.querySelectorAll('ul.attachments')].filter(ul=>!ul.closest('.vtbegenerated,.vtbegenerated_div'));
      if(sections.length>1)continue;
      if(!sections.length){
        if(details.querySelector('[class*="attachment" i], [data-attachment-id]'))continue;
        results.set(item,[]);
        continue;
      }
      const names=new Set(),attachments=[];
      for(const li of sections[0].children){
        // Learn adds unlabeled menu controls beside each named download.
        const links=[...li.querySelectorAll('a[href]')].filter(link=>link.textContent.trim());
        if(!li.matches('li')||links.length!==1)break;
        const link=links[0],url=safeURL(link.getAttribute('href'),origin);
        if(!url)break;
        const parsed=new URL(url);
        if(parsed.origin!==origin||!/^\/bbcswebdav\//i.test(parsed.pathname)||names.has(url))break;
        const name=link.textContent.trim();
        if(!name)break;
        names.add(url);
        const resource=/[-/]rid-(\d+_\d+)\b/i.exec(parsed.pathname)?.[1]||String(attachments.length);
        attachments.push({id:'native-'+resource,fileName:name,url});
      }
      if(attachments.length&&attachments.length===sections[0].children.length)results.set(item,attachments);
    }
    return results;
  }
  function attachment(raw,parent,origin){
    const aid=String(raw.id||''),name=String(raw.fileName||raw.name||'Attachment');
    const link=raw.links?.find?.(l=>l.rel==='download')?.href||raw.downloadUrl||raw.url||
      (aid?origin+'/learn/api/public/v1/courses/'+encodeURIComponent(parent.course_id)+'/contents/'+encodeURIComponent(parent.source_id)+'/attachments/'+encodeURIComponent(aid)+'/download':'');
    const url=safeURL(link,origin);if(!url)return null;
    const size=Number(pick(raw,'size','sizeBytes','fileSize'));
    return {id:parent.id+':attachment:'+aid+':'+name,source_id:parent.source_id,course_id:parent.course_id,parent_id:parent.kind==='folder'?parent.id:parent.parent_id,
      name,kind:'file',url,extension:(name.split('.').length>1?name.split('.').pop():'').toLowerCase(),size:Number.isFinite(size)&&size>=0?size:null,date_ts:parent.date_ts};
  }
  function grades(payload,cid,origin){return (rows(payload)||[]).filter(r=>r&&typeof r==='object').map(raw=>{
    const item=raw.item||raw.column||raw,course=String(raw.courseId||item.courseId||cid||''),score=pick(raw,'displayGrade','grade','score','text')??pick(item,'displayGrade','grade','score');
    const value=score&&typeof score==='object'?pick(score,'displayGrade','display','text','score','value'):score;
    const points_earned=gradeNumber(pick(raw,'pointsEarned','points_earned','score'))??gradeNumber(pick(score,'score','value'))??gradeNumber(value);
    const points_possible=gradeNumber(pick(raw,'pointsPossible','points_possible','possible','maxScore'))??gradeNumber(pick(item,'pointsPossible','points_possible','possible','maxScore')??item.grading?.possible)??gradeNumber(pick(score,'pointsPossible','possible'));
    return {id:course+':'+String(item.id||raw.columnId||raw.id||item.title||item.name),course_id:course,title:String(pick(item,'title','name','displayName','columnName')||'Grade'),
      label:value===undefined||value===null?'Not graded':String(value),points_earned,points_possible,is_total:raw.isCalculated===true||item.isCalculated===true,note:textHTML(raw.feedback||raw.feedbackToLearner||''),assignment_id:String(raw.contentId||item.contentId||''),
      posted:stamp(raw.posted||raw.modified||raw.lastModified),url:origin+'/webapps/bb-mygrades-BBLEARN/myGrades?course_id='+encodeURIComponent(course)};
  });}
  function htmlGrades(html,cid,origin){
    const doc=new DOMParser().parseFromString(html,'text/html'),result=[];
    doc.querySelectorAll('.hideoff,.offscreen,.sr-only,script,style').forEach(n=>n.remove());
    const seen=new Set();
    for(const row of doc.querySelectorAll('.gradableRow,.itemRow,.sortable_item_row,.graded_item_row,.gradeRow')){
      if(row.classList.contains('calculatedRow'))continue;
      const anchors=[...row.querySelectorAll('.gradable a')].filter(a=>!/^(assignment|test|quiz|discussion|journal|survey|作业|测验|讨论)$/i.test(a.textContent.trim()));
      const title=(anchors.sort((a,b)=>b.textContent.length-a.textContent.length)[0]||row.querySelector('.gradable'))?.textContent?.trim();
      if(!title||seen.has(title)||/^(total|weighted total|running total|overall grade|总分|加权总分|总计|总成绩)$/i.test(title))continue;seen.add(title);
      const feedback=[...row.querySelectorAll('.feedback,.comments,.comment,.instructorcomment,.gradecomment,.itemcomments,.usercomment')].map(n=>{const text=n.textContent.trim();n.remove();return text;}).filter(Boolean).join('\n');
      const scores=[...row.querySelectorAll('.grade')].map(n=>(n.textContent.trim()||n.querySelector('img')?.getAttribute('alt')||'').replace(/^(grade|成绩)\s*[:：]?\s*/i,'')).filter(Boolean);
      let score=scores.find(s=>/^\d+(\.\d+)?(\s*\/\s*\d+(\.\d+)?)?$/.test(s))||scores.at(-1)||'Not graded';
      if(/needs\s*grading|submitted|已提交|需要评分|待评分|待批改/i.test(score))score='Submitted';
      if(/^[-—]+$|^(n\/a|none|未提交|未评分)$/i.test(score))score='Not graded';
      const possible=(row.querySelector('.pointsPossible')?.textContent||'').match(/\d+(?:\.\d+)?/)?.[0];
      const numeric=/^\d+(\.\d+)?$/.test(score);
      result.push({id:cid+':'+title,course_id:cid,title,label:score+(possible&&numeric?' / '+possible:''),note:feedback,
        posted:stamp(row.querySelector('.lastActivityDate')?.textContent),url:safeURL(row.querySelector('.gradable a')?.getAttribute('href'),origin)||origin+'/webapps/bb-mygrades-BBLEARN/myGrades?course_id='+encodeURIComponent(cid)});
    }return result;
  }
  function gradePageComplete(html){
    const doc=new DOMParser().parseFromString(html,'text/html');
    // Totals-only courses are valid empty grade lists, not failed API requests.
    return !!doc.querySelector('.gradableRow,.itemRow,.sortable_item_row,.graded_item_row,.gradeRow,#grades_wrapper .noItems,#grades_wrapper .emptyMsg');
  }
  function gradeNumber(value){
    if(typeof value!=='number'&&(typeof value!=='string'||!/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())))return null;
    const number=Number(value);return Number.isFinite(number)?number:null;
  }
  function gradePoints(grade){
    const label=String(grade.label??'').trim();
    if(grade.is_total||/^(total|weighted total|running total|overall grade|总分|加权总分|总计|总成绩)$/i.test(grade.title||''))return null;
    if(!label||/not graded|submitted|needs\s*grading|in progress|not submitted|未提交|未评分|已提交|待评分|待批改|需要评分/i.test(label)||/^(n\/a|none|[-—]+)$/i.test(label))return null;
    const fraction=/^([-+]?(?:\d+(?:\.\d*)?|\.\d+))\s*\/\s*(\d+(?:\.\d*)?|\.\d+)$/.exec(label);
    const earned=gradeNumber(grade.points_earned)??(fraction?Number(fraction[1]):gradeNumber(label));
    const possible=gradeNumber(grade.points_possible)??(fraction?Number(fraction[2]):null);
    return earned!==null&&possible!==null&&possible>0?{earned,possible}:null;
  }
  function courseScores(courses,grades){
    const totals=new Map();
    for(const grade of grades){
      const points=gradePoints(grade);if(!points)continue;
      const total=totals.get(grade.course_id)||{earned:0,possible:0};
      total.earned+=points.earned;total.possible+=points.possible;totals.set(grade.course_id,total);
    }
    return courses.flatMap(course=>{
      const total=totals.get(course.id);if(!total)return [];
      const percent=Math.round(total.earned/total.possible*1000)/10;
      return Number.isFinite(percent)?[{id:course.id,name:course.name,ink:course.ink,fill:course.fill,...total,percent}]:[];
    });
  }
  function classify(deadlines,nodes,cache={}){
    if(!deadlines.length)return [];
    const byId=new Map(),byColumn=new Map(),byTitle=new Map();
    const add=(map,key,node)=>{
      if(!map.has(key)||node.kind==='assignment'&&map.get(key).kind!=='assignment')map.set(key,node);
    };
    for(const node of nodes){
      add(byId,node.course_id+':'+node.source_id,node);
      if(node.kind==='assignment'&&node.column_id){
        const column=node.course_id+':'+node.column_id;
        // Multiple visible copies can point at one grade column.
        byColumn.set(column,byColumn.has(column)?null:node);
      }
      add(byTitle,node.course_id+':'+node.name.toLowerCase(),node);
    }
    return deadlines.map(raw=>{
      // A due date's itemSourceId identifies its grade column. Prefer an
      // exact, course-scoped ID over text when teachers reuse assignment names.
      let work;
      if(raw.content_id)work=byId.get(raw.course_id+':'+raw.content_id);
      else{
        const column=raw.column_id&&raw.course_id+':'+raw.column_id;
        if(column&&byColumn.has(column))work=byColumn.get(column);
        else{
          const title=byTitle.get(raw.course_id+':'+raw.title.toLowerCase());
          if(!column||!title?.column_id||title.column_id===raw.column_id)work=title;
        }
      }
      if(work?.kind==='assignment'){
        const links=new Map([...(raw.attachments||[]),...(work.attachments||[])].map(a=>[a.url,a]));
        return {...raw,kind:'assignment',classification_pending:false,content_id:work.source_id,handler:work.handler,url:work.url,
          description:work.description||raw.description,description_html:work.description_html||(!work.description?raw.description_html:''),
          details_available:!!work.details_available,attachments:[...links.values()]};
      }
      if(raw.classification_pending&&(work||cache[raw.course_id]?.inventory_complete))return {...raw,classification_pending:false};
      return raw;
    });
  }
  function contentFailures(cid,items,records,failures){
    const entries=new Map();
    for(const [id,record] of Object.entries(records||{})){
      const node=record.nodes?.find(n=>n.id===cid+':'+id)||record.nodes?.[0];
      const parent=node?.parent_id||'';
      entries.set(id,{title:node?.name,parentId:parent.startsWith(cid+':')?parent.slice(cid.length+1):record.revision?.[1]||''});
    }
    for(const item of items){
      const id=String(item.id),previous=entries.get(id)||{};
      entries.set(id,{title:item.title||item.name||previous.title,parentId:item.parentId??previous.parentId??''});
    }
    const seenFailures=new Set();
    return failures.map(failure=>{
      const parts=[],seen=new Set();let id=String(failure.item_id||'');
      while(id&&!seen.has(id)){
        seen.add(id);const entry=entries.get(id);
        parts.unshift(entry?.title||'Item '+id);id=String(entry?.parentId||'');
      }
      if(id)parts.unshift('[Parent cycle]');
      return {...failure,path:['Course contents',...parts]};
    }).filter(failure=>{const key=JSON.stringify([failure.item_id,failure.scope,failure.reason,failure.status]);if(seenFailures.has(key))return false;seenFailures.add(key);return true;});
  }
  const notificationLifetime=7*24*60*60*1000;
  function pruneNotifications({model,settings,updated},now=Date.now()){
    const feed=model?.content_notifications;
    const cutoff=now-notificationLifetime;
    let changed=false;
    const deleted=settings?.deleted_notifications||{};
    for(const [id,detected] of Object.entries(deleted)){
      if(detected<cutoff){delete deleted[id];changed=true;}
    }
    if(!feed)return changed;
    const kept=feed.filter(notice=>{
      // Stamp older, undated notices once, before another save moves updated.
      if(!Number.isFinite(notice.detected)){
        notice.detected=updated||now;
        changed=true;
      }
      return notice.detected>=cutoff&&!Object.hasOwn(deleted,notice.id);
    });
    if(kept.length!==feed.length){model.content_notifications=kept;changed=true;}
    if(settings?.acknowledged_notifications?.length){
      const ids=new Set(kept.map(n=>n.id));
      const read=settings.acknowledged_notifications.filter(id=>ids.has(id));
      if(read.length!==settings.acknowledged_notifications.length){
        settings.acknowledged_notifications=read;
        changed=true;
      }
    }
    return changed;
  }
  // Older notifications retained only one version in their deduplication key.
  // The parent ID is historical evidence. Its present-day name may be wrong.
  function legacyNoticeDetails(notice){
    try{
      const [,signature]=JSON.parse(notice.revision_key);
      const [revision,nodes]=JSON.parse(signature);
      const node=nodes.find(n=>n.name===notice.title)||nodes[0];
      const parent=node.parent?.slice(notice.course_id.length+1)||revision?.[1];
      return {legacy:true,folder_ids:parent?[notice.course_id+':'+parent]:[],path:[notice.course,parent?'Folder ID '+parent:'',notice.title].filter(Boolean),
        description:node.description||'',modified:stamp(revision?.[0])};
    }catch{return null;}
  }
  // Match renamed attachments by Blackboard ID instead of the display name.
  function fileKey(node){
    const match=/:attachment:([^:]+):/.exec(node.id);
    return match?'attachment:'+match[1]:node.id;
  }
  function fileTextChanged(before,after){
    const files=new Map(before.files.map(f=>[f.key,f.text]));
    return after.files.some(f=>files.has(f.key)&&files.get(f.key)!==f.text);
  }
  // Resolve names in each version separately so a move or deletion cannot
  // replace the old path with today's directory names.
  function directory(course,cache,node){
    const parts=[],folder_ids=[],seen=new Set([node.id]);
    let parent=node.parent_id;
    while(parent&&!seen.has(parent)){
      seen.add(parent);
      const id=parent.slice(course.id.length+1);
      const folder=cache?.records?.[id]?.nodes?.find(n=>n.id===parent);
      folder_ids.unshift(parent);
      parts.unshift(folder?.name||'Folder '+id);
      parent=folder?.parent_id;
    }
    return {path:[course.name,...parts,node.name],folder_ids};
  }
  // Ignore local metadata (size probes, completion flags and missing counts).
  function contentSnapshot(model,origin){
    const courses={};
    for(const course of model.courses||[]){
      const cache=model.cache?.[course.id],records={};
      for(const [id,record] of Object.entries(cache?.records||{})){
        if(!record.verified)continue;
        const nodes=record.nodes||[],primary=nodes.find(n=>n.id===course.id+':'+id)||nodes[0];
        if(!primary)continue;
        // Folder links are already covered by the folder HTML. Indexing them
        // for the first time must not generate a change notification.
        const normalized=nodes.filter(n=>!n.folder_link).map(n=>({name:n.name,kind:n.kind,parent:n.parent_id||'',description:n.description||'',due:n.due||0,
          url:n.kind==='assignment'?launch(origin,n.course_id,n.source_id,n.handler,n.url):n.url||''}));
        normalized.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
        const body=record.fileDescription||primary;
        const url=primary.kind==='assignment'?launch(origin,primary.course_id,primary.source_id,primary.handler,primary.url):primary.url;
        const version={...directory(course,cache,primary),kind:primary.kind,modified:stamp(record.revision?.[0]),due:primary.due||0,
          description:body.description||'',files:record.textFiles||[],fileKeys:nodes.filter(n=>n.kind==='file').map(fileKey),
          resources:nodes.filter(n=>n!==primary&&!n.folder_link).map(n=>n.name).sort()};
        records[id]={id:course.id+':'+id,course_id:course.id,title:primary.name,url,version,resourceVersion:record.resource_version,revision:record.revision,
          signature:JSON.stringify([record.revision||null,normalized]),html:typeof body.description_html==='string'?body.description_html:null};
      }
      courses[course.id]={complete:cache?.complete===true,known:Object.keys(cache?.records||{}),records};
    }
    return courses;
  }
  function describeChange(old,next){
    const before=old?.version||null,after=next?.version||null;
    const details={before,after};
    if(!before||!after){
      const path=(after||before).path.slice(0,-1).join(' / ');
      return {summary:(after?'Added to ':'Removed from ')+path,details};
    }
    const location=JSON.stringify(before.path)!==JSON.stringify(after.path);
    const textChanged=before.description!==after.description;
    const markupChanged=old.html!==null&&next.html!==null&&old.html!==next.html;
    const filesChanged=fileTextChanged(before,after);
    const resourcesChanged=JSON.stringify(before.resources)!==JSON.stringify(after.resources);
    const content=textChanged||markupChanged||filesChanged||resourcesChanged;
    if(markupChanged&&!textChanged)details.markup=[old.html,next.html];
    details.linkChanged=old.url!==next.url;
    const labels=[];
    if(location)labels.push('Location');
    if(content)labels.push('Content');
    if(before.due!==after.due)labels.push('Due date');
    if(details.linkChanged)labels.push('Link');
    if(before.kind!==after.kind)labels.push('Item type');
    return {summary:labels.length?labels.join(' + ')+' changed':'Blackboard revision updated',details};
  }
  function contentChanges(baseline,model,origin,current=contentSnapshot(model,origin)){
    if(!baseline)return [];
    const changes=[];
    for(const course of model.courses||[]){
      const before=baseline[course.id],after=current[course.id];
      const known=new Set(before?.known||[]);
      const add=(old,next)=>{
        const item=next||old,change=!old?'added':!next?'removed':'updated';
        changes.push({id:item.id,course_id:course.id,title:item.title,change,course:course.name,url:next?safeURL(next.url,origin):'',
          ...describeChange(old,next)});
      };
      for(const [id,item] of Object.entries(after.records)){
        const old=before?.records[id];
        if(old){
          // Recovering previously unindexed description links is a local
          // upgrade, not an edit by the teacher. Real moves and revisions remain.
          if(!old.resourceVersion&&item.resourceVersion&&item.revision&&
              JSON.stringify(old.revision)===JSON.stringify(item.revision)&&
              JSON.stringify(old.version.path)===JSON.stringify(item.version.path)&&
              !fileTextChanged(old.version,item.version))continue;
          if(old.signature!==item.signature||(old.html!==null&&item.html!==null&&old.html!==item.html)||
             fileTextChanged(old.version,item.version))add(old,item);
        }else if(!known.has(id)&&(!before||before.complete))add(null,item);
      }
      // The crawler retains missing records until two complete inventories
      // agree. A failed scope or excluded course must never imply deletion.
      if(after.complete)for(const [id,item] of Object.entries(before?.records||{})){
        if(!Object.hasOwn(model.cache[course.id].records,id))add(item,null);
      }
    }
    return changes.sort((a,b)=>a.course.localeCompare(b.course)||a.title.localeCompare(b.title)||a.id.localeCompare(b.id));
  }
  const dayLabel=new Intl.DateTimeFormat(undefined,{weekday:'long',month:'long',day:'numeric'});
  const timeLabel=new Intl.DateTimeFormat(undefined,{hour:'2-digit',minute:'2-digit'});
  function presentation(model,settings,job,origin,changedCourses=null){
    const now=Date.now()/1000,courses=(model.courses||[]).map(c=>({...c,
      url:origin+'/webapps/blackboard/execute/launcher?'+new URLSearchParams({type:'Course',id:c.id}),
      ink:settings.course_colors?.[c.id]||c.ink,fill:(settings.course_colors?.[c.id]||c.ink)+'15',custom:!!settings.course_colors?.[c.id]}));
    const byId=new Map(courses.map(c=>[c.id,c])),marked=new Set(settings.marked||[]),ignored=new Set(settings.ignored||[]);
    const palette={overdue:'#9f1239',today:'#ea580c',soon:'#eab308',week:'#22c55e',later:'#2563eb',...settings.deadline_colors};
    const decorate=row=>{
      const c=byId.get(row.course_id)||{},d=row.ts?new Date(row.ts*1000):null,days=(row.ts-now)/86400;
      const grade=(model.grades||[]).find(g=>g.course_id===row.course_id&&(g.assignment_id&&g.assignment_id===row.content_id||g.title.toLowerCase()===row.title.toLowerCase()));
      const confirmed=row.kind==='assignment'&&grade&&!/^(not graded|in progress|[-—]+|n\/a|未提交|未评分|)$/i.test(grade.label);
      const auto_completed=row.kind==='assignment'&&row.ts>0&&row.ts<yearAgo();
      const grade_fallback=row.kind==='assignment'&&!!row.url?.startsWith(origin+'/webapps/bb-mygrades-BBLEARN/myGrades?');
      const base=confirmed?'submitted':row.status||'todo',manual=marked.has(row.id)||auto_completed,status=manual?'submitted':base;
      return {...row,url:row.kind==='assignment'?launch(origin,row.course_id,row.content_id,row.handler,row.url):row.url,course:c.name||'',fill:c.fill||'#f1f5f9',ink:c.ink||'#2563eb',border:palette[days<0?'overdue':days<1?'today':days<3?'soon':days<7?'week':'later'],
        when:date(row.ts),when_date:d?d.toLocaleDateString():'No date',day:d?`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`:'',
        day_label:d?dayLabel.format(d):'',iso:d?d.toISOString():'',time:d?timeLabel.format(d):'',all_day:d?d.getHours()===0&&d.getMinutes()===0:false,
        assignment_id:row.kind==='assignment'?row.id:'',grade_fallback,status,base_status:base,manual,auto_completed,ignored:ignored.has(row.id),finished:status==='submitted',countdown:'',submitted_ts:0,details_available:!!row.details_available||!!row.description||!!row.attachments?.length||!!model.cache?.[row.course_id]?.records?.[row.content_id]?.verified||!!job.links_checked};
    };
    const calendar=classify(model.deadlines||[],model.nodes||[],model.cache).map(decorate),assignments=calendar.filter(r=>r.kind==='assignment');
    const grades=(model.grades||[]).map(g=>{
      const c=byId.get(g.course_id)||{},a=assignments.find(a=>a.course_id===g.course_id&&(a.content_id===g.assignment_id&&g.assignment_id||a.title.toLowerCase()===g.title.toLowerCase()));
      return {...g,course:c.name||'',fill:c.fill,ink:c.ink,url:a?.url||g.url,open_label:a&&!a.grade_fallback?'Open in Blackboard':'Open course grades',deadline_ts:a?.ts||0,deadline:a?.ts?'Due '+date(a.ts):'Deadline unavailable',due:g.posted?'Posted '+date(g.posted):'Posted date unavailable'};
    });
    const graded=grades.filter(g=>!/^not graded|submitted|needs grading|in progress|^—$|^-$|^$/i.test(g.label)),pending=grades.filter(g=>!graded.includes(g));
    const allNodes=model.nodes||[];
    const visible=changedCourses?allNodes.filter(n=>changedCourses.has(n.course_id)):allNodes;
    // Instructions and file links have already been merged into assignments.
    // The flat Contents index needs the searchable text, not a second HTML copy.
    const nodes=visible.map(({description_html,attachments,...n})=>({...n,url:n.kind==='assignment'?launch(origin,n.course_id,n.source_id,n.handler,n.url):n.url,type_label:n.kind==='assignment'?'Assignment link':n.kind==='link'?'Page link':'',size_label:n.kind!=='file'||n.size==null?'—':n.size<1024?n.size+' B':n.size<1024**2?(n.size/1024).toFixed(1)+' KB':(n.size/1024**2).toFixed(1)+' MB',size_title:n.size==null?'Size unavailable from Blackboard':n.size.toLocaleString()+' bytes',date:n.date_ts?new Date(n.date_ts*1000).toLocaleDateString():'—'}));
    const coursePages=Object.fromEntries(courses.map(c=>[c.id,{percent:null,fraction:'',upcoming:calendar.filter(d=>d.course_id===c.id&&!d.finished&&!d.ignored&&d.ts>now&&d.ts<now+21*86400),grades:grades.filter(g=>g.course_id===c.id).map(g=>({...g,due:g.deadline}))}]));
    const failed=Object.entries(model.cache||{}).filter(([,v])=>v.complete===false).map(([id,v])=>({id,name:byId.get(id)?.name||id,reasons:v.reasons||['Course could not be verified.'],failures:v.failures||[]}));
    return {extension:true,user_name:model.user_name||'',username:model.username||'',base_url:origin,has_snapshot:!!model.user,auth_required:false,fetched_at:model.fetched_at?date(model.fetched_at):'Not yet refreshed',
      ...settings,page_size:settings.list_page_size||10,ui_font:settings.ui_font||'system',page_opener:'auto',offline:false,inactivity:settings.inactivity||'all',custom_filters:settings.custom_filters||[],active_custom_filter:settings.active_custom_filter||'',favorite_courses:settings.favorite_courses||[],contents_view_mode:settings.contents_view_mode==='columns'?'columns':'folder',assignment_history:settings.assignment_history||'off',
      courses,assignments,calendar,graded,pending,home_due:calendar.filter(d=>!d.finished&&!d.ignored&&(!d.ts||d.ts<now+7*86400)&&(d.kind!=='other'||d.ts>now||d.classification_pending)),home_grades:graded.slice(0,5),score_lines:courseScores(courses,grades),course_pages:coursePages,content_nodes:nodes,content_count:allNodes.length,content_loaded:true,files_indexed:!!model.files_indexed,partial:job.busy||failed.length>0,revision:job.revision||0,
      content_health:{complete:!!model.files_indexed&&!failed.length,stats:{...model.stats,incomplete_courses:failed.length,unknown_sizes:allNodes.filter(n=>n.kind==='file'&&n.size==null).length},courses:failed},content_notice:job.busy?'Saved links remain available while Blackboard is checked for changes.':failed.length?'Some course sections could not be verified. Saved files were retained.':'',
      errors:model.errors||{},deadline_colors:palette,google:{signed_in:false,sync_enabled:false,status:''},build:{version:WB_CONFIG.version,revision:'extension-preview',platform:'Chrome extension'},job};
  }
  return {pick,rows,safeURL,stamp,date,yearAgo,modified,handler,isWork,revision,textHTML,resources,withDescriptions,bulkItem,folderAttachments,courseList,launch,calendar,node,attachment,grades,htmlGrades,gradePageComplete,gradePoints,courseScores,classify,contentFailures,contentSnapshot,contentChanges,legacyNoticeDetails,fileKey,notificationLifetime,pruneNotifications,presentation};
})();
if(typeof module!=='undefined')module.exports=WBCore;
