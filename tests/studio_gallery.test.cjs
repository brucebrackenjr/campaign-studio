const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
function context(){
 const c=vm.createContext({C:{id:'autumn'},reviewTab:'compare',selected:[2,4],formats:[1,1],imageMarket:'es-MX',pageNum:2,filter:'missing',lang:'es'});
 vm.runInContext(fs.readFileSync('src/campaign_studio/static/motif/studio-workspace.js','utf8'),c);
 return {c,run:code=>vm.runInContext(code,c)};
}
test('Studio return restores this campaign gallery context without selected product mutation',()=>{
 const h=context();h.run('retainStudioGallery();reviewTab="product";selected[0]=0;formats[0]=0;lang="en";restoreStudioGallery()');
 assert.equal(h.c.reviewTab,'compare');assert.deepEqual([...h.c.selected],[2,4]);assert.deepEqual([...h.c.formats],[1,1]);assert.equal(h.c.lang,'es');assert.equal(h.c.pageNum,2);
});
test('direct product entry in another campaign does not adopt a foreign gallery view',()=>{
 const h=context();h.run('retainStudioGallery();C.id="winter";reviewTab="product";selected=[0,1];lang="en";pageNum=0;filter="all";restoreStudioGallery()');
 assert.equal(h.c.reviewTab,'products');assert.equal(h.c.lang,'en');assert.equal(h.c.pageNum,0);assert.equal(h.c.filter,'all');assert.deepEqual([...h.c.selected],[0,1]);
});

test("gallery reload maps selections by ID and validates market, page, and campaign", () => {
 const {c,run}=context();
 Object.assign(c,{FMT:[{},{},{}],MARKET:{en:"en-US",es:"es-MX"}});
 c.C.products=["a","b","c","d","e"].map(id=>({id}));
 c.C.markets=["en","es"];
 run("const saved=currentStudioGallery(); C.products.reverse(); C.markets=['en']; lang='en'; saved.pageNum=-3; restoreStudioGallery(validatedStudioGallery(saved))");
 assert.deepEqual([...c.selected],[2,0]);
 assert.equal(c.imageMarket,"all");assert.equal(c.lang,"en");assert.equal(c.pageNum,0);
 assert.equal(run("validatedStudioGallery({...saved,campaign:'winter'})"),null);
 assert.equal(run("validatedStudioGallery({...saved,formats:[0,5]})"),null);
});

test("a matching pending rename reopens once and never replays across versions", () => {
 const input={value:"Renamed lanterns"};
 const cache=new Map();
 const scope=vm.createContext({
   sessionStorage:{setItem:(k,v)=>cache.set(k,v),getItem:k=>cache.get(k)??null,removeItem:k=>cache.delete(k)},
   performance:{getEntriesByType:()=>[{type:"reload"}]}, window:{},
   modal:"rename",page:"review",draft:{campaign_id:"test",name:"Original"},version:"same",
   $:selector=>selector==="#rename-name"?input:{content:"workspace"},
   MotifTextLimits:{update(){}},openModal(){scope.modal="rename";},changed:0
 });
 const run=code=>vm.runInContext(code,scope);
 run(fs.readFileSync("src/campaign_studio/static/motif/project.js","utf8"));
 run('projectQueue={isDirty:()=>true,version:()=>version,getSaveState:()=>({})};projectChanged=()=>changed++;rememberPendingRename();modal=""');
 input.value="Original";run("restorePendingRename();restorePendingRename()");
 assert.equal(input.value,"Renamed lanterns");assert.equal(scope.draft.name,"Original");
 assert.equal(scope.changed,1);assert.equal(cache.size,0);
 run('rememberPendingRename();version="newer";modal="";restorePendingRename()');
 assert.equal(scope.modal,"");assert.equal(cache.size,0);
});

test("immediate reload respects both closing and discarding a recovered rename", () => {
 const names = new Map();
 const scope = vm.createContext({
   sessionStorage:{setItem:(k,v)=>names.set(k,v),getItem:k=>names.get(k)??null,removeItem:k=>names.delete(k)},
   performance:{getEntriesByType:()=>[{type:"reload"}]}, window:{},modal:"",page:"campaign",
   draft:{campaign_id:"a",name:"Original"}, $:()=>({content:"workspace"}),
   closeModal(){scope.modal=""}, version:"v1"
 });
 const run=code=>vm.runInContext(code,scope);
 run(fs.readFileSync("src/campaign_studio/static/motif/project.js","utf8"));
 run('projectQueue={isDirty:()=>true,version:()=>version,getSaveState:()=>({}),retainContext(){},authored:()=>({form_drafts:{fields:{rename:{"rename-name":"Proposal"}}}})};projectChanged=()=>{}');
 for(const cancel of [false,true]){
   run('projectBuffers.form_drafts.fields={rename:{"rename-name":"Proposal"}};modal="rename"');
   if(cancel)run('clearProjectTarget()');
   run('modal="";rememberPendingRename();projectBuffers.form_drafts.fields={};');
   if(cancel)run('modal="rename";projectBuffers.form_drafts.fields.rename={"rename-name":"Proposal"}');
   run("restorePendingRename()");
   assert.equal(scope.modal,"");
   assert.equal(run("projectBuffers.form_drafts.fields.rename?.['rename-name']"),cancel?undefined:"Proposal");
   assert.equal(scope.draft.name,"Original");
   assert.equal(names.size,0);
 }
});
