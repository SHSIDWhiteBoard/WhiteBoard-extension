const fs = require('fs'), vm = require('vm'), assert = require('assert');
const source = fs.readFileSync('static/app.js', 'utf8').replace(/boot\(\);/, '');
const c = vm.createContext({window:{},document:{},location:{hash:''},console,setTimeout,clearTimeout,setInterval,Date});
vm.runInContext(source, c);
vm.runInContext(`
state={assignments:[{id:'a',title:'Alpha',course:'Course',course_id:'c',status:'todo',base_status:'todo'},{id:'b',title:'Beta',course:'Course',course_id:'c',status:'todo',base_status:'todo'}],calendar:[{id:'d',assignment_id:'a',status:'todo',finished:false}],home_due:[{id:'d',assignment_id:'a'}],course_pages:{}};
inActiveFilter=()=>true;
query.assignments='Alpha';
applyAssignmentUpdates([{id:'a',status:'submitted',manual:true,ignored:false}]);
assignmentItems('all');
applyAssignmentUpdates([{id:'a',status:'todo',manual:false,ignored:false}]);
`, c);
assert.equal(vm.runInContext('todoCount()',c),2);
assert.equal(vm.runInContext('state.calendar[0].status',c),'todo');
assert.equal(vm.runInContext('state.calendar[0].manual',c),false);
vm.runInContext(`applyAssignmentUpdates([{id:'a',status:'todo',manual:false,ignored:true}]); applyAssignmentUpdates([{id:'a',status:'todo',manual:false,ignored:false}]);`,c);
assert.equal(vm.runInContext('state.home_due.length',c),1);
assert.equal(vm.runInContext('state.home_due[0].ignored',c),false);
console.log('UI regression: badge, mark/undo, ignore/restore passed.');
vm.runInContext(`state.assignments[0].description='Read <script>alert(1)</script>\\nWrite an essay.';state.assignments[0].attachments=[{name:'Rubric <one>',url:'https://school.example/rubric.pdf?a=1&b=2'}]`,c);
const detail=vm.runInContext('assignmentView("a")',c);
assert(detail.includes('Instructions'));
assert(detail.includes('Files and links'));
assert(detail.includes('&lt;script&gt;'));
assert(!detail.includes('<script>'));
assert(detail.includes('Rubric &lt;one&gt;'));
assert(detail.includes('data-open="https://school.example/rubric.pdf?a=1&amp;b=2"'));
console.log('Assignment details: instructions, resource links and escaped markup passed.');
// A partial snapshot can persist after failures or cancellation; it is not an active crawl.
vm.runInContext(`state.assignments[1].details_available=false;state.partial=true;state.job={busy:false};loading=null;`,c);
let emptyDetails=vm.runInContext('assignmentView("b")',c);
assert(emptyDetails.includes('No instructions were included'));
assert(!emptyDetails.includes('still loading'));
vm.runInContext('state.job.busy=true',c);
assert(vm.runInContext('assignmentView("b")',c).includes('still loading'));
vm.runInContext('state.job.busy=false;state.partial=false;loading={kind:"refresh"}',c);
assert(vm.runInContext('assignmentView("b")',c).includes('still loading'));
vm.runInContext('state.assignments[1].details_available=true',c);
assert(vm.runInContext('assignmentView("b")',c).includes('No instructions were included'));
vm.runInContext('loading=null;state.assignments[1].details_available=false',c);
assert(vm.runInContext('assignmentView("b")',c).includes('No instructions were included'));
console.log('Empty assignment instructions: active loading, finished, partial, cancelled and available details states passed.');
vm.runInContext(`Object.assign(state.assignments[1],{grade_fallback:true,url:'https://school.example/myGrades?course_id=c'});
  state.job.busy=true;`,c);
