const fs=require('fs'),vm=require('vm'),assert=require('assert');
const c=vm.createContext({window:{},document:{},location:{hash:''},console,setTimeout,clearTimeout,Date});
vm.runInContext(fs.readFileSync('static/app.js','utf8').replace(/boot\(\);/,''),c);
const run=code=>vm.runInContext(code,c);
run(`
state={courses:[],graded:[
{id:'z',title:'Zulu',course:'Alpha',course_id:'a',deadline_ts:20,posted:20,label:'8 / 10',note:'Z feedback'},
{id:'a',title:'Alpha',course:'Zulu',course_id:'z',deadline_ts:10,posted:10,label:'18 / 20',note:'A feedback'},
{id:'u',title:'Undated',course:'Beta',course_id:'b',deadline_ts:0,posted:0,label:'Pass',note:''}
],pending:[]};
state.pending=state.graded.map(g=>({...g,id:'pending-'+g.id,label:'Submitted'}));
inActiveFilter=id=>id!=='hidden';shownCourses=()=>[];
`);
for(const [sort,expected] of [
 ['name-asc','a,u,z'],['name-desc','z,u,a'],
 ['course-asc','z,u,a'],['course-desc','a,u,z'],
 ['deadline-desc','z,a,u'],['deadline-asc','a,z,u'],
 ['posted-desc','z,a,u'],['posted-asc','a,z,u'],
 ['score-asc','z,a,u'],['score-desc','a,z,u'],
 ['feedback-asc','a,z,u'],['feedback-desc','z,a,u']
]){
 run(`gradesSort=${JSON.stringify(sort)}`);
 assert.equal(run('sortGrades(state.graded).map(g=>g.id).join(",")'),expected,sort);
 assert.equal(run('state.graded.map(g=>g.id).join(",")'),'z,a,u');
 const html=run('gradesLists()');
 assert.equal((html.match(/<table /g)||[]).length,1);
 assert.equal((html.match(/class="grade-row"/g)||[]).length,6);
 assert(!html.includes('data-folder=')&&!html.includes('grade-course"'));
 assert.equal((html.match(/data-grade-sort=/g)||[]).length,7);
}
for(const [direction,expected] of [['asc','done,pending'],['desc','pending,done']]){
 run(`gradesSort='status-${direction}'`);
 assert.equal(run(`sortGrades([{id:'pending',grade_status:'Submitted, not graded'},{id:'done',grade_status:'Graded'}]).map(g=>g.id).join(',')`),expected);
}
for(const [grade,expected] of [
 [{label:'0 / 10'},0],[{label:'95 %'},95],[{label:'12 / 10'},120],
 [{label:'8',points_earned:8,points_possible:20},40],[{label:'8'},8],
 [{label:'A'},null],[{label:'8 / 0'},null],[{label:'Submitted',points_earned:5,points_possible:10,grade_status:'Submitted, not graded'},null],
]) assert.equal(run(`gradeSortScore(${JSON.stringify(grade)})`),expected);
run("gradesSort='score-asc'");
assert.equal(run("sortGrades([{id:'b',label:'B'},{id:'zero',label:'0 / 10'},{id:'a',label:'A'}]).map(g=>g.id).join(',')"),'zero,a,b');
run(`state.graded.push({id:'h',title:'Hidden',course_id:'hidden'});query.grades='Alpha';`);
let html=run('gradesLists()');
assert(!html.includes('Undated')&&!html.includes('Hidden'));
assert(html.includes('Alpha')&&html.includes('Zulu'));
run(`query.grades=' Submitted, not graded ';`);
assert.equal((run('gradesLists()').match(/class="grade-row"/g)||[]).length,3);
run(`
query.grades='';pageSize=1;pages.grades=2;gradesSort='name-asc';
route='/grades';listRoot={innerHTML:''};document.getElementById=()=>listRoot;
document.querySelector=()=>({focus(){}});
const target={dataset:{gradeSort:'deadline'},closest:s=>s==='[data-grade-sort]'?target:null};
onClick({target});
`);
assert.equal(run('pages.grades'),0);
assert.equal(run('gradesSort'),'deadline-asc');
html=run('listRoot.innerHTML');
assert.equal((html.match(/class="grade-row"/g)||[]).length,1);
assert(html.indexOf('class="pager"')<html.indexOf('<table'));
run('onClick({target})');assert.equal(run('gradesSort'),'deadline-desc');
run(`pages.grades=3;onInput({target:{id:'list-search',dataset:{key:'grades'},value:'Undated'}})`);
assert.equal(run('pages.grades'),0);
html=run(`gradeCard({id:'grade',course_id:'a',title:'Essay <one>',url:'https://school.example/work?a=1&b=2',note:'Feedback <one>',deadline:'Due 1 Oct',due:'Posted 8 Oct'})`);
assert(html.includes('data-open="https://school.example/work?a=1&amp;b=2"'));
assert(html.includes('data-title="Essay &lt;one&gt;"'));
assert(html.includes('Open in Blackboard')&&html.includes('data-feedback="grade"'));
assert(html.includes('Feedback &lt;one&gt;')&&html.includes('Due 1 Oct')&&html.includes('Posted 8 Oct'));
assert(!html.includes('data-id="grade"'),'Grade IDs must not be interpreted as assignment IDs');
assert(run(`gradeCard({url:'https://school.example/grades',open_label:'Open course grades'})`).includes('Open course grades'));
assert(!run(`gradeCard({title:'No URL'})`).includes('data-open='));
console.log('Grades: one list across courses/statuses, seven bidirectional sorts, numeric score normalization, missing values, search, filters, pagination, feedback and links passed.');
