const fs=require('fs'),vm=require('vm'),assert=require('assert');
const c=vm.createContext({window:{},document:{},location:{hash:''},console,setTimeout,clearTimeout,Date});
for (const script of ['search-synonyms','contents-search']) vm.runInContext(fs.readFileSync('static/'+script+'.js','utf8'),c);
vm.runInContext(fs.readFileSync('static/app.js','utf8').replace(/boot\(\);/,''),c);
vm.runInContext(`state={courses:[{id:'c',name:'Course'}],content_nodes:[{id:'folder',course_id:'c',kind:'folder',name:'Folder'}]};paintPage=()=>{};
contentsOpenFolder(null,'course:c');contentsOpenFolder('course:c','folder');contentsBack();`,c);
assert.equal(vm.runInContext('contentsPath.join(",")',c),'course:c');
vm.runInContext(`contentsBack()`,c);
assert.equal(vm.runInContext('contentsPath.length',c),0);
vm.runInContext(`query.contents='notes';contentsCourseMode='include';contentsCourseIds=new Set(['c']);pages['contents-search']=2;revealContent('folder');contentsBack()`,c);
assert.equal(vm.runInContext('query.contents',c),'notes');
assert.equal(vm.runInContext('pages["contents-search"]',c),2);
assert(vm.runInContext('contentsCourseIds.has("c")',c));
console.log('Contents history: nested folders and search/filter/page restoration passed.');
vm.runInContext(`
route='/contents';state.content_nodes=[{id:'pdf',kind:'file',name:'Practice.pdf',url:'https://school.example/file'}];opened=[];openUrl=(...args)=>opened.push(args);
row={dataset:{rowId:'pdf'}};target={closest:selector=>selector.startsWith('#contents-root')?row:null};
onContentsDoubleClick({target});
`,c);
assert.equal(vm.runInContext('opened.length',c),1);
assert.equal(vm.runInContext('opened[0][2]',c),'pdf');
vm.runInContext(`onContentsDoubleClick({target,shiftKey:true});onContentsDoubleClick({target:{closest:()=>({})}});state.content_nodes[0].kind='folder';onContentsDoubleClick({target});`,c);
assert.equal(vm.runInContext('opened.length',c),1);
console.log('Contents opening: double-click files, ignore controls/modifiers/folders passed.');

// Folder, Columns, search and selected lists all use 100 rows.
const run=code=>vm.runInContext(code,c);
run(`
state={courses:[{id:'c',name:'Course'}],content_nodes:[
 {id:'folder',course_id:'c',kind:'folder',name:'Folder'},
 ...Array.from({length:201},(_,i)=>({id:'file-'+i,course_id:'c',parent_id:'folder',kind:'file',name:'File '+String(i).padStart(3,'0')}))
]};
contentIndex=null;pageSize=10;pages={};contentsSort={key:'name',dir:1};
contentsPath=['course:c','folder'];
paintContentsRoot=()=>{};
function pageClick(value) {
 const target={dataset:{page:value},closest:s=>s==='[data-page]'?target:null};
 onClick({target});
}
`);
const countRows=html=>(html.match(/class="file-row /g)||[]).length;
let html=run('contentsView()');
assert(!html.includes('data-contents-mode="tree"'));
assert(html.includes('data-contents-mode="folder"')&&html.includes('data-contents-mode="columns"'));
run("rememberContentsLocation();contentsHistory.at(-1).mode='tree';contentsBack()");
assert.equal(run('contentsMode'),'folder');
run("contentsPath=['course:c','folder']");
for (const [expression,key,extra] of [
 ['folderView(state.courses,state.content_nodes)','contents-folder:folder',0],
 ['columnsView(state.courses,state.content_nodes)','contents-col:folder',2],
 ["contentsResults(state.content_nodes.slice(1).map(node=>({key:node.id,name:node.name,kind:'file',node})), 'contents-search', '')",'contents-search',0],
 ["contentsResults(state.content_nodes.slice(1).map(node=>({key:node.id,name:node.name,kind:'file',node})), 'contents-selected', '')",'contents-selected',0],
]) {
 run('pages={}');
 html=run(expression);
 assert.equal(countRows(html),100+extra,key);
 assert(html.indexOf('class="pager"')<html.indexOf('data-row-id="file-0"'),key);
 run(`pageClick('${key}:1')`);
 html=run(expression);
 assert.equal(run(`pages['${key}']`),1,key);
 assert(html.includes('101–200 of 201'),key);
 run(`pageClick('${key}:1')`);
 assert.equal(countRows(run(expression)),1+extra,key);
 run(`pageClick('${key}:-1')`);
 assert.equal(countRows(run(expression)),100+extra,key);
}
// An existing selection in a column must not force Next back to its old page.
run(`contentsPath.push('file-0');pages['contents-col:folder']=1;`);
assert(run('columnsView(state.courses,state.content_nodes)').includes('101–200 of 201'));
html=run(`paged('example',[1,2,3,4,5,6,7,8,9,10,11],n=>'<article>'+n+'</article>')`);
assert(html.indexOf('class="pager"')<html.indexOf('<article>'));
console.log('Contents pagination: 100-row limits, legacy Tree fallback, available list modes, final pages, colon keys, Previous/Next and top controls passed.');

run(`
route='/home';query.contents='old search';contentsOnlySelected=true;
state.content_notifications=[
  {id:'late',course_id:'c',item_id:'file-200',change:'updated'},
  {id:'folder-notice',course_id:'c',item_id:'folder',change:'added'},
  {id:'gone',course_id:'c',item_id:'c:gone',change:'removed',folder_ids:['folder','missing']},
  {id:'legacy',course_id:'c',item_id:'c:gone',change:'removed',folder_names:['Folder','Missing']}
];
showToast=()=>{};
`);
for(const mode of ['folder','columns']){
  run(`contentsMode='${mode}';contentsSort.dir=1;openNotificationContents('late')`);
  assert.equal(c.location.hash,'/contents');
  assert.equal(run('contentsPath.join("/")'),'course:c/folder');
  assert.equal(run('pendingContentsFocus'),'file-200');
  assert(run('contentsBody()').includes('data-row-id="file-200"'));
  assert.equal(run('contentsSelected.size'),0);
  run('contentsBack()');
  assert(run("query.contents==='old search' && contentsOnlySelected"));
  run("contentsSort.dir=-1;openNotificationContents('late')");
  assert(run('contentsBody()').includes('data-row-id="file-200"'),'The target follows the current sort order');
  run('contentsBack()');
}
for(const id of ['folder-notice','gone','legacy']){
  run(`openNotificationContents('${id}')`);
  assert.equal(run('contentsPath.join("/")'),'course:c/folder');
  assert.equal(run('pendingContentsFocus'),'');
}
run("state.content_nodes=[...state.content_nodes,{id:'other',course_id:'c',kind:'folder',name:'Folder'}];openNotificationContents('legacy')");
assert.equal(run('contentsPath.join("/")'),'course:c','Ambiguous legacy folder names fall back to the course');
console.log('Notification navigation: folders, deleted items, history and sorted file pages in both views passed.');