assert(vm.runInContext('assignmentView("b")',c).includes('Looking for this assignment'));
vm.runInContext('state.job.busy=false',c);
const fallback=vm.runInContext('assignmentView("b")',c);
assert(fallback.includes('Open course grades')&&fallback.includes('could not match this deadline'));
assert(vm.runInContext('assignmentTable([state.assignments[1]])',c).includes('Open course grades'));
vm.runInContext('delete state.assignments[1].grade_fallback; delete state.assignments[1].url',c);
console.log('Unmatched deadlines label the available grade page during and after link checks.');
vm.runInContext(`state.content_health={stats:{incomplete_courses:1},courses:[{name:'Math <3>',failures:[{scope:'folder',path:['Course contents','Unit <script>','Worksheets'],reason:'Access denied',status:403},{scope:'attachments',path:['Course contents','Unit <script>','A.pdf'],reason:'Unavailable',status:500}]}]}`,c);
const health=vm.runInContext('contentHealthView()',c);
assert(health.includes('Course contents / Unit &lt;script&gt; / Worksheets'));
assert(health.includes('Folder listing: Access denied (HTTP 403)'));
assert(health.includes('Attachment links: Unavailable (HTTP 500)'));
assert(!health.includes('<script>'));
vm.runInContext(`state.content_health.courses=[{name:'Saved course',reasons:['Previously saved warning']}]`,c);
assert(vm.runInContext('contentHealthView()',c).includes('Previously saved warning'));
console.log('Contents failures: folder paths, operation, HTTP status, escaped names and legacy warnings passed.');
vm.runInContext(`
state.content_nodes=[{id:'folder',name:'Week 1',course_id:'c',kind:'folder'},{id:'file',name:'Notes.pdf',course_id:'c',parent_id:'folder',kind:'file'}];
contentIndex=null;
`,c);
assert.equal(vm.runInContext('folderNames(state.content_nodes[1]).join(" / ")',c),'Week 1');
assert.equal(vm.runInContext('ensureContentIndex().trails.size',c),1);
vm.runInContext(`state.content_nodes=[{id:'folder',name:'Week 2',course_id:'c',kind:'folder'},{id:'file',name:'Notes.pdf',course_id:'c',parent_id:'folder',kind:'file'}]`,c);
assert.equal(vm.runInContext('folderNames(state.content_nodes[1]).join(" / ")',c),'Week 2');
console.log('UI regression: folder path cache invalidates with content revisions.');

vm.runInContext(`
sizeNode={id:'size-file',name:'Example.pdf',course_id:'c',kind:'file',extension:'pdf',size_label:'3.2 MB',size_title:'3,328,388 bytes',date:'Today',url:'https://school.example/file'};
`,c);
for (const expression of ['explorerRow(nodeToItem(sizeNode),"course:c",true,false)']) {
  const html=vm.runInContext(expression,c);
  assert(html.includes('3.2 MB'));
  assert(html.includes('title="3,328,388 bytes"'));
}
vm.runInContext(`sizeNode.size_label='0 B';sizeNode.size_title='0 bytes'`,c);
assert(vm.runInContext('explorerRow(nodeToItem(sizeNode),"course:c",true,false)',c).includes('0 B'));
console.log('UI regression: file sizes and exact-byte tooltips render in Contents.');

vm.runInContext(`sizeNode.kind='assignment';sizeNode.type_label='Assignment link';`,c);
assert(vm.runInContext('explorerRow(nodeToItem(sizeNode),"course:c",true,false)',c).includes('aria-label="Assignment link"'));
assert(vm.runInContext('explorerRow(nodeToItem(sizeNode),"course:c",true,false)',c).includes('content-type-label'));
vm.runInContext(`state.content_nodes=[sizeNode];contentsSelected=new Set([sizeNode.id]);contentsFolders.clear();`,c);
assert.equal(vm.runInContext('hasDownloadSelection()',c),false);
console.log('UI regression: assignment links have distinct icons and cannot download as files.');

vm.runInContext(`pendingEvent={id:'pending',title:'Review',kind:'other',classification_pending:true,course_id:'c',fill:'#fff',ink:'#000'};`,c);
assert(vm.runInContext('eventChip(pendingEvent,false)',c).includes('Checking type'));
assert(vm.runInContext('assignCard(pendingEvent,false)',c).includes('Checking type'));
console.log('UI regression: unresolved calendar classification is disclosed during loading.');

vm.runInContext(`
state.home_due=[
  {id:'work',title:'Essay',kind:'assignment',course_id:'c'},
  {id:'test',title:'Quiz',kind:'test',course_id:'c'},
  {id:'meeting',title:'Office hours',kind:'other',course_id:'c'},
  pendingEvent,
  {id:'hidden',title:'Excluded course',kind:'other',course_id:'hidden'},
  {id:'done',title:'Finished work',kind:'assignment',finished:true},
  {id:'ignored',title:'Ignored work',kind:'assignment',ignored:true}
];
inActiveFilter=(id)=>id!=='hidden';
`,c);
let home=vm.runInContext('homeView()',c);
const section=(html,id)=>html.match(new RegExp('<section aria-labelledby="'+id+'">([\\s\\S]*?)</section>'))[1];
assert(section(home,'home-assignments').includes('Essay'));
assert(section(home,'home-assignments').includes('Quiz'));
assert(!section(home,'home-assignments').includes('Office hours'));
assert(section(home,'home-events').includes('Office hours'));
assert(!section(home,'home-events').includes('Essay'));
assert(!section(home,'home-events').includes('Review'));
assert(section(home,'home-checking').includes('Review'));
assert(!section(home,'home-checking').includes('data-assign-mark'));
for (const title of ['Excluded course','Finished work','Ignored work']) assert(!home.includes(title));
vm.runInContext('state.home_due=[]',c);
home=vm.runInContext('homeView()',c);
assert(home.includes('No assignments this week.'));
assert(home.includes('No events this week.'));
assert(!home.includes('home-checking'));
console.log('UI regression: dashboard separates coursework, events, and unresolved entries with filters intact.');

