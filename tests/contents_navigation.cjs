const fs=require('fs'),vm=require('vm'),assert=require('assert');
const c=vm.createContext({window:{},document:{},location:{hash:''},console,setTimeout,clearTimeout,Date});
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

// Every Contents list uses 100 rows, including expanded tree descendants.
const run=code=>vm.runInContext(code,c);
run(`
state={courses:[{id:'c',name:'Course'}],content_nodes:[
 {id:'folder',course_id:'c',kind:'folder',name:'Folder'},
 ...Array.from({length:201},(_,i)=>({id:'file-'+i,course_id:'c',parent_id:'folder',kind:'file',name:'File '+String(i).padStart(3,'0')}))
]};
contentIndex=null;pageSize=10;pages={};contentsSort={key:'name',dir:1};
contentsExpanded=new Set(['course:c','folder']);contentsPath=['course:c','folder'];
paintContentsRoot=()=>{};
function pageClick(value) {
 const target={dataset:{page:value},closest:s=>s==='[data-page]'?target:null};
 onClick({target});
}
`);
const countRows=html=>(html.match(/class="file-row /g)||[]).length;
let html=run('treeView(state.courses,state.content_nodes)');
assert.equal(countRows(html),100);
assert(html.includes('1–100 of 203'));
assert(html.indexOf('class="pager"')<html.indexOf('class="file-row '));
run(`pageClick('contents-tree:1')`);
html=run('treeView(state.courses,state.content_nodes)');
assert.equal(countRows(html),100);
assert(html.includes('101–200 of 203'));
run(`pageClick('contents-tree:1')`);
assert.equal(countRows(run('treeView(state.courses,state.content_nodes)')),3);
run(`contentsExpanded.clear()`);
assert.equal(countRows(run('treeView(state.courses,state.content_nodes)')),1);
assert.equal(run(`pages['contents-tree']`),0);
run(`revealContent('file-200')`);
assert.equal(run(`pages['contents-tree']`),2);
assert(run('treeView(state.courses,state.content_nodes)').includes('data-row-id="file-200"'));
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
console.log('Contents pagination: 100-row limits, expanded trees, all list modes, final pages, colon keys, Previous/Next and top controls passed.');
