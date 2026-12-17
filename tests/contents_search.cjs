const fs=require('fs'),vm=require('vm'),assert=require('assert');
const c=vm.createContext({window:{},document:{},location:{hash:''},console,setTimeout,clearTimeout,Date});
for (const script of ['search-synonyms','contents-search']) vm.runInContext(fs.readFileSync('static/'+script+'.js','utf8'),c);
vm.runInContext(fs.readFileSync('static/app.js','utf8').replace(/boot\(\);/,''),c);
vm.runInContext(`
state={courses:[{id:'a',name:'Alpha course'},{id:'z',name:'Zulu course'}],content_nodes:[
{id:'f',name:'Unit 1',course_id:'a',kind:'folder'},
{id:'1',name:'Notes A.pdf',course_id:'a',parent_id:'f',kind:'file',extension:'pdf',date_ts:20,date:'20 Jan',size_label:'2 KB'},
{id:'2',name:'Notes Z.pdf',course_id:'z',kind:'file',extension:'pdf',date_ts:10,date:'10 Jan',size_label:'1 KB'}]};
shownCourses=()=>state.courses;
`,c);
assert.equal(vm.runInContext('contentsSearchControls()',c),'');
assert(!vm.runInContext('contentsView()',c).includes('id="contents-search-here"'));
assert(vm.runInContext('contentsView()',c).includes('aria-label="Clear search"'));
vm.runInContext(`query.contents='Notes';`,c);
assert(vm.runInContext('contentsSearchControls()',c).includes('Only this folder'));
let html=vm.runInContext('contentsSearchView(state.courses,state.content_nodes,query.contents)',c);
const text = html => html.replace(/<\/?mark>/g,'');
assert(text(html).includes('Notes A.pdf')&&text(html).includes('Notes Z.pdf'));
assert(html.includes('<mark>Notes</mark>')&&html.includes('value="relevance" selected'));
assert(html.includes('data-sort="course"')&&html.includes('data-sort="date"'));
vm.runInContext(`contentsCourseMode='include';contentsCourseIds=new Set(['a']);`,c);
html=vm.runInContext('contentsSearchView(state.courses,state.content_nodes,query.contents)',c);
assert(text(html).includes('Notes A.pdf')&&!text(html).includes('Notes Z.pdf'));
vm.runInContext(`contentsCourseMode='exclude';`,c);
html=vm.runInContext('contentsSearchView(state.courses,state.content_nodes,query.contents)',c);
assert(!text(html).includes('Notes A.pdf')&&text(html).includes('Notes Z.pdf'));
vm.runInContext(`contentsCourseMode='include';contentsCourseIds.clear();`,c);
assert(vm.runInContext('contentsSearchView(state.courses,state.content_nodes,query.contents)',c).includes('No contents match'));
vm.runInContext(`contentsCourseMode='all';contentsSearchHere=true;contentsPath=['course:a','f'];`,c);
html=vm.runInContext('contentsSearchView(state.courses,state.content_nodes,query.contents)',c);
assert(text(html).includes('Notes A.pdf')&&!text(html).includes('Notes Z.pdf'));
vm.runInContext(`hits=[{name:'Z',course:'Alpha',kind:'file',node:{date_ts:20}},{name:'A',course:'Zulu',kind:'file',node:{date_ts:10}}];`,c);
for(const [key,dir,expected] of [['course',1,'Z'],['course',-1,'A'],['date',1,'A'],['date',-1,'Z']]){
 vm.runInContext(`contentsSort={key:${JSON.stringify(key)},dir:${dir}}`,c);
 assert.equal(vm.runInContext('sortSearchHits(hits)[0].name',c),expected);
}
vm.runInContext(`
input={value:'Notes',focus:()=>{input.focused=true;}};
document.getElementById=id=>id==='contents-search'?input:null;
paintContentsRoot=()=>{};
clearContentsSearch();
`,c);
assert.equal(vm.runInContext('query.contents',c),'');
assert.equal(vm.runInContext('contentsSearchHere',c),false);
assert.equal(vm.runInContext('contentsPath[1]',c),'f');
assert.equal(vm.runInContext('input.focused',c),true);
console.log('Contents search: conditional controls, clear, include/exclude, folder scope and course/date ordering passed.');

const run=code=>vm.runInContext(code,c);
run(`
state.courses=[{id:'m',name:'IB Mathematics AA HL'},{id:'b',name:'Biology'}];
state.content_nodes=[
  {id:'ia',name:'Internal Assessment',kind:'folder',course_id:'m'},
  {id:'final',name:'Final submissions',parent_id:'ia',kind:'folder',course_id:'m'},
  {id:'paper',name:'Paper.pdf',parent_id:'final',kind:'file',extension:'pdf',course_id:'m'},
  {id:'extra',name:'Rubric',parent_id:'final',kind:'file',course_id:'m'},
  {id:'notes',name:'Class materials.pdf',kind:'file',extension:'pdf',course_id:'m',description:'Algebra exercises'},
  {id:'unrelated',name:'IA Paper.pdf',kind:'file',extension:'pdf',course_id:'b'},
  {id:'unsafe',name:'<img onerror=x> Final Paper.pdf',kind:'file',extension:'pdf',course_id:'b'},
  {id:'chinese',name:'期末考试.docx',kind:'file',extension:'docx',course_id:'b'}
];
contentsCourseMode='all';contentsSearchHere=false;contentsOnlySelected=false;
contentsSort={key:'date',dir:-1};searchSort={key:'relevance',dir:-1};
`);
function search(needle) {
  c.needle=needle;
  html=run('query.contents=needle;contentsBody()');
  return [...html.matchAll(/data-row-id="([^"]+)"/g)].map(m=>m[1]);
}
assert.equal(search('math IA paper')[0],'paper');
assert(html.includes('<mark>Mathematics</mark>')&&html.includes('<mark>Internal Assessment</mark>'));
assert.equal(search('数学 IA 论文')[0],'paper');
assert.equal(search('mathematcis IA papers')[0],'paper');
assert(search('internal assessment').includes('unrelated'));
assert(!search('IA').includes('notes'),'Short aliases must not match inside materials');
assert.deepEqual(search('"final paper"'),['unsafe']);
assert(!html.includes('<img')&&html.includes('&lt;img'));
assert.deepEqual(search('algebra'),['notes']);
assert(html.includes('Matched in description'));
assert.deepEqual(search('exam'),['chinese']);
assert.deepEqual(search('期末考试'),['chinese']);
assert.deepEqual(search('.docx'),['chinese']);
assert.deepEqual(search('"Paper.pdf"'),['paper','unrelated','unsafe']);
assert.deepEqual(search('zznotpresentzz'),[]);
run("contentsOnlySelected=true;contentsSelected=new Set(['paper','unrelated'])");
assert.deepEqual(search('math IA paper'),['paper','unrelated']);
run("contentsCourseMode='exclude';contentsCourseIds=new Set(['m'])");
assert.deepEqual(search('math IA paper'),['unrelated']);
assert(run("WBSearchSynonyms.every(g=>Array.isArray(g)&&g.length>=2&&g.every(s=>typeof s==='string'&&s.trim()))"));
console.log('Relevance: contextual matches, quoted phrases, bilingual synonyms, typos, highlights and selected scopes passed.');