vm.runInContext(`
state.courses=[{id:'math',name:'Math'},{id:'english',name:'English'}];
state.custom_filters=[{id:'selected',course_ids:['math']}];state.active_custom_filter='selected';
state.hide_filtered_assignments=false;
state.content_notifications=[
 {id:'a',course_id:'math',course:'Math <1>',title:'Updated <script>',change:'updated',url:'https://school.example/a?x=1&y=2'},
 {id:'b',course_id:'math',course:'Math',title:'Removed worksheet',change:'removed',url:''},
 {id:'c',course_id:'english',course:'English',title:'Hidden new reading',change:'added',url:'https://school.example/c'}
];
`,c);
home=vm.runInContext('homeView()',c);
assert(home.indexOf('id="home-assignments"')<home.indexOf('id="home-notifications"'));
assert(home.indexOf('id="home-notifications"')<home.indexOf('<h3>Grades</h3>'));
let notifications=vm.runInContext('homeNotifications()',c);
assert(notifications.includes('notification-dot')&&!notifications.includes('Notifications (')&&!notifications.includes('Hidden new reading'));
assert(notifications.includes('Updated &lt;script&gt;')&&!notifications.includes('<script>'));
assert(notifications.includes('Math &lt;1&gt;'));
assert.equal((notifications.match(/data-open=/g)||[]).length,1);
assert.equal((notifications.match(/data-notification-contents=/g)||[]).length,2);
assert(notifications.includes('data-notification-contents="b"'),'Removed items also have Open in Contents');
vm.runInContext("state.custom_filters[0].course_ids=[]",c);
assert(!vm.runInContext('homeNotifications()',c).includes('notification-row'));
vm.runInContext("state.active_custom_filter=''",c);
assert.equal(vm.runInContext('visibleNotifications().length',c),3);
vm.runInContext("state.inactivity='1m';state.courses[1].activity=1",c);
assert(!vm.runInContext('homeNotifications()',c).includes('Hidden new reading'));
assert(!vm.runInContext('notificationDot()',c).includes('hidden'));
vm.runInContext('state.content_notifications.forEach(n=>n.acknowledged=true)',c);
assert(vm.runInContext('notificationDot()',c).includes('hidden'));
notifications=vm.runInContext('homeNotifications()',c);
assert(notifications.includes('notification-read')&&notifications.includes('Acknowledged</button>'));
assert.equal((notifications.match(/>Open in Contents<\/button>/g)||[]).length,2);
assert(notifications.includes('Updated &lt;script&gt;')&&notifications.includes('Removed worksheet'));
assert(notifications.includes('id="acknowledge-all" disabled'));
vm.runInContext("state.content_notifications=[];state.inactivity='all'",c);
assert(vm.runInContext('homeNotifications()',c).includes('No content changes'));
console.log('Notifications UI: Home placement, strict course/activity filtering, empty filters, safe links and escaped names passed.');
const compareLines=(before,after)=>vm.runInContext('diffLines(before,after)',Object.assign(c,{before,after}));
const diff=compareLines('First\nRepeat\nOld\nRepeat\nLast','First\nRepeat\nNew\nExtra\nRepeat\nLast');
assert.deepEqual(Array.from(diff,r=>r.type),['same','same','removed','added','added','same','same']);
assert.equal(diff.at(-1).old,5);assert.equal(diff.at(-1).current,6);
assert.deepEqual(Array.from(compareLines('','One\nTwo'),r=>r.type),['added','added']);
assert.deepEqual(Array.from(compareLines('Old',''),r=>r.type),['removed']);
assert.equal(compareLines('a\r\nb','a\nb').every(row=>row.type==='same'),true);
const big=Array.from({length:1800},(_,i)=>String(i));
const largeDiff=compareLines(big.join('\n'),['top',...big.slice(1,-1),'bottom'].join('\n'));
assert.equal(largeDiff.filter(r=>r.type==='same').length,1798);
assert(vm.runInContext("changeDiff('File','<script>&lt;','<img>').includes('&lt;script&gt;&amp;lt;')",c));
assert(vm.runInContext("notificationLog({},null).includes('not saved')",c));
console.log('Notification comparisons preserve repeated and unchanged lines, numbering, additions, removals and literal source text.');

vm.runInContext(`
state.home_due=[
 {id:'past',title:'Past meeting',kind:'other',ts:1},
 {id:'future',title:'Future meeting',kind:'other',ts:Date.now()/1000+100},
 {id:'overdue',title:'Overdue essay',kind:'assignment',ts:1},
 {...pendingEvent,ts:1}
];
`,c);
home=vm.runInContext('homeView()',c);
assert(!home.includes('Past meeting'));
assert(home.includes('Future meeting')&&home.includes('Overdue essay')&&home.includes('Review'));
vm.runInContext(`
route='/home';
clock=1000; Date.now=()=>clock*1000;
eventNode={dataset:{homeEventAt:1001},removed:false,remove(){this.removed=true}};
emptyNode={hidden:true};
document.querySelectorAll=(selector)=>selector==='[data-home-event-at]'&&!eventNode.removed?[eventNode]:[];
document.getElementById=()=>emptyNode;
tickCountdowns();
`,c);
assert.equal(vm.runInContext('eventNode.removed',c),false);
vm.runInContext('clock=1001;tickCountdowns()',c);
assert.equal(vm.runInContext('eventNode.removed',c),true);
assert.equal(vm.runInContext('emptyNode.hidden',c),false);
assert.equal(vm.runInContext('state.home_due.length',c),4);
console.log('UI regression: events disappear at their planned time without deleting calendar data or overdue assignments.');
const meeting = vm.runInContext("assignCard({kind:'other',title:'Meeting',ts:1061,countdown:'Due in 1m'},false)",c);
assert(meeting.includes('data-event="1"') && meeting.includes('In 00:01:00') && !meeting.includes('Due in'));
vm.runInContext(`const eventClock={dataset:{event:'1',due:'1061'},textContent:''};
document.querySelectorAll=s=>s==='.countdown[data-due]'?[eventClock]:[];
clock=1002;tickCountdowns()`,c);
assert.equal(vm.runInContext('eventClock.textContent',c),'In 00:00:59');
assert.equal(vm.runInContext('formatCountdown(1061)',c),'Due in 00:00:59');
assert.equal(vm.runInContext('formatCountdown(1000,true)',c),'00:00:02 ago');

vm.runInContext(`
state={assignment_history:'off',assignments:[
 {id:'a',title:'Zulu',course:'Alpha',course_id:'a',ts:10,when:'10 Jan',status:'submitted',manual:true,url:'https://school.example/work?a=1&b=2'},
 {id:'b',title:'Alpha <one>',course:'Zulu',course_id:'b',ts:20,when:'20 Jan',status:'submitted'},
 {id:'c',title:'Middle',course:'Beta',course_id:'c',ts:0,status:'submitted'},
 {id:'todo',title:'Still to do',course_id:'a',status:'todo'},
 {id:'ignored',title:'Ignored',course_id:'a',status:'submitted',ignored:true},
 {id:'hidden',title:'Filtered',course_id:'hidden',status:'submitted'}
]};
manualMarks.clear();query.assignments='';inActiveFilter=id=>id!=='hidden';
route='/assignments';openFolders.submitted=true;selectMode=true;selectedAssignments=new Set(['a']);pageSize=2;
document.querySelector=()=>({focus(){}});
`,c);
for (const [key,dir,expected] of [
 ['name',1,'b,c,a'],['name',-1,'a,c,b'],['course',1,'a,c,b'],['course',-1,'b,c,a'],['date',1,'a,b,c'],['date',-1,'b,a,c'],
]) {
 vm.runInContext(`assignmentSorts.submitted={key:'${key}',dir:${dir}}`,c);
 assert.equal(vm.runInContext('sortAssignmentRows(state.assignments.slice(0,3)).map(a=>a.id).join(",")',c),expected);
 assert.equal(vm.runInContext('state.assignments.slice(0,3).map(a=>a.id).join(",")',c),'a,b,c');
}
let completed=vm.runInContext('assignmentTable(assignmentItems("submitted"))',c);
assert(completed.includes('Alpha &lt;one&gt;'));
assert(!completed.includes('Still to do')&&!completed.includes('Filtered')&&!completed.includes('Ignored'));
assert(completed.includes('data-assign-select="a" aria-label="Select Zulu" checked'));
assert(completed.includes('data-assign-undo="a"')&&!completed.includes('data-assign-undo="b"'));
assert(completed.includes('data-assign-ignore="b"')&&completed.includes('data-go="/assignments/b"'));
assert(completed.includes('data-open="https://school.example/work?a=1&amp;b=2"'));
assert(completed.indexOf('class="pager"')<completed.indexOf('<table'));
vm.runInContext(`pages.submitted=1`,c);
assert(vm.runInContext('assignmentTable(assignmentItems("submitted"))',c).includes('No date'));
vm.runInContext(`
paintListRoot=()=>{};
const sortTarget={dataset:{assignmentSort:'name',assignmentList:'submitted'},closest:s=>s==='[data-assignment-sort]'?sortTarget:null};
onClick({target:sortTarget});
`,c);
assert.equal(vm.runInContext('pages.submitted',c),0);
assert.equal(vm.runInContext('assignmentSorts.submitted.dir',c),1);
vm.runInContext('onClick({target:sortTarget})',c);
assert.equal(vm.runInContext('assignmentSorts.submitted.dir',c),-1);
vm.runInContext(`query.assignments='Alpha <one>'`,c);
completed=vm.runInContext('assignmentTable(assignmentItems("submitted"))',c);
assert(completed.includes('Alpha &lt;one&gt;')&&!completed.includes('data-go="/assignments/a"'));
console.log('Completed assignments: six sort orders, undated items, escaped rows, actions, selection, filters and top pagination passed.');

vm.runInContext(`
clock=1001;state={assignment_history:'off',assignments:[
 ...[-1,1,48,120,240,0].map((hours,i)=>({id:'todo-'+i,title:'Work '+i,course:'Math',course_id:'a',status:'todo',ts:hours?clock+hours*3600:0})),
 {id:'done',title:'Finished work',course:'Math',course_id:'a',status:'submitted',ts:clock-10}
]};
query.assignments='';pages={};pageSize=100;openFolders.todo=true;openFolders.submitted=true;
`,c);
let lists=vm.runInContext('assignmentFolders("all")',c);
assert.equal((lists.match(/<table /g)||[]).length,2);
assert.equal((lists.match(/class="assignment-undone"/g)||[]).length,6);
assert.equal((lists.match(/class="assignment-done"/g)||[]).length,1);
assert(!lists.includes('data-folder="archived"')&&!lists.includes('<article'));
for(const color of ['#9f1239','#ea580c','#eab308','#22c55e','#2563eb','#94a3b8']) assert(lists.includes('--deadline-color:'+color));
assert(lists.includes('data-assign-mark="todo-0"'));
vm.runInContext(`query.assignments=' Math ';pages['assignments-search']=3;`,c);
lists=vm.runInContext('assignmentFolders("all")',c);
assert.equal((lists.match(/<table /g)||[]).length,1);
assert(!lists.includes('data-folder='));
assert.equal((lists.match(/data-assignment-row=/g)||[]).length,7);
assert(lists.includes('class="assignment-undone" data-assignment-row="todo-0" style="--deadline-color:#9f1239"'));
assert(!lists.includes('class="assignment-done" data-assignment-row="done" style='));
vm.runInContext(`query.assignments='nothing matches'`,c);
assert(vm.runInContext('assignmentFolders("all")',c).includes('No assignments match'));
vm.runInContext(`onInput({target:{id:'list-search',dataset:{key:'assignments'},value:''}})`,c);
assert.equal(vm.runInContext("pages['assignments-search']",c),0);
assert.equal((vm.runInContext('assignmentFolders("all")',c).match(/<table /g)||[]).length,2);
vm.runInContext(`state.assignments[0].status='submitted'`,c);
lists=vm.runInContext('assignmentFolders("all")',c);
assert.equal((lists.match(/class="assignment-undone"/g)||[]).length,5);
assert.equal((lists.match(/class="assignment-done"/g)||[]).length,2);
// Countdown ticks recolor rows when a deadline crosses a band without a reload.
vm.runInContext(`
const deadlineRow={style:{setProperty(key,value){this[key]=value}}};
const deadlineNode={dataset:{due:1002},style:{},textContent:'',closest:s=>s==='.assignment-undone'?deadlineRow:null};
document.querySelectorAll=s=>s==='.countdown[data-due]'?[deadlineNode]:[];
tickCountdowns();
`,c);
assert.equal(vm.runInContext("deadlineRow.style['--deadline-color']",c),'#ea580c');
vm.runInContext('clock=1003;tickCountdowns()',c);
assert.equal(vm.runInContext("deadlineRow.style['--deadline-color']",c),'#9f1239');
console.log('Assignments: two compact lists, combined search, deadline bands, live recoloring, mark-done moves and search page resets passed.');
