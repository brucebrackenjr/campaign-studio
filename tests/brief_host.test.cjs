// Controlled host boundaries for the shipped Brief adapter, with no provider.
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const {EventEmitter, once} = require('node:events');
function harness() {
  const pending = [], timers = new Map(), saveListeners = new Set(); let next = 1, saveState = null;
  const requests = new EventEmitter();
  async function waitForRequests(count) {
    while (pending.length < count) await once(requests, 'submitted');
  }
  const c = vm.createContext({
    AbortController, structuredClone, TextEncoder, crypto:require('node:crypto').webcrypto,
    setTimeout(fn) { const id=next++; timers.set(id,fn); return id; }, clearTimeout(id) { timers.delete(id); },
    getSaveState:()=>saveState,subscribeSaveState(fn){saveListeners.add(fn);fn(saveState);return()=>saveListeners.delete(fn);},
    operation:null, modal:null, copy:structuredClone, page:'campaign', tab:'brand', lang:'en', productLimit:5,
    currentProduct:0,currentFormat:0, LANG:{en:'English (United States)',es:'Spanish (Mexico)'}, MARKET:{en:'en-US',es:'es-MX'},FMT:[{ratio:'1:1'}],
    C:{products:[{id:'a'}]}, projectBuffers:{form_drafts:{},feedback:{}},
    model:{version:'v1',manifest:{revision_id:'r1'},concept_previews:{},attachment_hints:{}},
    draft:{campaign_id:'292e9e84-eb00-5fdb-87e8-423f5e51fac4', name:'Campaign', audience:'Audience',creative_direction:'Scene',
      brand:{name:'Brand',text_color:'#FFFFFF',palette:['#FFFFFF'],logo_path:'Campaigns/Test-12345678/Assets/Products/logo.png',logo_provenance:{}},copy_provenance:{label:'Source',rights:'Rights'},
      markets:{'en-US':{copy:{message:'English',cta:null}},'es-MX':{copy:{message:'Español',cta:null}}},
      products:[{id:'a',name:'Alpha',description:'A',source:{role:'concept'},framing:{},copy_overrides:{}}]},
    assetURL:ref=>ref ? '/asset':null,markDirty(){},toast(){},$:()=>({focus(){},scrollIntoView(){},content:'csrf'}),
    api:(url,body,options)=>new Promise((resolve,reject)=>{
      pending.push({url,body,options,resolve,reject});
      requests.emit('submitted');
    }),
    wordingCheckPhase:null, paintWordingAvailability(){},
    showCapacity(){},dispatchAction:async()=>{},updateURL(){},render(){},flushCurrentWork:async()=>true,
  });
  const run=code=>vm.runInContext(code,c);
  c.window=c;
  run(readFileSync('src/campaign_studio/static/motif/wording.js','utf8'));
  run(readFileSync('src/campaign_studio/static/motif/brief-flow.js','utf8'));
  run(readFileSync('src/campaign_studio/static/motif/brief-host.js','utf8'));
  run(`briefFacts.campaign='292e9e84-eb00-5fdb-87e8-423f5e51fac4';briefFacts.logos.set(draft.brand.logo_path,{width:200,height:80,type:'PNG'});
    briefHost={owner:'292e9e84-eb00-5fdb-87e8-423f5e51fac4',productId:'a',ratio:'1:1',generation:0,upload:0,dead:false,view:{render(){},showPaletteHint(){},preview(request){return requestBriefPreview(briefHost,request)}}};
    refreshBriefFlow();`);
  return {c,run,pending,timers,waitForRequests,publishSaveState(state){saveState=state;for(const listener of saveListeners)listener(state);},plain:code=>JSON.parse(run('JSON.stringify('+code+')'))};
}
function previewView(h, decode = () => Promise.resolve()) {
  let renders = 0, stage = {}, caption = {};
  h.c.document = {activeElement:null};
  h.c.Image = class { decode() { return decode(this.src); } };
  h.c.root = {
    addEventListener(){}, contains(){return false;}, querySelectorAll(){return [];},
    querySelector(selector){return selector==='[data-bf-preview-stage]'?stage:selector==='[data-bf-preview-caption]'?caption:null;},
    set innerHTML(_value){renders++;stage={innerHTML:''};caption={innerHTML:''};},
  };
  h.run('briefHost.view=MotifBriefFlow.mount(root,{onPreview:request=>requestBriefPreview(briefHost,request)});briefHost.previewSignature=null;refreshBriefFlow()');
  return {renders:()=>renders, stage:()=>stage.innerHTML};
}
async function respondPreview(h, request, extra = {}) {
  const digest = await h.run('briefRequestDigest('+JSON.stringify(request.body)+')');
  request.resolve({request_digest:digest,target:{campaign_id:request.body.brief.campaign_id,
    product_id:request.body.product_id,market:request.body.market,ratio:request.body.ratio},
    status:'ready',kind:'typography',image:{url:'/current-preview'},fitted_outputs:[],...extra});
}

test('Brand preview renders current fields without waiting for or forcing Campaign autosave', async () => {
  const h=harness(), view=previewView(h);
  h.publishSaveState({phase:'dirty'});
  h.c.saveProject=()=>assert.fail('a preview cannot save early');
  h.run("changeBriefField(briefHost,'brandName','Updated Brand');flushBriefPreview(briefHost)");
  await h.waitForRequests(1);
  assert.equal(h.pending[0].body.version,'v1');
  assert.equal(h.pending[0].body.brief.brand.name,'Updated Brand');
  await respondPreview(h,h.pending[0]);await h.run('briefHost.flight');
  assert.equal(h.run('briefHost.vm.preview.phase'),'ready');
  const renders=view.renders();
  h.run("model.version='v2';model.manifest.revision_id='v2';refreshBriefFlow()");
  h.publishSaveState({phase:'saved'});
  assert.equal(view.renders(),renders,'an acknowledgement does not clear decoded pixels');
  assert.equal(h.pending.length,1);assert.equal(h.timers.size,0);
});

test('typing during an active preview coalesces the newest fields and ignores the old response', async () => {
  const h=harness();previewView(h);
  h.c.saveProject=()=>assert.fail('a preview cannot start another save');
  h.run("changeBriefField(briefHost,'message','First');flushBriefPreview(briefHost)");
  await h.waitForRequests(1);
  h.publishSaveState({phase:'saving'});
  h.run("changeBriefField(briefHost,'message','Latest');flushBriefPreview(briefHost);model.version='v3';refreshBriefFlow()");
  await respondPreview(h,h.pending[0]);
  h.publishSaveState({phase:'saved'});
  await h.waitForRequests(2);
  assert.equal(h.pending[1].body.version,'v3');
  assert.equal(h.pending[1].body.brief.markets['en-US'].copy.message,'Latest');
  await respondPreview(h,h.pending[1]);await h.run('briefHost.flight');
  assert.equal(h.run('briefHost.vm.preview.phase'),'ready');assert.equal(h.run('pendingCampaignCopy().length'),1);
});

test('other product source facts during decode update cards without restarting the selected image request', async () => {
  const h=harness();let finishDecode,started;
  h.run("draft.products.push({id:'b',name:'Beta',source:{role:'concept'},framing:{},copy_overrides:{}})");
  const decoding=new Promise(resolve=>started=resolve);
  const view=previewView(h,()=>{started();return new Promise(resolve=>finishDecode=resolve);});
  h.c.viewModel=()=>{};h.run('flushBriefPreview(briefHost)');await h.waitForRequests(1);
  const flight=h.run('briefHost.flight');await respondPreview(h,h.pending[0]);await decoding;
  const generation=h.run('briefHost.generation'),renders=view.renders();
  const facts=h.run("refreshBriefSources('v1',copy(draft))");
  h.pending[1].resolve({version:'v1',value:{campaign_id:h.c.draft.campaign_id},concept_previews:{b:'/restored-source'}});
  await facts;
  assert.equal(h.run('briefHost.generation'),generation);assert.equal(view.renders(),renders);
  finishDecode();await flight;
  assert.equal(h.run('briefHost.vm.preview.phase'),'ready');
  assert.equal(h.run('briefHost.vm.products[1].image'),'/restored-source');
  assert.equal(h.pending.filter(p=>p.url.endsWith('/brief-preview')).length,1);
  assert.equal(h.timers.size,0);
});

test('changed selected imagery or production run invalidates a ready preview', async () => {
  for(const change of ['source','run']) {
    const h=harness();previewView(h);h.c.viewModel=()=>{};
    h.run("model.run={id:'run-1'};refreshBriefFlow();flushBriefPreview(briefHost)");
    await h.waitForRequests(1);await respondPreview(h,h.pending[0]);await h.run('briefHost.flight');
    const generation=h.run('briefHost.generation');
    if(change==='source') {
      const facts=h.run("refreshBriefSources('v1',copy(draft))");
      h.pending[1].resolve({version:'v1',value:{campaign_id:h.c.draft.campaign_id},run:{id:'run-1'},concept_previews:{a:'/new-source'}});
      await facts;
    } else h.run(change==='revision'?"model.manifest.revision_id='r2';refreshBriefFlow()":"model.run.id='run-2';refreshBriefFlow()");
    assert.ok(h.run('briefHost.generation')>generation,change);
    assert.equal(h.run('briefHost.vm.preview.phase'),'pending');
    h.run('flushBriefPreview(briefHost)');
    await h.waitForRequests(change==='source'?3:2);
    await respondPreview(h,h.pending.at(-1),{kind:'composition'});await h.run('briefHost.flight');
    assert.equal(h.pending.filter(p=>p.url.endsWith('/brief-preview')).length,2);
    assert.equal(h.run('briefHost.vm.preview.kind'),'composition');
  }
});

test('selection-only preview changes do not write an already saved campaign', async () => {
  const h=harness();previewView(h);
  h.c.getSaveState=()=>({phase:'saved'});h.c.saveProject=()=>assert.fail('selection must not save');
  await h.run("briefAction(briefHost,'format:9:16')");h.run('flushBriefPreview(briefHost)');
  await h.waitForRequests(1);assert.equal(h.pending[0].body.ratio,'9:16');
  await respondPreview(h,h.pending[0]);await h.run('briefHost.flight');
  assert.equal(h.run('briefHost.vm.preview.phase'),'ready');
});

test('preview never retries a failed autosave and an abandoned response is ignored', async () => {
  for(const phase of ['error','conflict']) {
    const h=harness();previewView(h);h.publishSaveState({phase,problem:{phase}});
    h.c.saveProject=()=>assert.fail('no hidden save retry');
    h.run('flushBriefPreview(briefHost)');await h.waitForRequests(1);
    await respondPreview(h,h.pending[0]);await h.run('briefHost.flight');
    assert.equal(h.pending.length,1);
  }
  const h=harness();previewView(h);h.run('flushBriefPreview(briefHost)');
  await h.waitForRequests(1);const flight=h.run('briefHost.flight');
  h.run('briefHost.dead=true;briefHost.view.destroy()');await respondPreview(h,h.pending[0]);await flight;
  assert.equal(h.run('briefHost.vm.preview.phase'),'pending');
});

test('an own save racing a read permits one new-version preview, never adopts an external version',async()=>{
  const h=harness();previewView(h);h.run('flushBriefPreview(briefHost)');await h.waitForRequests(1);
  h.run("model.version='v2';refreshBriefFlow()");
  h.pending[0].reject(Object.assign(Error('stale'),{status:409,code:'stale_brief'}));await h.waitForRequests(2);
  assert.equal(h.pending[1].body.version,'v2');await respondPreview(h,h.pending[1]);await h.run('briefHost.flight');
  assert.equal(h.run('briefHost.vm.preview.phase'),'ready');
  h.run("changeBriefField(briefHost,'message','Changed');flushBriefPreview(briefHost)");await h.waitForRequests(3);
  h.pending[2].reject(Object.assign(Error('stale elsewhere'),{status:409,code:'stale_brief'}));await h.run('briefHost.flight');
  assert.equal(h.pending.length,3);assert.equal(h.run('briefHost.vm.preview.phase'),'failed');
});

test('a preview PNG or layer expired by our autosave refreshes once without clearing current pixels',async()=>{
  for(const expired of ['image','layer']) {
    const h=harness();let failDecode,started;
    const decoding=new Promise(resolve=>started=resolve);
    const view=previewView(h,url=>url===(expired==='image'?'/old-image':'/old-base')
      ?(started(),new Promise((_resolve,reject)=>failDecode=reject)):Promise.resolve());
    h.run('flushBriefPreview(briefHost)');await h.waitForRequests(1);
    const flight=h.run('briefHost.flight');
    await respondPreview(h,h.pending[0],{image:{url:'/old-image'},layers:{base_url:'/old-base',text_blocks:{}}});
    await decoding;
    const stage=h.c.root.querySelector('[data-bf-preview-stage]');
    stage.innerHTML='current recolored pixels';stage.firstElementChild={tagName:'CANVAS'};
    const renders=view.renders();
    h.run("model.version='v2';refreshBriefFlow()");
    assert.equal(h.pending.length,1,'a normal acknowledgement does not duplicate the request');
    failDecode(Error('404 after own autosave'));await h.waitForRequests(2);
    assert.equal(h.pending[1].body.version,'v2');
    assert.equal(view.stage(),'current recolored pixels');assert.equal(view.renders(),renders);
    await respondPreview(h,h.pending[1],{image:{url:'/new-image'}});await flight;
    assert.equal(h.run('briefHost.vm.preview.phase'),'ready');assert.equal(h.pending.length,2);
    assert.match(view.stage(),/new-image/);assert.equal(h.timers.size,0);
  }
});

test('a failed image decode without our own newer save remains actionable and does not retry',async()=>{
  const h=harness(),view=previewView(h,()=>Promise.reject(Error('image unavailable')));
  h.run('flushBriefPreview(briefHost)');await h.waitForRequests(1);
  await respondPreview(h,h.pending[0]);await h.run('briefHost.flight');
  assert.equal(h.pending.length,1);assert.equal(h.run('briefHost.vm.preview.phase'),'failed');
  assert.match(view.stage(),/Retry preview/);
});

test('a late expired image cannot retry or replace a newer edit, target, or abandoned component',async()=>{
  for(const change of ['edit','target','leave']) {
    const h=harness();let failDecode,started;
    h.run("draft.products.push({id:'b',name:'Beta',source:{role:'concept'},framing:{},copy_overrides:{}})");
    const decoding=new Promise(resolve=>started=resolve);
    previewView(h,url=>url==='/old-image'?(started(),new Promise((_resolve,reject)=>failDecode=reject)):Promise.resolve());
    h.run('flushBriefPreview(briefHost)');await h.waitForRequests(1);
    const flight=h.run('briefHost.flight');await respondPreview(h,h.pending[0],{image:{url:'/old-image'}});await decoding;
    h.run("model.version='v2';refreshBriefFlow()");
    if(change==='edit') h.run("changeBriefField(briefHost,'message','Newest wording');flushBriefPreview(briefHost)");
    if(change==='target') h.run("changeBriefField(briefHost,'previewProduct','b');flushBriefPreview(briefHost)");
    if(change==='leave') h.run('briefHost.dead=true;briefHost.view.destroy()');
    failDecode(Error('obsolete image'));await flight;
    if(change==='leave'){assert.equal(h.pending.length,1);continue;}
    await h.waitForRequests(2);
    assert.equal(h.pending.length,2,'the second request belongs to the new edit, not the expired one');
    if(change==='edit') assert.equal(h.pending[1].body.brief.markets['en-US'].copy.message,'Newest wording');
    if(change==='target') assert.equal(h.pending[1].body.product_id,'b');
    await respondPreview(h,h.pending[1]);await h.run('briefHost.flight');
    assert.equal(h.run('briefHost.vm.preview.phase'),'ready');assert.equal(h.pending.length,2);
  }
});

test('invalid raw input remains untouched and retry still requests a fresh checked preview', async () => {
  const h=harness();previewView(h);h.c.getSaveState=()=>({phase:'dirty',validationMessage:'Shorten the audience.'});
  h.c.saveProject=()=>assert.fail('invalid authored values must not be submitted');
  h.run("changeBriefField(briefHost,'defaultColor','BROKEN');flushBriefPreview(briefHost)");
  assert.equal(h.pending.length,0);assert.equal(h.run('draft.brand.text_color'),'BROKEN');
  h.run("changeBriefField(briefHost,'defaultColor','#FFFFFF');flushBriefPreview(briefHost)");
  await h.waitForRequests(1);h.pending[0].reject(new Error('Preview failed'));
  await h.run('briefHost.flight');assert.equal(h.run('briefHost.vm.preview.phase'),'failed');
  await h.run("briefAction(briefHost,'retry-preview')");h.run('flushBriefPreview(briefHost)');
  await h.waitForRequests(2);await respondPreview(h,h.pending[1]);await h.run('briefHost.flight');
  assert.equal(h.run('briefHost.vm.preview.phase'),'ready');
});

test('coalescing preserves exact response digest and target checks', async () => {
  for(const field of ['digest','campaign_id','product_id','market','ratio']) {
    const h=harness();previewView(h);h.run('flushBriefPreview(briefHost)');await h.waitForRequests(1);
    const request=h.pending[0],target={campaign_id:h.c.draft.campaign_id,product_id:'a',market:'en-US',ratio:'1:1'};
    if(field!=='digest')target[field]='different';
    await respondPreview(h,request,field==='digest'?{request_digest:'wrong'}:{target});
    await h.run('briefHost.flight');assert.equal(h.run('briefHost.vm.preview.phase'),'failed',field);
  }
});

test('custom color notice follows the selected image even when its explicit color matches the default', async () => {
  const h=harness();h.run("draft.products[0].framing={'en-US':{'1:1':{text_placements:{message:{color:'#FFFFFF'}}}}};draft.products.push({id:'b',name:'Beta',source:{role:'concept'},framing:{},copy_overrides:{}});refreshBriefFlow()");
  assert.equal(h.run('briefHost.vm.customPreviewColors'),true);
  await h.run("briefAction(briefHost,'format:9:16')");assert.equal(h.run('briefHost.vm.customPreviewColors'),false);
  await h.run("briefAction(briefHost,'format:1:1');briefAction(briefHost,'language:es-MX')");assert.equal(h.run('briefHost.vm.customPreviewColors'),false);
  await h.run("briefAction(briefHost,'language:en-US');changeBriefField(briefHost,'previewProduct','b')");assert.equal(h.run('briefHost.vm.customPreviewColors'),false);
  h.run("changeBriefField(briefHost,'previewProduct','a')");assert.equal(h.run('briefHost.vm.customPreviewColors'),true);
});

test('using the campaign default clears only selected image colors and retains its other text settings', async () => {
  const h=harness();let dirty=0;h.c.markDirty=()=>dirty++;
  h.run(`draft.products[0].framing={'en-US':{'1:1':{text_placements:{message:{color:'#FFFFFF',left:.2,font:'barlow'},cta:{color:'#FFFFFF',top:.7,size:30}}},'9:16':{text_placements:{message:{color:'#FFFFFF',left:.3}}}},'es-MX':{'1:1':{text_placements:{cta:{color:'#FFFFFF',top:.4}}}}};
    draft.products.push({id:'b',name:'Beta',source:{role:'concept'},framing:{'en-US':{'1:1':{text_placements:{message:{color:'#FFFFFF'}}}}},copy_overrides:{}});refreshBriefFlow()`);
  const expected=h.plain('draft');
  expected.products[0].framing['en-US']['1:1'].text_placements.message.color=null;
  expected.products[0].framing['en-US']['1:1'].text_placements.cta.color=null;
  await h.run("briefAction(briefHost,'use-preview-default')");
  assert.deepEqual(h.plain('draft'),expected);assert.equal(dirty,1);
  assert.equal(h.run('briefHost.vm.customPreviewColors'),false);
});
test('Brand controls cannot add edits or color-reset intent while images are updating', async () => {
  const h=harness();
  h.run("draft.products[0].framing={'en-US':{'1:1':{text_placements:{message:{color:'#112233'}}}}}; brandUpdating=true; refreshBriefFlow()");
  const before=h.plain('draft');
  h.c.markDirty=()=>assert.fail('must not add work during the accepted image update');
  h.run("changeBriefField(briefHost,'defaultColor','#112233')");
  await h.run("briefAction(briefHost,'use-preview-default')");
  await h.run("briefAction(briefHost,'remove-logo')");
  assert.deepEqual(h.plain('draft'),before);
  assert.equal(h.run('projectBuffers.form_drafts.brand_color_defaults'),undefined);
  h.run('brandUpdating=false');
  h.c.markDirty=()=>{};
  await h.run("briefAction(briefHost,'use-preview-default')");
  assert.equal(h.run("draft.products[0].framing['en-US']['1:1'].text_placements.message.color"),null);
});
test('raw default is preserved without silently expanding palette; explicit use normalizes and deduplicates',async()=>{
  const h=harness();
  h.run("changeBriefField(briefHost,'defaultColor',' 61177c ',{commit:false})");
  assert.equal(h.run('draft.brand.text_color'),' 61177c ');
  assert.deepEqual(h.plain('draft.brand.palette'),['#FFFFFF']);
  assert.equal(h.run('briefHost.vm.preview.phase'),'invalid');
  await h.run("briefAction(briefHost,'add-default')");
  assert.equal(h.run('draft.brand.text_color'),'#61177C');
  assert.deepEqual(h.plain('draft.brand.palette'),['#FFFFFF','#61177C']);
  h.run("changeBriefField(briefHost,'palette-1','ffffff',{commit:true})");
  assert.deepEqual(h.plain('draft.brand.palette'),['#FFFFFF']);
  assert.equal(h.run('briefHost.vm.preview.phase'),'invalid');
});
test('Brand default color saves directly and palette errors retain a clear remedy', async()=>{
  const h=harness();
  h.run("changeBriefField(briefHost,'defaultColor','611')");
  assert.ok(h.run('briefBrandColorProblem()'));
  h.run("changeBriefField(briefHost,'defaultColor','61177c')");
  assert.match(h.run('briefBrandColorProblem()'),/palette/);
  const html=h.run('MotifBriefFlow.renderBrief(briefViewModel(briefHost))');
  assert.doesNotMatch(html,/data-bf-action="(?:update-images|use-default)"/);
  assert.match(html,/bf-color-choice/);
  assert.match(html,/Add to palette/);
  await h.run("briefAction(briefHost,'restore-default')");
  assert.equal(h.run('briefBrandColorProblem()'),'');
  h.run("changeBriefField(briefHost,'defaultColor','#FFFFFF')");
  assert.equal(h.run('briefBrandColorProblem()'),'');
  assert.equal(h.run('draft.brand.text_color'),'#FFFFFF');
});

test('Campaign can continue to Production with zero products and unfinished values without preparing a plan',async()=>{
  const h=harness(), actions=[];
  h.c.dispatchAction=async action=>actions.push(action.action);
  h.run("draft.products=[];draft.brand.text_color='BROKEN';refreshBriefFlow()");
  await h.run("briefAction(briefHost,'production')");
  assert.deepEqual(actions,['nav:production']);
  assert.equal(h.pending.length,0);
  assert.equal(h.run('draft.brand.text_color'),'BROKEN');
  const html=h.run("MotifBriefFlow.renderBrief({...briefHost.vm,tab:'copy'})");
  assert.match(html,/bf-tab-products/);
  assert.match(html,/Next: Production/);
});
test('independent language raw values survive mount and only explicit same-language edits resolve duplicates',()=>{
  const h=harness();
  h.run(`projectBuffers.form_drafts.fields={'brief/brand/en':{'brand-name':'BLAH','text-color':'#61177c','brand-palette':'#FFFFFF,#CBCBCB,#ffffff'},'brief/brand/es':{'brand-name':'HOLD','text-color':'#61177c','brand-palette':'ffffff,cbcbcb'}};refreshBriefFlow()`);
  const before=h.plain('projectBuffers.form_drafts');
  assert.equal(h.run('briefHost.vm.brandName'),'BLAH');
  assert.equal(h.run('briefHost.vm.defaultDraft'),'#61177c');
  assert.deepEqual(h.plain('projectBuffers.form_drafts'),before);
  h.run("changeBriefField(briefHost,'brandName','Current English',{commit:false})");
  assert.deepEqual(h.plain("projectBuffers.form_drafts.fields['brief/brand/es']"),before.fields['brief/brand/es']);
  h.run("lang='es';refreshBriefFlow()"); assert.equal(h.run('briefHost.vm.brandName'),'HOLD');
});
test('palette changes preserve custom text colors across other products and languages and give a named remedy',async()=>{
  const h=harness();
  h.run(`draft.brand.palette.push('#61177C');draft.products.push({id:'b',name:'Beta',source:{role:'concept'},framing:{'es-MX':{'9:16':{text_placements:{cta:{color:'#61177C'}}}}}});refreshBriefFlow()`);
  await h.run("briefAction(briefHost,'remove-color:1')");
  assert.deepEqual(h.plain('draft.brand.palette'),['#FFFFFF','#61177C']);
  assert.match(h.run('briefHost.vm.paletteMessage'),/Beta.*Spanish \(Mexico\).*9:16/);
  assert.equal(h.run('briefHost.vm.paletteAction.action'),'open-studio');
  assert.equal(h.run('briefHost.paletteTarget.product'),'b');
  h.run("changeBriefField(briefHost,'palette-1','112233',{commit:true})");
  assert.equal(h.run("draft.products[1].framing['es-MX']['9:16'].text_placements.cta.color"),'#61177C');
  assert.equal(h.run('briefHost.vm.preview.phase'),'invalid');
  assert.equal(h.run('briefHost.vm.paletteAction.action'),'restore-used-color');
});
test('component rerender blur does not become a second edit or recursive render',()=>{
  const h=harness(); let renders=0;
  h.c.rerender=()=>{renders++;h.run("changeBriefField(briefHost,'defaultColor','BROKEN',{commit:true})")};
  h.run("briefHost.view.render=rerender;draft.audience='Changed audience';refreshBriefFlow()");
  assert.equal(renders,1);assert.equal(h.run('draft.brand.text_color'),'#FFFFFF');
});
test('acknowledged Brief refresh replaces only authoritative concept facts and updates current cards', async () => {
  const h = harness(); let views = 0;
  h.c.viewModel = () => views++;
  h.run("model.concept_previews={a:'/old-master'};model.run={id:'run'}");
  const before = h.plain('draft');
  const refreshing = h.run("refreshBriefSources('v1', copy(draft))");
  assert.equal(h.pending[0].url, '/api/motif/campaigns/292e9e84-eb00-5fdb-87e8-423f5e51fac4?after_edit=true');
  h.pending[0].resolve({version:'v1',value:{campaign_id:'292e9e84-eb00-5fdb-87e8-423f5e51fac4'},run:{id:'run'},concept_previews:{}});
  await refreshing;
  assert.deepEqual(h.plain('model.concept_previews'), {});
  assert.equal(h.run('briefHost.vm.products[0].image'), null);
  assert.deepEqual(h.plain('draft'), before);
  const restored = h.run("refreshBriefSources('v1', copy(draft))");
  h.pending[1].resolve({version:'v1',value:{campaign_id:'292e9e84-eb00-5fdb-87e8-423f5e51fac4'},run:{id:'run'},concept_previews:{a:'/restored-master'}});
  await restored;
  assert.equal(h.run('briefHost.vm.products[0].image'), '/restored-master');
  assert.equal(views, 2);
});
test('concept refresh refuses newer typing, save versions, owners, run identities, and failed reads', async () => {
  const early = harness();
  early.run("globalThis.acknowledgedBrief=copy(draft);draft.audience='Typed before acknowledgement'");
  await early.run("refreshBriefSources('v1', acknowledgedBrief)");
  assert.equal(early.pending.length, 0, 'an old Save receipt cannot verify newer raw inputs');
  for (const kind of ['typing','version','owner','response-version','run','failure']) {
    const h = harness(); h.c.viewModel = () => assert.fail('stale result changed the view');
    h.run("model.concept_previews={a:'/kept-master'};model.run={id:'run'}");
    const refreshing = h.run("refreshBriefSources('v1', copy(draft))");
    if (kind === 'typing') h.run("draft.audience='Newer unsaved audience'");
    if (kind === 'version') h.run("model.version='v2'");
    if (kind === 'owner') h.run("draft={...draft,campaign_id:'3c073361-c0a3-55d6-b62d-a2ca9ce2ba87'};model={...model}");
    if (kind === 'failure') h.pending[0].reject(new Error('Read failed'));
    else h.pending[0].resolve({version:kind === 'response-version'?'other-tab':'v1',
      value:{campaign_id:'292e9e84-eb00-5fdb-87e8-423f5e51fac4'},run:{id:kind === 'run'?'new-run':'run'},concept_previews:{}});
    await refreshing;
    assert.equal(h.run('model.concept_previews.a'), '/kept-master', kind);
    assert.equal(h.pending.length, 1, 'no automatic write or read retry');
    if (kind === 'typing') assert.equal(h.run('draft.audience'), 'Newer unsaved audience');
  }
});
test('acknowledged source refresh updates Production in place without resetting its coverage or scroll', async () => {
  const h = harness(); let refreshed = 0;
  h.c.viewModel = () => {};
  h.c.render = () => assert.fail('source refresh rebuilt the workspace');
  h.c.refreshProductionStatus = () => refreshed++;
  h.run("page='production';model.run={id:'run'}");
  const refreshing = h.run("refreshBriefSources('v1', copy(draft))");
  h.pending[0].resolve({version:'v1',value:{campaign_id:h.c.draft.campaign_id},run:{id:'run'},concept_previews:{a:'/current'}});
  await refreshing;
  assert.equal(refreshed, 1);
  assert.equal(h.run('model.concept_previews.a'), '/current');
});
test('preview queue coalesces rapid typing and rejects stale request identity',async()=>{
  const h=harness();
  h.run('flushBriefPreview(briefHost)');
  await h.waitForRequests(1);
  assert.equal(h.pending.length,1);
  for(const word of ['First','Second','Latest']) h.run(`changeBriefField(briefHost,'message',${JSON.stringify(word)},{commit:false});flushBriefPreview(briefHost)`);
  assert.equal(h.pending.length,1);
  h.pending[0].resolve({}); // Superseded before target/digest consumption.
  await assert.rejects(h.run('briefHost.flight'));
  await h.waitForRequests(2);
  assert.equal(h.pending.length,2);
  assert.equal(h.pending[1].body.brief.markets['en-US'].copy.message,'Latest');
  const request=h.pending[1];
  const digest=await h.run('briefRequestDigest('+JSON.stringify(request.body)+')');
  request.resolve({request_digest:digest,target:{campaign_id:'292e9e84-eb00-5fdb-87e8-423f5e51fac4',product_id:'a',market:'en-US',ratio:'1:1'},status:'ready',kind:'typography',image:{url:'/preview'},fitted_outputs:[]});
  await h.run('briefHost.flight');
});

test('producer action drains the owned preview and overtakes queued background work', async () => {
  const h = harness();
  h.run('flushBriefPreview(briefHost)');
  await h.waitForRequests(1);
  assert.equal(h.pending.length,1);
  h.run("changeBriefField(briefHost,'message','Latest',{commit:false});flushBriefPreview(briefHost)");
  const action = h.run("withBriefPreviewPaused(()=>api('/plan',{}))");
  h.run("changeBriefField(briefHost,'message','Still typing',{commit:false});flushBriefPreview(briefHost)");
  assert.equal(h.pending.length,1,'no producer request until the owned render settles');
  h.pending[0].resolve({});
  await h.waitForRequests(2);
  assert.deepEqual(h.pending.map(p=>p.url),['/api/motif/campaigns/292e9e84-eb00-5fdb-87e8-423f5e51fac4/brief-preview','/plan']);
  assert.equal(h.run('briefPreviewPaused()'),true);
  h.run('refreshBriefFlow();flushBriefPreview(briefHost)');
  assert.equal(h.pending.length,2,'background preview stays paused for the producer action');
  h.pending[1].resolve({ok:true});
  assert.equal((await action).ok,true);
  assert.equal(h.run('briefPreviewPaused()'),false);
  assert.equal(h.run("briefHost.vm.copy['en-US'].message"),'Still typing');
});

test('a held campaign action does not suppress another campaign preview or release its active pause',async()=>{
  const h=harness();
  const a=h.run("withBriefPreviewPaused(()=>api('/plan-A',{}))");
  assert.equal(h.run('briefPreviewPaused()'),true);
  h.run("draft.campaign_id='62220994-1d32-5713-80d2-ac0b6ff0baf3';briefHost.owner=draft.campaign_id;refreshBriefFlow();flushBriefPreview(briefHost)");
  await h.waitForRequests(2);
  assert.equal(h.run('briefPreviewPaused()'),false);
  const preview=h.pending[1];assert.match(preview.url,/62220994-1d32-5713-80d2-ac0b6ff0baf3\/brief-preview$/);
  const digest=await h.run('briefRequestDigest('+JSON.stringify(preview.body)+')');
  preview.resolve({request_digest:digest,target:{campaign_id:h.c.draft.campaign_id,product_id:'a',market:'en-US',ratio:'1:1'},status:'ready',kind:'typography',image:{url:'/preview-B'},fitted_outputs:[]});
  await h.run('briefHost.flight');
  const b=h.run("withBriefPreviewPaused(()=>api('/plan-B',{}))");
  const bUpload=h.run("withBriefPreviewPaused(()=>api('/upload-B',{}))");
  h.pending[0].resolve({ok:true});await a;
  assert.equal(h.run('briefPreviewPaused()'),true,'A cannot release B');
  h.run('refreshBriefFlow();flushBriefPreview(briefHost)');assert.equal(h.pending.length,4);
  h.pending[2].resolve({ok:true});await b;
  assert.equal(h.run('briefPreviewPaused()'),true,'same-campaign upload still owns its pause');
  h.pending[3].resolve({ok:true});await bUpload;
  assert.equal(h.run('briefPreviewPaused()'),false);
  assert.equal(h.run('briefPreviewActions.size'),0);
});

test('preview failure does not retry the action or hide genuine concurrent-operation refusal', async () => {
  const h = harness();
  h.run('flushBriefPreview(briefHost)');
  await h.waitForRequests(1);
  const action = h.run("withBriefPreviewPaused(()=>api('/plan',{}))");
  h.pending[0].reject(new Error('Controlled preview failure'));
  await h.waitForRequests(2);
  h.pending[1].reject(Object.assign(new Error('Other operation is active'),{status:409,code:'busy'}));
  await assert.rejects(action,/Other operation is active/);
  assert.equal(h.pending.length,2);
  assert.equal(h.run('briefPreviewPaused()'),false);
});

test('a logo selected before navigation never uploads after its old preview drains', async () => {
  const h = harness();
  h.run('flushBriefPreview(briefHost)');
  await h.waitForRequests(1);
  const action = h.run("attachBriefLogo(briefHost,{name:'logo.jpg',type:'image/jpeg'})");
  h.run("briefHost.dead=true;draft.campaign_id='62220994-1d32-5713-80d2-ac0b6ff0baf3'");
  h.pending[0].resolve({});
  await action;
  assert.equal(h.pending.length,1);
  assert.equal(h.run('draft.brand.logo_path'),'Campaigns/Test-12345678/Assets/Products/logo.png');
});

test('Brand logo rejection uses the existing image dialog and preserves prior artwork and raw fields', async () => {
  const h = harness(), failures = [];
  h.c.imageInputFailure = (error,file,logo,owner)=>failures.push({error,file,logo,owner});
  h.run("changeBriefField(briefHost,'defaultColor','.ddd',{commit:false})");
  const before = h.plain('draft');
  const action = h.run("attachBriefLogo(briefHost,{name:'large.png',type:'image/png',size:4096})");
  const error = {message:'Choose an image up to 40 megapixels.',input_image:{kind:'pixel_count',width:7000,height:6000}};
  h.pending[0].reject(error); await action;
  assert.equal(failures.length,1);
  assert.equal(failures[0].error,error);
  assert.equal(failures[0].logo,true);
  assert.equal(failures[0].owner,h.c.draft);
  assert.equal(h.run('briefHost.logoMessage'),'');
  assert.deepEqual(h.plain('draft'),before);
});
test('late logo upload cannot assign to a closed or newer owner; JPEG bytes are sent to authoritative role validation',async()=>{
  const h=harness();
  const first=h.run("attachBriefLogo(briefHost,{name:'logo.jpg',type:'image/jpeg'})");
  assert.equal(h.pending[0].options.headers['X-Image-Role'],'logo');
  h.run('briefHost.dead=true');
  h.pending[0].resolve({reference:'Campaigns/Test-12345678/Assets/Products/new.jpg',provenance:{label:'New'}});
  await first;assert.equal(h.run('draft.brand.logo_path'),'Campaigns/Test-12345678/Assets/Products/logo.png');
  h.run('briefHost.dead=false');
  const second=h.run("attachBriefLogo(briefHost,{name:'logo.jpg',type:'image/jpeg'})");
  h.pending[1].resolve({reference:'Campaigns/Test-12345678/Assets/Products/accepted.jpg',type:'JPEG',width:10,height:20,opaque:true,provenance:{label:'User-supplied logo',rights:'Not provided',synthetic:false}});
  await second;
  assert.equal(h.run('draft.brand.logo_path'),'Campaigns/Test-12345678/Assets/Products/accepted.jpg');
  assert.equal(h.run('draft.brand.logo_provenance.rights'),'Not provided');
});

test('format actions preserve the full colon-delimited ratio', async () => {
  const h=harness();
  for(const ratio of ['1:1','9:16','16:9']) {
    await h.run(`briefAction(briefHost,${JSON.stringify('format:'+ratio)})`);
    assert.equal(h.run('briefHost.ratio'),ratio);
    assert.equal(h.run('briefHost.vm.ratio'),ratio);
  }
});

test('missing Campaign images open the existing product editor and attachment hints clear after upload', async () => {
  const h = harness();
  h.run(`model.attachment_hints.a='requested-photo.jpg';
    draft.products[0].source={role:'finished_scene',path:''};refreshBriefFlow()`);
  assert.equal(h.run('briefHost.vm.products[0].attachmentHint'),'requested-photo.jpg');
  const missing=h.run("MotifBriefFlow.renderBrief({...briefHost.vm,tab:'products'})");
  assert.match(missing,/Attach requested-photo.jpg/);
  assert.match(missing,/Edit product/);assert.doesNotMatch(missing,/Inspect source/);
  assert.doesNotMatch(missing,/bf-chip|Supplied scene/);
  assert.equal(h.run("'sourceLabel' in briefHost.vm.products[0]"),false);
  assert.equal(h.run('draft.products[0].source.role'),'finished_scene');
  assert.match(missing, /class="bf-add-image" data-bf-action="edit-product:a" aria-label="Add image for Alpha"/);
  const actions=[];h.c.dispatchAction=async action=>actions.push(action.action);
  await h.run("briefAction(briefHost,'edit-product:a')");assert.deepEqual(actions,['product:a']);
  h.run('operation={active:true};refreshBriefFlow()');
  const busy=h.run("MotifBriefFlow.renderBrief({...briefHost.vm,tab:'products'})");
  assert.match(busy,/aria-label="Add image for Alpha" disabled/);
  h.run('operation=null');
  h.run("draft.products[0].source.path='Campaigns/Test-12345678/Assets/Products/attached.jpg';refreshBriefFlow()");
  const attached=h.run("MotifBriefFlow.renderBrief({...briefHost.vm,tab:'products'})");
  assert.match(attached,/class="bf-product-photo-button" data-bf-action="edit-product:a"/);
  assert.match(attached,/aria-label="Edit product – Alpha"/);
  assert.match(attached,/aria-label="Inspect source – Alpha"/);
  await h.run("briefAction(briefHost,'source:a')");
  assert.equal(actions.at(-1),'productSource:a');
  assert.equal(h.run('briefHost.vm.products[0].attachmentHint'),null);
  assert.equal(h.run('model.attachment_hints.a'),'requested-photo.jpg');
  h.run("draft.products[0].source={role:'concept'};refreshBriefFlow()");
  assert.equal(h.run('briefHost.vm.products[0].attachmentHint'),null);
  assert.equal(h.run('draft.products[0].source.role'),'concept');
  const generated=h.run("MotifBriefFlow.renderBrief({...briefHost.vm,tab:'products'})");
  assert.match(generated,/Image will be generated\./);
  assert.doesNotMatch(generated,/Add image|Inspect source/);
  h.run("draft.products[0].source={role:'prepared_product',path:'Campaigns/Test-12345678/Assets/Products/cutout.png'};refreshBriefFlow()");
  const prepared=h.run("MotifBriefFlow.renderBrief({...briefHost.vm,tab:'products'})");
  assert.doesNotMatch(prepared,/Product stays intact|bf-chip|bf-add-image/);
  assert.equal(h.run("'sourceDetail' in briefHost.vm.products[0]"),false);
  assert.match(prepared,/<img src="\/asset" alt="Alpha source">/);
  assert.equal(h.run('draft.products[0].source.role'),'prepared_product');
});

test('used-color remedy opens the captured text target without changing raw work', async () => {
  const h = harness(), opened = [];
  Object.assign(h.c, { selected:[0], formats:[0], reviewTab:'overview', modal:null,
    textEditor:null, paintText(){}, openModal(kind){
      h.c.modal=kind; h.c.textEditor={selected:'message'};
      opened.push({kind,product:h.c.currentProduct,format:h.c.currentFormat,language:h.c.lang});
    }});
  h.run(`draft.brand.palette.push('#61177C');draft.products.push({id:'b',name:'Beta',source:{role:'concept'},
    framing:{'es-MX':{'1:1':{text_placements:{cta:{color:'#61177C'}}}}}});
    changeBriefField(briefHost,'audience','  Unfinished audience  ',{commit:false});refreshBriefFlow()`);
  await h.run("briefAction(briefHost,'remove-color:1')");
  const before = h.plain('({draft, buffers:projectBuffers})');
  await h.run("briefAction(briefHost,'open-studio')");
  assert.deepEqual(opened,[{kind:'text',product:1,format:0,language:'es'}]);
  assert.equal(h.run('textEditor.selected'),'cta');
  assert.deepEqual(h.plain('({draft, buffers:projectBuffers})'),before);
});

test('Campaign product dialogs capture the exact return button even when a click leaves focus on the page', () => {
  const h = harness(), events = {}, order = [];
  h.c.AbortController = AbortController;
  h.c.root = { addEventListener(name, handler) { events[name] = handler; } };
  h.c.onAction = action => order.push(action);
  h.run('MotifBriefFlow.mount(root,{onAction})');
  for (const action of ['edit-product:two', 'source:two', 'add-product', 'make-default:1']) {
    const button = {
      dataset: {bfAction: action},
      focus(options) { assert.equal(options.preventScroll, true); order.push('focus'); },
    };
    events.click({target: {closest: () => button}, preventDefault() {}, stopPropagation() {}});
  }
  assert.deepEqual(order, ['focus', 'edit-product:two', 'focus', 'source:two', 'focus', 'add-product', 'make-default:1']);
});

test('color blur preserves an explicit action until click, while ordinary blur still commits', async () => {
  const h = harness(), events = {}, commits = [];
  h.c.AbortController = AbortController;
  h.c.root = {
    addEventListener(name, handler) { events[name] = handler; },
    contains(element) { return element?.inside === true; },
  };
  h.c.onField = (field,value,options) => {
    commits.push({field,value,options});
    h.run(`changeBriefField(briefHost,${JSON.stringify(field)},${JSON.stringify(value)},${JSON.stringify(options)})`);
  };
  h.c.onAction = action => h.run(`briefAction(briefHost,${JSON.stringify(action)})`);
  h.run('MotifBriefFlow.mount(root,{onField,onAction})');
  const input = {value:'61177c',dataset:{bfField:'defaultColor'},matches:()=>true};
  const action = {inside:true,disabled:false,dataset:{bfAction:'add-default'}};
  action.closest = () => action;
  const event = {target:input,relatedTarget:action,stopPropagation(){},preventDefault(){}};
  h.run("changeBriefField(briefHost,'defaultColor','61177c',{commit:false})");
  events.focusout(event);
  assert.equal(commits.length,0, 'focus transfer must not replace the pending action node');
  assert.equal(h.run('draft.brand.text_color'),'61177c', 'focusing an action is not accepting it');
  events.click({...event,target:action});
  assert.equal(h.run('draft.brand.text_color'),'#61177C');
  assert.deepEqual(h.plain('draft.brand.palette'),['#FFFFFF','#61177C']);
  events.focusout({...event,relatedTarget:null,target:{...input,value:'ffffff',dataset:{bfField:'palette-1'}}});
  assert.equal(commits.length,1);
  assert.deepEqual(h.plain('draft.brand.palette'),['#FFFFFF'], 'ordinary blur normalizes and deduplicates');
  events.focusout({...event,relatedTarget:null,target:{...input,value:'.ddd'}});
  assert.equal(h.run('draft.brand.text_color'),'.ddd', 'invalid raw input remains exact');
});

test('nonfocusable pointer actions survive blur without accepting on pointer-down or cancellation', () => {
  const h=harness(), events={}, pointerEvents={}, commits=[];
  h.c.AbortController=AbortController;
  h.c.root={
    ownerDocument:{addEventListener(name,handler){pointerEvents[name]=handler;}},
    addEventListener(name,handler){events[name]=handler;},
    contains(element){return element?.inside===true;},
  };
  h.c.onField=(field,value,options)=>{
    commits.push({field,value,options});
    h.run(`changeBriefField(briefHost,${JSON.stringify(field)},${JSON.stringify(value)},${JSON.stringify(options)})`);
  };
  h.c.onAction=action=>h.run(`briefAction(briefHost,${JSON.stringify(action)})`);
  h.run('MotifBriefFlow.mount(root,{onField,onAction})');
  const input={inside:true,value:'334455',dataset:{bfField:'defaultColor'},matches:()=>true,closest:()=>null};
  const action={inside:true,disabled:false,dataset:{bfAction:'add-default'}};
  action.closest=()=>action;
  const pointer={target:action,button:0,isPrimary:true};
  const blur={target:input,relatedTarget:null,stopPropagation(){}};
  h.run("changeBriefField(briefHost,'defaultColor','334455',{commit:false})");
  pointerEvents.pointerdown?.(pointer);
  events.focusout(blur);
  assert.equal(commits.length,0,'null relatedTarget must not replace the intended pointer action');
  assert.equal(h.run('draft.brand.text_color'),'334455');
  assert.deepEqual(h.plain('draft.brand.palette'),['#FFFFFF'],'pointer-down is not acceptance');
  pointerEvents.pointerup?.(pointer);
  events.click({...pointer,preventDefault(){},stopPropagation(){}});
  assert.equal(h.run('draft.brand.text_color'),'#334455');
  assert.deepEqual(h.plain('draft.brand.palette'),['#FFFFFF','#334455']);

  h.run("changeBriefField(briefHost,'defaultColor','778899',{commit:false})");
  input.value='778899';
  pointerEvents.pointerdown?.(pointer);events.focusout(blur);pointerEvents.pointercancel?.(pointer);
  assert.equal(h.run('draft.brand.text_color'),'778899','canceled pointer retains raw draft');
  assert.deepEqual(h.plain('draft.brand.palette'),['#FFFFFF','#334455'],'canceled pointer accepts nothing');
  events.focusout(blur);
  assert.equal(commits.length,1,'canceled pointer cannot suppress a later ordinary blur');

  pointerEvents.pointerdown?.(pointer);
  pointerEvents.pointerup?.({target:{closest:()=>null}});
  events.focusout(blur);
  assert.equal(commits.length,2,'release outside clears pointer intent');
  pointerEvents.pointerdown?.(pointer);
  pointerEvents.pointerdown?.({target:{closest:()=>null},button:0,isPrimary:true});
  events.focusout(blur);
  assert.equal(commits.length,3,'non-action pointer clears stale intent before ordinary blur');
  pointerEvents.pointerdown?.(pointer);
  events.keydown({target:input,key:'Tab'});
  events.focusout(blur);
  assert.equal(commits.length,4,'keyboard activity cannot inherit pointer intent');
});

test('color normalization keeps the unchanged incoming control through its synchronous rerender', () => {
  const h=harness(), events={}, kept=[];
  h.c.AbortController=AbortController;
  h.c.CSS={escape:String};h.c.document={activeElement:{inside:false}};
  const source={inside:true,dataset:{bfField:'defaultColor'},value:'abcdef',matches:()=>true};
  const destination={inside:true,dataset:{bfField:'brandName'},value:'Brand',tagName:'INPUT',type:'text',checked:false,matches:selector=>!selector.includes('checkbox')};
  destination.closest=selector=>selector.includes(',')?destination:null;
  const replacement={...destination,replaceWith(node){kept.push(node);}};
  h.c.root={
    addEventListener(name,handler){events[name]=handler;},
    contains(element){return element?.inside===true;},
    querySelectorAll(){return [];},querySelector(){return replacement;},
    set innerHTML(_html){
      // A real replacement emits another blur while the host render guard is held.
      events.focusout({target:source,relatedTarget:null,stopPropagation(){}});
    },
  };
  h.c.onField=(field,value,options)=>h.run(`changeBriefField(briefHost,${JSON.stringify(field)},${JSON.stringify(value)},${JSON.stringify(options)})`);
  h.run('briefHost.view=MotifBriefFlow.mount(root,{onField})');
  events.focusout({target:source,relatedTarget:destination,stopPropagation(){}});
  assert.equal(h.run('draft.brand.text_color'),'#ABCDEF');
  assert.deepEqual(h.plain('draft.brand.palette'),['#FFFFFF'],'blur normalizes without accepting a new palette color');
  assert.deepEqual(kept,[destination],'native focus and caret continue on the same input node');
  source.value='fedcba';
  events.pointerdown({target:destination,button:0,isPrimary:true});
  events.focusout({target:source,relatedTarget:null,stopPropagation(){}});
  assert.deepEqual(kept,[destination,destination],'the explicit pointer target also covers missing relatedTarget');
  source.value='abcdef';
  replacement.value='A different field after normalization';
  events.focusout({target:source,relatedTarget:destination,stopPropagation(){}});
  assert.equal(kept.length,2,'do not preserve a node that would overwrite changed field contents');
});

test('owned native file selection survives rerender, while cancellation and retired owners cannot upload', () => {
  for (const outcome of ['selected','cancelled','superseded','same-node-new-selection','destroyed']) {
    const h=harness(), events={}, files=[];
    const input=()=>({listeners:new Map(),value:'',files:[{name:'chosen.png'}],click(){},
      addEventListener(name,fn){this.listeners.set(name,fn);},
      removeEventListener(name,fn){if(this.listeners.get(name)===fn)this.listeners.delete(name);}});
    let current=input();
    h.c.AbortController=AbortController;
    h.c.document={activeElement:null};
    h.c.root={addEventListener(name,fn){events[name]=fn;},contains(){return false;},
      querySelector(){return current;},querySelectorAll(){return [];},
      set innerHTML(_value){current=input();}};
    h.c.onFile=file=>files.push(file);
    const view=h.run('MotifBriefFlow.mount(root,{onFile})');
    const click={target:{closest:()=>({dataset:{bfAction:'upload-logo'}})},preventDefault(){},stopPropagation(){}};
    events.click(click);
    const chosen=current, completion=chosen.listeners.get('change');
    if(outcome!=='same-node-new-selection') {
      view.render(h.run('briefHost.vm'));
      assert.notEqual(current,chosen,'the active chooser input was detached by a real component render');
    }
    if(outcome==='cancelled') chosen.listeners.get('cancel')({type:'cancel',stopPropagation(){}});
    if(['superseded','same-node-new-selection'].includes(outcome)) events.click(click);
    if(outcome==='destroyed') view.destroy();
    completion({type:'change',stopPropagation(){}});
    completion({type:'change',stopPropagation(){}});
    assert.equal(files.length,outcome==='selected'?1:0);
    if(outcome==='same-node-new-selection') assert.notEqual(chosen.listeners.get('change'),completion,'the new chooser owns its distinct callback');
    else assert.equal(chosen.listeners.size,0,'old callbacks are released after completion or ownership change');
  }
});

test('Campaign market selects keep current raw fields and switch through the existing market action', async () => {
  const h=harness();let captured=0;
  h.c.captureProject=()=>{captured++;assert.equal(h.run('lang'),'en');};
  h.run("changeBriefField(briefHost,'defaultColor','#12',{commit:false})");
  const before=h.plain('projectBuffers.form_drafts');
  await h.run("changeBriefField(briefHost,'market','es-MX',{commit:true})");
  assert.equal(captured,1);assert.equal(h.run('lang'),'es');
  assert.deepEqual(h.plain('projectBuffers.form_drafts'),before);
  for(const tab of ['brand','copy']) {
    const html=h.run(`MotifBriefFlow.renderBrief({...briefHost.vm,tab:'${tab}'})`);
    assert.equal((html.match(/<select data-bf-field="market">/g)||[]).length,1);
    assert.match(html,/<option value="es-MX" selected>Spanish \(Mexico\)/);
    assert.match(html,/<option value="en-US" >English \(United States\)/);
    assert.doesNotMatch(html,/bf-languages|bf-preview-language|data-bf-action="language:/);
  }
  await h.run("changeBriefField(briefHost,'market','de-DE',{commit:true})");
  assert.equal(h.run('lang'),'es');assert.equal(captured,1);
  const products=h.run("MotifBriefFlow.renderBrief({...briefHost.vm,tab:'products'})");
  assert.match(products,/class="pr-cap">1 of 5 products/);
  assert.match(products,/data-bf-action="add-product"/);
});

test('Brand and Copy preview the selected product without requiring a logo', () => {
  const h = harness();
  for (const section of ['brand', 'copy']) {
    h.run(`tab='${section}';draft.brand.logo_path=null;draft.products[0].source={role:'finished_scene',path:'Campaigns/Test-12345678/Assets/Products/lantern.png'};refreshBriefFlow()`);
    assert.equal(h.run('briefHost.vm.preview.phase'), 'pending');
    assert.equal(h.run('briefHost.vm.products[0].image'), '/asset');
    assert.equal(h.run('briefHost.vm.logo'), null);
  }
  h.run("changeBriefField(briefHost,'defaultColor','#zz',{commit:false})");
  assert.equal(h.run('briefHost.vm.preview.phase'), 'invalid');
  assert.match(h.run('MotifBriefFlow.previewStage(briefHost.vm.preview)'), /six-digit default color/);
});

test('pending Brand upload disables Production and cancellation rejects its late result', async () => {
  const h = harness(), original = h.run('draft.brand.logo_path');
  const task = h.run("attachBriefLogo(briefHost,{name:'replacement.png',type:'image/png'})");
  assert.equal(h.run('briefLogoUploadPending()'),true);
  const html = h.run("MotifBriefFlow.renderBrief({...briefHost.vm,tab:'brand'})");
  assert.match(html,/data-bf-action="production" disabled/);
  assert.match(html,/Cancel upload/);
  await h.run("briefAction(briefHost,'cancel-logo-upload')");
  assert.equal(h.run('briefLogoUploadPending()'),false);
  assert.equal(h.pending[0].options.signal.aborted,true);
  h.pending[0].resolve({reference:'late.png',provenance:{}});
  await task;
  assert.equal(h.run('draft.brand.logo_path'),original);
});

test('Brand upload failure and timeout release navigation while preserving the selected logo', async () => {
  for (const timeout of [false,true]) {
    const h = harness(), original = h.run('draft.brand.logo_path'), failures=[];
    h.c.imageInputFailure = error=>failures.push(error);
    const task = h.run("attachBriefLogo(briefHost,{name:'replacement.png',type:'image/png'})");
    if (timeout) h.timers.get(h.run('briefHost.logoUpload.timer'))();
    h.pending[0].reject(new Error('Upload refused'));
    await task;
    assert.equal(h.run('briefLogoUploadPending()'),false);
    assert.equal(h.run('draft.brand.logo_path'),original);
    assert.equal(h.run('briefHost.logoUpload'),null);
    if (timeout) assert.match(h.run('briefHost.logoMessage'),/took too long/);
    else assert.equal(failures.length,1);
  }
});

test('accepted Brand upload restores Production and marks the replacement as authored work', async () => {
  const h=harness();let dirty=0;h.c.markDirty=()=>dirty++;
  const task=h.run("attachBriefLogo(briefHost,{name:'replacement.png',type:'image/png'})");
  h.pending[0].resolve({reference:'Campaigns/Test-12345678/Assets/Brand/new.png',provenance:{label:'Uploaded'}});
  await task;
  assert.equal(h.run('briefLogoUploadPending()'),false);
  assert.equal(h.run('draft.brand.logo_path'),'Campaigns/Test-12345678/Assets/Brand/new.png');
  assert.equal(dirty,1);
  assert.doesNotMatch(h.run("MotifBriefFlow.renderBrief({...briefHost.vm,tab:'brand'})"),/data-bf-action="production" disabled/);
});

test('logo is optional and removing artwork leaves product settings intact', async () => {
  const h=harness();
  const original=h.run("JSON.stringify(draft.products[0])");
  h.run("draft.brand.require_logo=true;lang='es';refreshBriefFlow()");
  assert.doesNotMatch(h.run("MotifBriefFlow.renderBrief({...briefHost.vm,tab:'brand'})"),/data-bf-field="requireLogo"/);
  await h.run("briefAction(briefHost,'remove-logo')");
  assert.equal(h.run("draft.brand.logo_path"),'');
  assert.equal(h.run("JSON.stringify(draft.products[0])"),original);
  assert.equal(h.run("draft.brand.logo_provenance.label"),'Not provided');
});

test('a new product photo is visible before the first headline is written',()=>{
  const h=harness();
  h.run("draft.brand.logo_path='';draft.products[0].source={role:'finished_scene',path:'Campaigns/Test-12345678/Assets/Products/new.png'};draft.markets['en-US'].copy.message='';refreshBriefFlow()");
  assert.equal(h.run("briefHost.vm.preview.phase"),"source");
  assert.match(h.run("MotifBriefFlow.renderBrief({...briefHost.vm,tab:'brand'})"), /Product photo<\/strong>/);
  assert.match(h.run("MotifBriefFlow.previewStage(briefHost.vm.preview)"), /<img src="\/asset"/);
  h.run("changeBriefField(briefHost,'message','New headline',{commit:true})");
  assert.equal(h.run("briefHost.vm.preview.phase"),"pending");
});

test('Campaign copy confirmation replaces only its field and language',async()=>{
 for(const [language,field] of [['en','message'],['en','cta'],['es','message'],['es','cta']]) {
  const h=harness();h.c.lang=language;h.c.tab='copy';
  h.c.draft.products.push({...structuredClone(h.c.draft.products[0]),id:'b'});
  for(const product of h.c.draft.products)product.copy_overrides={'en-US':{message:'Own headline',cta:'Own CTA'},'es-MX':{message:'Propio',cta:'Propia'}};
  const original=structuredClone(h.c.draft), market=h.c.MARKET[language], value=original.markets[market].copy[field]||'';
  h.run('refreshBriefFlow()');assert.deepEqual(h.c.draft,original);
  h.c.field=field;h.c.originalValue=value;
  h.run('changeBriefField(briefHost,field,"New shared wording")');
  assert.deepEqual(h.c.draft,original,'typing cannot overwrite customized wording before confirmation');
  h.c.openModal=kind=>h.c.modal=kind;h.c.closeModal=()=>h.c.modal=null;
  const review=h.run('confirmCampaignCopyChanges()');
  assert.equal(h.c.modal,'campaign-copy-confirm');
  h.run('finishCampaignCopy(true)');await review;
  const expected=structuredClone(original);expected.markets[market].copy[field]='New shared wording';for(const product of expected.products)delete product.copy_overrides[market][field];
  assert.deepEqual(h.c.draft,expected);
 }
});

test('Cancel and safe autosave capture preserve custom copy and unrelated pending form changes',async()=>{
 const h=harness();h.c.tab='copy';
 h.c.draft.products[0].copy_overrides={'en-US':{message:'Own headline',cta:'Own CTA'}};
 h.c.projectBuffers.form_drafts.fields={'brief/copy/en':{'copy-headline':'English','copy-cta':'Original CTA'},'brief/brand/es':{'text-color':'#12'}};
 const original=structuredClone(h.c.draft),before=structuredClone(h.c.projectBuffers.form_drafts);
 h.run('changeBriefField(briefHost,"message","New headline");changeBriefField(briefHost,"cta","New CTA");changeBriefField(briefHost,"audience","New audience")');
 h.c.captured={brief:structuredClone(h.c.draft),form_drafts:structuredClone(h.c.projectBuffers.form_drafts)};
 h.run('safeCampaignCopyCapture(captured)');
 assert.deepEqual(h.c.captured.form_drafts.fields['brief/copy/en']['copy-headline'],before.fields['brief/copy/en']['copy-headline']);
 assert.equal(h.c.captured.brief.audience,'New audience');
 h.c.openModal=kind=>h.c.modal=kind;h.c.closeModal=()=>h.c.modal=null;
 const review=h.run('confirmCampaignCopyChanges()');h.run('finishCampaignCopy(false)');await Promise.resolve();
 assert.equal(h.run('campaignCopyDecision.change.field'),'cta');h.run('finishCampaignCopy(true)');await review;
 assert.equal(h.c.draft.markets['en-US'].copy.message,original.markets['en-US'].copy.message);
 assert.equal(h.c.draft.products[0].copy_overrides['en-US'].message,'Own headline');
 assert.equal(h.c.draft.markets['en-US'].copy.cta,'New CTA');
 assert.equal(h.c.draft.products[0].copy_overrides['en-US'].cta,undefined);
 assert.equal(h.c.draft.audience,'New audience');
 assert.equal(h.c.projectBuffers.form_drafts.fields['brief/brand/es']['text-color'],'#12');
});

test('an override identical to shared wording does not require a replacement confirmation',async()=>{
 const h=harness();h.c.draft.products[0].copy_overrides={'en-US':{message:'English',cta:'Keep CTA'}};
 h.run('changeBriefField(briefHost,"message","New shared headline")');
 h.c.closeModal=()=>{};h.c.openModal=()=>assert.fail('No confirmation for equal wording');
 await h.run('confirmCampaignCopyChanges()');
 assert.equal(h.run('pendingCampaignCopy().length'),0);
 assert.equal(h.c.draft.markets['en-US'].copy.message,'New shared headline');
 assert.equal(h.c.draft.products[0].copy_overrides['en-US'].message,undefined);
 assert.equal(h.c.draft.products[0].copy_overrides['en-US'].cta,'Keep CTA');
});

test('the pending navigation busy guard still allows the exact replacement dialog to be answered',async()=>{
 const source=readFileSync('src/campaign_studio/static/motif/actions.js','utf8');
 const dispatch=source.slice(source.indexOf('async function dispatchAction('),source.indexOf('document.addEventListener("click", event => {',source.indexOf('async function dispatchAction(')));
 for(const action of ['confirmCampaignCopy','cancelCampaignCopy','close']) {
  const answers=[],context=vm.createContext({localDialog:false,draft:null,modal:'campaign-copy-confirm',busy:true,finishCampaignCopy:choice=>answers.push(choice)});
  vm.runInContext(dispatch,context);await context.dispatchAction({action});
  assert.deepEqual(answers,[action==='confirmCampaignCopy']);assert.equal(context.busy,true,'the waiting navigation retains its own guard');
 }
});

test('matching the proposed wording does not ask to overwrite unchanged custom text',async()=>{
 const h=harness();h.c.tab='copy';h.c.draft.products[0].copy_overrides={'en-US':{message:'Matches new'}};
 h.c.openModal=()=>assert.fail('no differing custom wording remains');h.c.closeModal=()=>assert.fail('no dialog was opened');
 h.run('changeBriefField(briefHost,"message","Matches new")');await h.run('confirmCampaignCopyChanges()');
 assert.equal(h.c.draft.markets['en-US'].copy.message,'Matches new');assert.equal(h.run('pendingCampaignCopy().length'),0);
});


test('editing then reverting Campaign wording preserves custom wording without a confirmation',async()=>{
 for(const field of ['message','cta']) {
  const h=harness();h.c.tab='copy';h.c.field=field;
  h.c.draft.products[0].copy_overrides={'en-US':{message:'Own headline',cta:'Own CTA'}};
  const original=structuredClone(h.c.draft);h.c.originalValue=original.markets['en-US'].copy[field]||'';
  h.c.openModal=()=>{throw Error('Reverted wording should not need a decision')};
  h.run('changeBriefField(briefHost,field,"Temporary");changeBriefField(briefHost,field,originalValue)');
  await h.run('confirmCampaignCopyChanges()');
  assert.deepEqual(h.c.draft,original);assert.equal(h.run('pendingCampaignCopy().length'),0);
 }
});


test('a confirmed Campaign replacement waits for its own save receipt before retrying an expired preview',async()=>{
 const h=harness(),view=previewView(h);
 h.c.tab='copy';h.c.draft.products[0].copy_overrides={'en-US':{message:'Private headline'}};
 h.c.openModal=kind=>h.c.modal=kind;h.c.closeModal=()=>h.c.modal=null;
 h.run('changeBriefField(briefHost,"message","Campaign replacement")');
 let review=h.run('confirmCampaignCopyChanges()');h.run('finishCampaignCopy(false)');await review;
 h.run('changeBriefField(briefHost,"message","Campaign replacement")');
 review=h.run('confirmCampaignCopyChanges()');h.run('finishCampaignCopy(true)');await review;
 h.run('flushBriefPreview(briefHost)');await h.waitForRequests(1);
 h.publishSaveState({phase:'saving'});
 const flight=h.run('briefHost.flight');
 h.pending[0].reject(Object.assign(Error('The brief changed'),{status:409,code:'stale_brief'}));
 await new Promise(resolve=>setImmediate(resolve));
 assert.notEqual(h.run('briefHost.vm.preview.phase'),'failed','own-save race must not show Preview unavailable');
 h.run("model.version='v2';refreshBriefFlow()");h.publishSaveState({phase:'saved'});
 await h.waitForRequests(2);assert.equal(h.pending[1].body.version,'v2');
 assert.equal(h.pending[1].body.brief.markets['en-US'].copy.message,'Campaign replacement');
 assert.equal(h.pending[1].body.brief.products[0].copy_overrides['en-US'].message,undefined);
 await respondPreview(h,h.pending[1]);await flight;
 assert.equal(h.run('briefHost.vm.preview.phase'),'ready');assert.doesNotMatch(view.stage(),/Preview unavailable/);
});

test('an expired preview waits for a pending save failure without adopting an external version',async()=>{
 for(const phase of ['conflict','error']) {
  const h=harness();previewView(h);
  h.run('flushBriefPreview(briefHost)');await h.waitForRequests(1);
  h.publishSaveState({phase:'saving'});
  const flight=h.run('briefHost.flight');
  h.pending[0].reject(Object.assign(Error('The brief changed'),{status:409,code:'stale_brief'}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.pending.length,1);
  h.publishSaveState({phase,problem:{phase,message:'Save could not be accepted'}});await flight;
  assert.equal(h.run('model.version'),'v1');assert.equal(h.pending.length,1);
  assert.equal(h.run('briefHost.vm.preview.phase'),'failed');
 }
});

test('prohibited Campaign wording previews and saves after the same custom-copy confirmation', async()=>{
 for(const field of ['message','cta']) for(const replace of [false,true]) {
  const h=harness();h.c.tab='copy';
  h.c.draft.markets['en-US'].phrase_rules=[{phrase:'guaranteed'}];
  h.c.draft.products[0].copy_overrides={'en-US':{[field]:'My custom wording'}};
  const before=structuredClone(h.c.draft);
  h.c.openModal=kind=>h.c.modal=kind;h.c.closeModal=()=>h.c.modal=null;
  h.run(`changeBriefField(briefHost,'${field}','This is GUARANTEED')`);
  assert.equal(h.run(`currentBriefValue().markets['en-US'].copy.${field}`),'This is GUARANTEED');
  assert.equal(h.run(`briefHost.vm.copyErrors.${field}.length`),1);
  assert.deepEqual(h.c.draft,before,'custom wording is protected until the decision');
  const confirmation=h.run('confirmCampaignCopyChanges()');
  assert.equal(h.c.modal,'campaign-copy-confirm');
  h.run(`finishCampaignCopy(${replace})`);await confirmation;
  assert.equal(h.c.draft.markets['en-US'].copy[field],replace?'This is GUARANTEED':before.markets['en-US'].copy[field]);
  assert.equal(h.c.draft.products[0].copy_overrides['en-US'][field],replace?undefined:'My custom wording');
  assert.equal(h.run(`briefHost.vm.copyErrors.${field}.length`),replace?1:0);
 }
});

test('partial prohibited-word corrections update the saved headline or CTA and its preview together',async()=>{
 for(const field of ['message','cta']) {
  const h=harness();h.c.tab='copy';
  h.c.draft.markets['en-US'].phrase_rules=[{phrase:'stay'},{phrase:'longer'}];
  h.c.openModal=()=>assert.fail('No customized wording to replace');
  for(const [value,terms] of [['Stay a little longer.',['stay','longer']],['a little longer.',['longer']],['a little. ',[]]]) {
   h.c.value=value;h.c.field=field;
   h.run('changeBriefField(briefHost,field,value)');
   assert.equal(h.run(`currentBriefValue().markets['en-US'].copy.${field}`),value);
   await h.run('confirmCampaignCopyChanges()');
   assert.equal(h.c.draft.markets['en-US'].copy[field],value);
   assert.deepEqual(h.plain(`MotifWording.matchingTerms(draft.markets['en-US'].copy.${field},draft.markets['en-US'].phrase_rules)`),terms);
   assert.equal(h.run(`briefHost.vm.copyErrors.${field}.length`),terms.length);
   assert.equal(h.run(`currentBriefValue().markets['en-US'].copy.${field}`),value);
  }
 }
});

test('typing a prohibited phrase saves the latest text rather than an earlier prefix',async()=>{
 const h=harness();h.c.tab='copy';h.c.draft.markets['en-US'].phrase_rules=[{phrase:'guaranteed'}];
 for(const value of ['g','guaran','guarantee','guaranteed'])h.run(`changeBriefField(briefHost,'message',${JSON.stringify(value)})`);
 await h.run('confirmCampaignCopyChanges()');
 assert.equal(h.c.draft.markets['en-US'].copy.message,'guaranteed');
 assert.equal(h.run("currentBriefValue().markets['en-US'].copy.message"),'guaranteed');
 assert.equal(h.run("briefHost.vm.copyErrors.message.length"),1);
});

test('restored invalid form and newly added rules keep applied copy distinct and correctable',async()=>{
 const h=harness();h.c.tab='copy';h.c.draft.markets['en-US'].phrase_rules=[{phrase:'guaranteed'}];
 h.c.projectBuffers.form_drafts.fields={'brief/copy/en':{'copy-headline':'guaranteed'}};
 h.run('refreshBriefFlow()');
 assert.equal(h.run("briefHost.vm.copy['en-US'].message"),'guaranteed');
 assert.equal(h.run("currentBriefValue().markets['en-US'].copy.message"),'English');
 h.c.closeModal=()=>{};h.run("changeBriefField(briefHost,'message','English')");await h.run('confirmCampaignCopyChanges()');
 assert.equal(h.run("briefHost.vm.copy['en-US'].message"),'English');
 h.c.draft.markets['en-US'].phrase_rules.push({phrase:'English'});h.run('refreshBriefFlow()');
 assert.equal(h.run('briefHost.vm.copyErrors.message.length'),1);
 assert.equal(h.c.draft.markets['en-US'].copy.message,'English','existing applied copy stays available to correct');
});

test('new campaigns with no prohibited-word list can open and edit either market',async()=>{
 for(const language of ['en','es']) {
  const h=harness(),market=h.c.MARKET[language];
  h.c.lang=language;h.c.tab='copy';h.c.draft.products=[];
  for(const entry of Object.values(h.c.draft.markets))entry.phrase_rules=null;
  h.run('refreshBriefFlow()');
  assert.equal(h.run('briefHost.vm.products.length'),0);
  assert.equal(h.run('briefHost.vm.copyErrors.message.length'),0);
  assert.equal(h.run('briefHost.vm.copyErrors.cta.length'),0);
  h.run("changeBriefField(briefHost,'message','New campaign headline')");
  await h.run('confirmCampaignCopyChanges()');
  assert.equal(h.c.draft.markets[market].copy.message,'New campaign headline');
  h.c.draft.markets[market].phrase_rules=[{phrase:'prohibited'}];
  h.run("changeBriefField(briefHost,'message','prohibited')");
  assert.equal(h.run('briefHost.vm.copyErrors.message.length'),1);
  assert.equal(h.c.draft.markets[market].copy.message,'New campaign headline');
 }
});

test('Campaign phrase checks match literal, whole-word, case-sensitive, NFC, and case-fold rules',()=>{
 const h=harness();
 for(const [value,rule,match] of [
  ['unguaranteed',{phrase:'guaranteed',match:'whole_word'},false],
  ['GUARANTEED!',{phrase:'guaranteed',match:'whole_word'},true],
  ['GUARANTEED',{phrase:'guaranteed',case_sensitive:true},false],
  ['STRASSE',{phrase:'Straße',match:'whole_word'},true],
  ['cafe\u0301',{phrase:'café',match:'whole_word'},true],
  ['acb',{phrase:'a.b'},false],['a.b',{phrase:'a.b'},true],
  ['foo_bar',{phrase:'bar',match:'whole_word'},false],
  ['guaranteed2',{phrase:'guaranteed',match:'whole_word'},false],
 ])assert.equal(h.run(`MotifWording.matchingTerms(${JSON.stringify(value)},[${JSON.stringify(rule)}]).length>0`),match,JSON.stringify([value,rule]));
});

test('restored invalid Campaign copy becomes a guarded shared edit when its rule is removed or changed',async()=>{
 for(const language of ['en','es'])for(const field of ['message','cta'])for(const replace of [false,true]) {
  const h=harness(),market=h.c.MARKET[language],control=field==='message'?'copy-headline':'copy-cta';
  h.c.lang=language;h.c.tab='copy';
  const previous=[{phrase:'guaranteed',match:'whole_word'}];
  h.c.draft.markets[market].phrase_rules=structuredClone(previous);
  h.c.draft.products[0].copy_overrides={'en-US':{message:'Custom headline',cta:'Custom CTA'},'es-MX':{message:'Propio',cta:'Propia'}};
  h.c.projectBuffers.form_drafts.fields={[`brief/copy/${language}`]:{[control]:'Guaranteed new wording'},'brief/brand/es':{'text-color':'#12'}};
  const before=structuredClone(h.c.draft);
  h.run('refreshBriefFlow()');assert.equal(h.run('pendingCampaignCopy().length'),0);
  assert.equal(h.run(`currentBriefValue().markets['${market}'].copy.${field}`),before.markets[market].copy[field]);
  // A fresh browser has the persisted raw buffer but no in-memory change entry.
  h.c.draft.markets[market].phrase_rules=replace?[]:[{phrase:'unrelated'}];h.c.previous=previous;
  h.run('requeueAllowedCampaignCopy(previous)');
  assert.equal(h.run('pendingCampaignCopy().length'),1);
  h.c.openModal=kind=>h.c.modal=kind;h.c.closeModal=()=>h.c.modal=null;
  const review=h.run('confirmCampaignCopyChanges()');assert.equal(h.c.modal,'campaign-copy-confirm');
  assert.equal(h.c.draft.markets[market].copy[field],before.markets[market].copy[field]);
  h.run(`finishCampaignCopy(${replace})`);await review;
  const expected=replace?'Guaranteed new wording':before.markets[market].copy[field];
  assert.equal(h.c.draft.markets[market].copy[field],expected);
  assert.equal(h.run(`currentBriefValue().markets['${market}'].copy.${field}`),expected);
  assert.equal(h.run(`briefHost.vm.copy['${market}'].${field}`),expected??'');
  assert.equal(h.c.draft.products[0].copy_overrides[market][field],replace?undefined:before.products[0].copy_overrides[market][field]);
  assert.equal(h.c.draft.products[0].copy_overrides[market][field==='message'?'cta':'message'],before.products[0].copy_overrides[market][field==='message'?'cta':'message']);
  const other=language==='en'?'es-MX':'en-US';assert.deepEqual(h.c.draft.markets[other],before.markets[other]);
  assert.equal(h.c.projectBuffers.form_drafts.fields['brief/brand/es']['text-color'],'#12');
 }
});

test('rule edits leave still-invalid and unrelated restored copy buffers unapplied',async()=>{
 const h=harness();h.c.tab='copy';
 h.c.projectBuffers.form_drafts.fields={'brief/copy/en':{'copy-headline':'guaranteed forever','copy-cta':'unrelated stale buffer'}};
 h.c.draft.markets['en-US'].phrase_rules=[{phrase:'forever'}];
 h.run("requeueAllowedCampaignCopy([{phrase:'guaranteed'},{phrase:'forever'}]);refreshBriefFlow()");
 assert.equal(h.run('pendingCampaignCopy().length'),0);
 assert.equal(h.run("currentBriefValue().markets['en-US'].copy.message"),'English');
 assert.equal(h.run("currentBriefValue().markets['en-US'].copy.cta"),null);
 assert.equal(h.run("briefHost.vm.copy['en-US'].message"),'guaranteed forever');
 assert.equal(h.run('briefHost.vm.copyErrors.message.length'),1);
 await h.run('confirmCampaignCopyChanges()');
 assert.equal(h.c.projectBuffers.form_drafts.fields['brief/copy/en']['copy-headline'],'guaranteed forever');
});

test('only committing an edited rule queues a newly valid restored copy proposal',async()=>{
 const h=harness();h.c.tab='copy';h.c.modal='rule';h.c.ruleIndex=0;
 h.c.draft.markets['en-US'].phrase_rules=[{phrase:'guaranteed'}];
 h.c.draft.products[0].copy_overrides={'en-US':{message:'Custom'}};
 h.c.projectBuffers.form_drafts.fields={'brief/copy/en':{'copy-headline':'guaranteed'}};
 h.c.$=selector=>selector==='#mw-rule-phrase'?{value:'unrelated'}:null;
 h.c.captureProjectFields=()=>{};h.c.projectFormKey=()=>null;
 const project=readFileSync('src/campaign_studio/static/motif/project.js','utf8');
 h.run(project.slice(project.indexOf('function captureProject()'),project.indexOf('function isImageEditor')));
 const capture=h.run('captureProject()');
 assert.equal(h.run('pendingCampaignCopy().length'),0,'a recoverable form draft does not apply the rule');
 assert.equal(h.c.draft.markets['en-US'].phrase_rules[0].phrase,'guaranteed');
 h.run("const previousRules=copy(draft.markets['en-US'].phrase_rules);draft.markets['en-US'].phrase_rules[0].phrase='unrelated';requeueAllowedCampaignCopy(previousRules)");
 assert.equal(h.run('pendingCampaignCopy().length'),1);
 assert.equal(capture.brief.markets['en-US'].copy.message,'English');
 assert.equal(capture.form_drafts.fields['brief/copy/en']['copy-headline'],'guaranteed');
 assert.equal(await h.run('confirmCampaignCopyChanges()'),false,'the rule dialog must close before asking about custom wording');
 h.c.modal=null;h.c.$=()=>null;h.c.openModal=kind=>h.c.modal=kind;h.c.closeModal=()=>h.c.modal=null;
 const review=h.run('confirmCampaignCopyChanges()');assert.equal(h.c.modal,'campaign-copy-confirm');
 h.run('finishCampaignCopy(true)');await review;
 assert.equal(h.c.draft.markets['en-US'].copy.message,'guaranteed');
 assert.equal(h.c.draft.products[0].copy_overrides['en-US'].message,undefined);
});

test('restored Campaign wording enters the normal save and preview flow in both languages',async()=>{
 for(const language of ['en','es'])for(const field of ['message','cta']) {
  const h=harness(),market=h.c.MARKET[language],control=field==='message'?'copy-headline':'copy-cta';
  h.c.lang=language;h.c.tab='copy';
  h.c.draft.markets[market].phrase_rules=[{phrase:'guaranteed'}];
  h.c.projectBuffers.form_drafts.fields={[`brief/copy/${language}`]:{[control]:'guaranteed longer'}};
  const before=structuredClone(h.c.draft);let saves=0;
  h.c.saveProject=async()=>{saves++;await h.run('confirmCampaignCopyChanges()');return true;};
  h.c.openModal=()=>assert.fail('no customized wording needs confirmation');
  h.run('requeueRestoredCampaignCopy();refreshBriefFlow()');
  assert.equal(h.run('pendingCampaignCopy().length'),1);
  assert.equal(h.run(`currentBriefValue().markets['${market}'].copy.${field}`),'guaranteed longer');
  assert.equal(h.c.draft.markets[market].copy[field],before.markets[market].copy[field]);
  const timer=h.run('campaignCopyTimer');await h.timers.get(timer)();await Promise.resolve();
  assert.equal(saves,1);assert.equal(h.c.draft.markets[market].copy[field],'guaranteed longer');
  h.run('requeueRestoredCampaignCopy()');assert.equal(h.run('pendingCampaignCopy().length'),0);
  const other=language==='en'?'es-MX':'en-US';assert.deepEqual(h.c.draft.markets[other],before.markets[other]);
 }
});

test('restored custom headline and CTA require separate confirmation and preserve Cancel across reload',async()=>{
 for(const language of ['en','es'])for(const field of ['message','cta'])for(const replace of [false,true]) {
  const h=harness(),market=h.c.MARKET[language],control=field==='message'?'copy-headline':'copy-cta';
  h.c.lang=language;h.c.tab='copy';h.c.draft.markets[market].phrase_rules=[{phrase:'guaranteed'}];
  h.c.draft.products[0].copy_overrides={'en-US':{message:'Custom headline',cta:'Custom CTA'},'es-MX':{message:'Propio',cta:'Propia'}};
  h.c.projectBuffers.form_drafts.fields={[`brief/copy/${language}`]:{[control]:'Guaranteed restored wording'},'brief/brand/es':{'text-color':'#12'}};
  const before=structuredClone(h.c.draft);
  h.run('requeueRestoredCampaignCopy()');
  h.c.openModal=kind=>h.c.modal=kind;h.c.closeModal=()=>h.c.modal=null;
  const review=h.run('confirmCampaignCopyChanges()');assert.equal(h.c.modal,'campaign-copy-confirm');
  assert.deepEqual(h.c.draft,before,'restoring cannot silently replace custom wording');
  h.run(`finishCampaignCopy(${replace})`);await review;
  const expected=replace?'Guaranteed restored wording':before.markets[market].copy[field];
  assert.equal(h.c.draft.markets[market].copy[field],expected);
  assert.equal(h.c.projectBuffers.form_drafts.fields[`brief/copy/${language}`][control],expected??'');
  assert.equal(h.c.draft.products[0].copy_overrides[market][field],replace?undefined:before.products[0].copy_overrides[market][field]);
  assert.equal(h.c.draft.products[0].copy_overrides[market][field==='message'?'cta':'message'],before.products[0].copy_overrides[market][field==='message'?'cta':'message']);
  h.run('draft=copy(draft);requeueRestoredCampaignCopy()');assert.equal(h.run('pendingCampaignCopy().length'),0,'resolved buffers stay resolved after reopening');
  assert.equal(h.c.projectBuffers.form_drafts.fields['brief/brand/es']['text-color'],'#12');
 }
});

test('restored wording handles both fields and unopened languages without changing selection',async()=>{
 const h=harness();h.c.tab='brand';h.c.lang='en';
 h.c.projectBuffers.form_drafts.fields={'brief/copy/en':{'copy-headline':'Guaranteed headline','copy-cta':'Guaranteed CTA'},'brief/copy/es':{'copy-headline':'Titular nuevo','copy-cta':'Acción nueva'}};
 h.run('requeueRestoredCampaignCopy()');assert.equal(h.run('pendingCampaignCopy().length'),4);
 h.c.openModal=()=>assert.fail('no customized wording needs confirmation');
 await h.run('confirmCampaignCopyChanges()');
 assert.equal(h.c.draft.markets['en-US'].copy.message,'Guaranteed headline');
 assert.equal(h.c.draft.markets['en-US'].copy.cta,'Guaranteed CTA');
 assert.equal(h.c.draft.markets['es-MX'].copy.message,'Titular nuevo');
 assert.equal(h.c.draft.markets['es-MX'].copy.cta,'Acción nueva');
 assert.equal(h.c.lang,'en');assert.equal(h.c.tab,'brand');
});

test('restoration is inert for current fields and cannot replace a new edit or save another campaign',async()=>{
 const h=harness();h.c.tab='copy';
 h.c.projectBuffers.form_drafts.fields={'brief/copy/en':{'copy-headline':'English','copy-cta':''}};
 h.run('requeueRestoredCampaignCopy()');assert.equal(h.run('pendingCampaignCopy().length'),0);
 h.run("changeBriefField(briefHost,'message','Newly typed headline');requeueRestoredCampaignCopy()");
 assert.equal(h.run('pendingCampaignCopy()[0].value'),'Newly typed headline');
 h.run('campaignCopyChanges.clear()');h.c.projectBuffers.form_drafts.fields['brief/copy/en']['copy-headline']='Restored headline';
 h.run('requeueRestoredCampaignCopy()');const timer=h.run('campaignCopyTimer');
 h.c.saveProject=()=>assert.fail('an old campaign restoration must not save the next campaign');
 h.run('draft=copy(draft);draft.campaign_id="other"');await h.timers.get(timer)();
});

test('opening a saved project queues restored copy after the save queue restores its buffers',()=>{
 const h=harness();h.c.restoreProject=()=>{};let opened=false,recovered=false;
 h.c.projectSaveQueue=()=>({open(){opened=true;}});
 h.c.publishProjectState=()=>{};h.c.captureProject=()=>{};h.c.saveProject=async()=>{};h.c.MotifTextLimits={authoredIssue:()=>''};
 h.c.requeueRestoredCampaignCopy=()=>{assert.equal(opened,true);recovered=true;};
 h.run('let projectQueue=null,projectOwner=null,projectFieldDefaults={}');
 const project=readFileSync('src/campaign_studio/static/motif/project.js','utf8');
 h.run(project.slice(project.indexOf('function initializeProject('),project.indexOf('function forgetProject(')));
 h.run('initializeProject({authored:{}})');assert.equal(recovered,true);
});


test('shared copy confirmation waits until typing focus leaves the wording field',async()=>{
 const h=harness();h.c.tab='copy';h.c.modal=null;
 h.c.draft.products[0].copy_overrides={'en-US':{message:'Custom'}};
 h.c.document={activeElement:{matches:()=>true}};
 h.c.openModal=kind=>h.c.modal=kind;h.c.closeModal=()=>h.c.modal=null;
 h.run('changeCampaignWording("message","A sentence");changeCampaignWording("message","A sentence with spaces")');
 assert.equal(await h.run('confirmCampaignCopyChanges({deferTyping:true})'),false);
 assert.equal(h.c.modal,null);
 assert.equal(h.run('pendingCampaignCopy()[0].value'),'A sentence with spaces');
 h.c.document.activeElement={matches:()=>false};
 const review=h.run('confirmCampaignCopyChanges()');assert.equal(h.c.modal,'campaign-copy-confirm');
 h.run('finishCampaignCopy(true)');await review;
 assert.equal(h.c.draft.markets['en-US'].copy.message,'A sentence with spaces');
});


test('long-idle copy proposal receives a new blur review without interrupting another field',async()=>{
 const h=harness();h.c.tab='copy';h.c.modal=null;
 h.c.draft.products[0].copy_overrides={'en-US':{message:'Custom'}};
 h.c.document={activeElement:{matches:()=>true}};
 h.c.openModal=kind=>h.c.modal=kind;h.c.closeModal=()=>h.c.modal=null;
 h.c.saveProject=options=>h.c.confirmCampaignCopyChanges(options);
 h.run('changeCampaignWording("message","Long idle proposal")');
 await h.timers.get(h.run('campaignCopyTimer'))();
 assert.equal(h.c.modal,null);
 h.c.blurEvent={target:{matches:()=>true}};
 h.run('scheduleCampaignCopyBlur(briefHost,blurEvent)');
 await h.timers.get(h.run('campaignCopyTimer'))();
 assert.equal(h.c.modal,null,'moving to another text field must defer review');
 h.c.document.activeElement={matches:()=>false};
 h.run('scheduleCampaignCopyBlur(briefHost,blurEvent)');
 const review=h.timers.get(h.run('campaignCopyTimer'))();
 assert.equal(h.c.modal,'campaign-copy-confirm');
 h.run('finishCampaignCopy(true)');await review;
 assert.equal(h.c.draft.markets['en-US'].copy.message,'Long idle proposal');
 h.run('changeCampaignWording("message","New proposal");briefHost.rendering=true');
 const timer=h.run('campaignCopyTimer');
 h.run('scheduleCampaignCopyBlur(briefHost,blurEvent)');
 assert.equal(h.run('campaignCopyTimer'),timer,'render teardown does not reschedule');
});

test('a confirmed name replaces only campaign names across language buffers', () => {
  const h = harness();
  h.run(`projectBuffers.form_drafts.fields={
    'brief/campaign/en':{'campaign-name':'Old',audience:'Readers'},
    'brief/copy/es':{'campaign-name':'Antiguo','copy-cta':'Ver'},
    rename:{'rename-name':'Proposal'}
  }; draft.name='New'; syncBriefField('campaign-name',draft.name);`);
  assert.equal(h.run("currentBriefValue().name"),"New");
  assert.equal(h.run("lang='es'; currentBriefValue().name"),"New");
  assert.equal(h.run("briefForm('copy')['copy-cta']"),"Ver");
  assert.equal(h.run("briefForm('campaign','en').audience"),"Readers");
  assert.equal(h.run("projectBuffers.form_drafts.fields.rename['rename-name']"),"Proposal");
});

test('two consecutive local saves can each expire a preview read or its image', async () => {
  for (const outcomes of [['read','read'], ['image','read'], ['read','image'], ['image','image']]) {
    const h = harness();
    previewView(h, url => url.startsWith('/expired') ? Promise.reject(Error('Expired')) : Promise.resolve());
    h.run('flushBriefPreview(briefHost)');
    const flight = h.run('briefHost.flight');
    for (const [i, outcome] of outcomes.entries()) {
      await h.waitForRequests(i + 1);
      const req = h.pending[i];
      assert.equal(req.body.version, 'v' + (i + 1));
      h.publishSaveState({phase:'saving'});
      if (outcome === 'read') req.reject(Object.assign(Error('Changed'), {status:409, code:'stale_brief'}));
      else await respondPreview(h, req, {image:{url:'/expired-' + i}});
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(h.pending.length, i + 1);
      assert.equal(h.run('briefHost.vm.preview.phase'), 'pending');
      h.c.model.version = 'v' + (i + 2);
      h.publishSaveState({phase:i ? 'saved' : 'dirty'});
    }
    await h.waitForRequests(3);
    assert.equal(h.pending[2].body.version, 'v3');
    await respondPreview(h, h.pending[2]);
    await flight;
    assert.equal(h.run('briefHost.vm.preview.phase'), 'ready');
    assert.equal(h.pending.length, 3);
  }
});

test('preview refreshes stop after two local advances and never retry unrelated refusals', async () => {
  for (const [code, limit] of [['busy',1], [undefined,1], ['stale_brief',3]]) {
    const h = harness(), view = previewView(h);
    h.run('flushBriefPreview(briefHost)');
    const flight = h.run('briefHost.flight');
    for (let i = 0; i < limit; i++) {
      await h.waitForRequests(i + 1);
      h.c.model.version = 'v' + (i + 2);
      h.pending[i].reject(Object.assign(Error('Refused'), {status:409,code}));
    }
    await flight;
    assert.equal(h.pending.length, limit);
    assert.match(view.stage(), /Retry preview/);
  }
});

test('a stale Campaign preview waits for the matching save receipt without offering a dead retry', async () => {
  const h = harness(), view = previewView(h);
  h.publishSaveState({phase:'dirty'});
  h.c.saveProject = () => assert.fail('preview must not start a write');
  h.run('flushBriefPreview(briefHost)');
  await h.waitForRequests(1);
  h.pending[0].reject(Object.assign(Error('Changed'), {status:409,code:'stale_brief'}));
  await h.run('briefHost.flight');
  assert.match(view.stage(), /out of date/);
  assert.doesNotMatch(view.stage(), /Retry preview/);
  h.run('refreshBriefFlow()');
  assert.equal(h.timers.size, 0);
  h.run("model.version='v2';refreshBriefFlow()");
  assert.equal(h.timers.size, 1);
  h.run('flushBriefPreview(briefHost)');
  await h.waitForRequests(2);
  assert.equal(h.pending[1].body.version, 'v2');
  await respondPreview(h,h.pending[1]);
  await h.run('briefHost.flight');
  assert.equal(h.run('briefHost.vm.preview.phase'),'ready');
  assert.equal(h.pending.length,2);
});

test('a genuine conflicting save never asks the user to retry the same stale preview', async () => {
  const h = harness(), view = previewView(h);
  h.run('flushBriefPreview(briefHost)');
  await h.waitForRequests(1);
  h.publishSaveState({phase:'saving'});
  const flight=h.run('briefHost.flight');
  h.pending[0].reject(Object.assign(Error('Changed'), {status:409,code:'stale_brief'}));
  h.publishSaveState({phase:'conflict',problem:{phase:'conflict'}});
  await flight;
  assert.match(view.stage(), /out of date/);
  assert.doesNotMatch(view.stage(), /Retry preview/);
  assert.equal(h.pending.length,1);
  assert.equal(h.run('model.version'),'v1');
});

test('Make default keeps keyboard navigation at the chosen palette color after deduplication', async () => {
  const h = harness(), focused = [];
  h.c.$ = selector => ({focus(){focused.push(selector);}});
  h.run("draft.brand.palette.push('#ffffff','#123ABC')");
  await h.run("briefAction(briefHost,'make-default:2')");
  assert.equal(h.run('draft.brand.text_color'), '#123ABC');
  assert.deepEqual(h.plain('draft.brand.palette'), ['#FFFFFF','#123ABC']);
  assert.deepEqual(focused, ['#bf-current-default-1']);
  const html=h.run('MotifBriefFlow.renderBrief(briefHost.vm)');
  assert.match(html, /id="bf-current-default-1" tabindex="-1"/);
  assert.doesNotMatch(html, /data-bf-action="make-default:1"/);
});

test('blocked default removal stays in the palette hint and does not submit an edit',async()=>{
  const h=harness();
  let writes=0;
  h.c.markDirty=()=>{ writes++; };
  const revealed=[];
  h.c.$=selector=>({
    focus(options) { revealed.push([selector,options.preventScroll]); },
    scrollIntoView(options) { revealed.push([selector,options.block,options.behavior]); }
  });
  h.run("draft.brand.palette.push('#123456');refreshBriefFlow()");
  await h.run("briefAction(briefHost,'remove-color:0')");
  assert.deepEqual(revealed,[
    ['#brief-root [data-bf-action="remove-color:0"]',true],
    ['#brief-root .bf-palette + [role="status"]','nearest','instant']
  ]);
  assert.equal(writes,0);
  assert.deepEqual(h.plain("draft.brand.palette"),['#FFFFFF','#123456']);
  assert.match(h.run("MotifBriefFlow.renderBrief(briefHost.vm)"),/bf-palette-warning[^>]*>Choose a different default/);
  await h.run("briefAction(briefHost,'make-default:1')");
  assert.equal(h.run("briefHost.vm.paletteMessage"),"");
  assert.equal(writes,1);
});

test('a debounced Campaign preview uses the acknowledged save and skips superseded edits',async()=>{
  const h=harness();previewView(h);
  h.publishSaveState({phase:'saving'});
  h.run("changeBriefField(briefHost,'brandName','First')");
  const early=h.timers.get(h.run('briefHost.timer'))();
  h.run("changeBriefField(briefHost,'brandName','Latest')");
  const latest=h.timers.get(h.run('briefHost.timer'))();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.pending.length,0);
  h.run("model.version='v2'");
  h.publishSaveState({phase:'dirty'});
  await Promise.all([early,latest]);
  await h.waitForRequests(1);
  assert.equal(h.pending[0].body.version,'v2');
  assert.equal(h.pending[0].body.brief.brand.name,'Latest');
  await respondPreview(h,h.pending[0]);await h.run('briefHost.flight');
  assert.equal(h.pending.length,1);
});

test('a pending Campaign preview cannot issue reads during page teardown',async()=>{
  const h=harness();previewView(h);
  let release,paused;
  const resumed=new Promise(resolve=>{ release=resolve; });
  const observed=new Promise(resolve=>{ paused=resolve; });
  h.c.MotifVisuals={get pendingResume(){paused();return resumed;}};
  h.run('flushBriefPreview(briefHost)');
  await observed;
  assert.equal(h.pending.length,0);
  h.run("model.version='v2';MotifVisuals={}");
  release();
  await h.waitForRequests(1);
  assert.equal(h.pending[0].body.version,'v2');
  await respondPreview(h,h.pending[0]);await h.run('briefHost.flight');
  assert.equal(h.pending.length,1);
  assert.equal(h.run('briefHost.vm.preview.phase'),'ready');
});

test('a restored raw color and a directly typed default offer their respective actions', async () => {
  const h = harness();
  h.run("projectBuffers.form_drafts.fields={'brief/brand/en':{'text-color':'#61177c'}};refreshBriefFlow()");
  const render = () => h.run('MotifBriefFlow.renderBrief(briefViewModel(briefHost))');
  assert.equal(h.run('draft.brand.text_color'), '#FFFFFF');
  assert.match(render(), /Add and use as default/);
  await h.run("briefAction(briefHost,'add-default')");
  assert.equal(h.run('draft.brand.text_color'), '#61177C');
  assert.ok(h.plain("draft.brand.palette").includes("#61177C"));
  h.run("changeBriefField(briefHost,'defaultColor','223344')");
  assert.match(render(), /Add to palette/);
  assert.doesNotMatch(render(), /Add and use as default/);
});

test('blocked removal explains itself while a Campaign preview is still loading', async () => {
  const h = harness();
  h.run("draft.brand.palette.push('#123456')");
  const view = previewView(h);
  const hint = {};
  const query = h.c.root.querySelector;
  h.c.root.querySelector = selector => selector === '.bf-palette + [role="status"]' ? hint : query(selector);
  h.run('flushBriefPreview(briefHost)');
  await h.waitForRequests(1);
  const prior = view.renders();
  await h.run("briefAction(briefHost,'remove-color:0')");
  assert.match(hint.outerHTML, /Choose a different default/);
  assert.equal(view.renders(), prior);
  await respondPreview(h, h.pending[0]);
  await h.run('briefHost.flight');
  assert.equal(h.pending.length, 1);
  assert.equal(h.run('briefHost.vm.preview.phase'), 'ready');
  assert.match(h.run('briefHost.vm.paletteMessage'), /Choose a different default/);
});

test('a queued save retires the first receipt before the Campaign preview starts', async () => {
  const h = harness();
  previewView(h);
  const subscribe = h.c.subscribeSaveState;
  const waiting = new EventEmitter();
  h.c.subscribeSaveState = fn => { waiting.emit('waiting'); return subscribe(fn); };
  let subscribed = once(waiting, 'waiting');
  h.publishSaveState({phase:'saving'});
  h.run("changeBriefField(briefHost,'brandName','Latest');flushBriefPreview(briefHost)");
  const flight = h.run('briefHost.flight');
  await subscribed;
  assert.equal(h.pending.length, 0);
  subscribed = once(waiting, 'waiting');
  h.c.model.version = 'v2';
  h.publishSaveState({phase:'dirty'});
  h.publishSaveState({phase:'saving'});
  await subscribed;
  assert.equal(h.pending.length, 0);
  h.c.model.version = 'v3';
  h.publishSaveState({phase:'saved'});
  await h.waitForRequests(1);
  assert.equal(h.pending[0].body.version, 'v3');
  assert.equal(h.pending[0].body.brief.brand.name, 'Latest');
  await respondPreview(h, h.pending[0]);
  await flight;
  assert.equal(h.pending.length, 1);
});

test('a click outside the palette clears a blocked removal even without a focus change', async () => {
  const h = harness();
  const listeners = new Map();
  const main = {
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
  };
  h.c.root = {ownerDocument: main, closest: () => null,
    addEventListener(){}, removeEventListener(){}};
  h.c.$ = () => h.c.root;
  h.run("draft.brand.palette.push('#123456');MotifBriefFlow.mount=()=>({render(){},destroy(){},showPaletteHint(){}});mountBriefFlow()");
  h.c.$ = () => ({focus(){},scrollIntoView(){}});
  await h.run("briefAction(briefHost,'remove-color:0')");
  listeners.get('click')({target:{closest:()=>true}});
  assert.match(h.run('briefHost.vm.paletteMessage'), /different default/);
  listeners.get('click')({target:{closest:()=>false}});
  assert.equal(h.run('briefHost.vm.paletteMessage'), '');
  h.run('destroyBriefFlow()');
  assert.equal(listeners.has('click'), false);
});

test("moving through unedited palette fields keeps the blocked removal message and does not save", async () => {
  const h = harness();
  let writes = 0;
  h.c.markDirty = () => { writes++; };
  h.run("draft.brand.palette.push('#123456')");
  await h.run("briefAction(briefHost,'remove-color:0')");
  h.run("changeBriefField(briefHost,'palette-0','#FFFFFF',{commit:true})");
  assert.match(h.run('briefHost.vm.paletteMessage'), /different default/);
  assert.equal(writes, 0);
  h.run("changeBriefField(briefHost,'palette-1','#112233')");
  assert.equal(h.run('briefHost.vm.paletteMessage'), '');
  assert.equal(writes, 1);
});

test("changing a preview format preserves the visible controls when WebKit shrinks the form during replacement", () => {
  const h = harness();
  h.c.scrollY = 1278;
  h.c.scrollX = 0;
  h.c.scrollTo = ({top}) => { h.c.scrollY = top; };
  h.c.document = {activeElement:null};
  h.c.root = {
    addEventListener(){}, contains(){return false;}, querySelectorAll(){return [];},
    querySelector(){return null;},
    set innerHTML(value){ h.c.scrollY = 640; },
  };
  h.run("tab='brand';briefHost.view=MotifBriefFlow.mount(root,{}); briefHost.view.render(briefHost.vm)");
  assert.equal(h.c.scrollY, 640, "opening a new view leaves the browser in charge");
  h.c.scrollY = 1278;
  h.run("briefAction(briefHost, 'format:9:16')");
  assert.equal(h.c.scrollY, 1278);
  h.run("briefAction(briefHost, 'tab:copy')");
  assert.equal(h.c.scrollY, 640, "switching tabs does not restore the old view's position");
});

test('an overlong brand name explains the limit without requesting a preview or logo facts', async () => {
  const h = harness();
  h.c.MotifTextLimits = {authoredIssue: ({brief}) => brief.brand.name.length > 20
    ? 'Brand name: Use no more than 20 characters.' : null};
  h.run("briefFacts.logos.clear();changeBriefField(briefHost,'brandName','Winter Winter Winter XX');flushBriefPreview(briefHost)");
  assert.equal(h.pending.length, 0);
  const stage = h.run("MotifBriefFlow.previewStage(briefHost.vm.preview)");
  assert.match(stage, /20 characters/);
  assert.doesNotMatch(stage, /Retry preview/);
  h.run("changeBriefField(briefHost,'brandName','Winter');flushBriefPreview(briefHost)");
  await h.waitForRequests(1);
  assert.equal(h.pending.length, 1);
  await respondPreview(h,h.pending[0]);
  await h.run("briefHost.flight");
});

test('a blank palette entry has instructions and cannot be made the default until valid', () => {
  const h = harness();
  const render = () => h.run('MotifBriefFlow.renderBrief(briefHost.vm)');
  h.run("draft.brand.palette.push('');refreshBriefFlow()");
  assert.match(render(), /data-bf-action="make-default:1" disabled/);
  assert.match(render(), /aria-describedby="bf-palette-1-help"/);
  assert.match(render(), /id="bf-palette-1-help">Enter six hex digits/);
  assert.match(render(), /data-bf-empty/);
  h.run("changeBriefField(briefHost,'palette-1','#123456')");
  assert.match(render(), /data-bf-action="make-default:1">/);
  assert.doesNotMatch(render(), /data-bf-empty/);
});

test('rerendering the same preview reuses decoded nodes without issuing expired URLs again', () => {
  const h = harness();
  let html = '', image, logo;
  const stage = { replaceChildren(node){ image = node; } };
  const art = {replaceChildren(node){ logo = node; }};
  const loaded = { naturalWidth: 100, getAttribute: () => '/logo' };
  h.c.document = {activeElement:null};
  h.c.root = {
    addEventListener(){}, contains(){return false;}, querySelectorAll(){return [];},
    querySelector: s => ({'[data-bf-preview-stage]':stage,'.bf-logo-art':art,'.bf-logo-art img':loaded})[s],
    set innerHTML(value){ html = value; },
  };
  h.run(`briefHost.view=MotifBriefFlow.mount(root,{});
    briefHost.vm.logo={url:'/logo',reference:'brand.png'};
    briefHost.vm.preview={phase:'ready',url:'/previous.png',kind:'composition',lowContrast:['cta']};
    briefHost.view.render(briefHost.vm)`);
  assert.match(html,/src="\/previous.png"/);
  const previous = stage.firstElementChild = {tagName:'IMG'};
  h.run('briefHost.view.render({...briefHost.vm})');
  assert.doesNotMatch(html,/src="\/(previous.png|logo)"/);
  assert.equal(image,previous);
  assert.equal(logo,loaded);
  assert.match(html,/call to action blends/);
  h.run("briefHost.view.render({...briefHost.vm,logo:{url:'/logo',reference:'replacement.png'}})");
  assert.match(html,/src="\/logo"/);
});

test("a finished preview leaves an identical caption mounted and can still change it", async () => {
  const h = harness();
  previewView(h);
  const caption = h.c.root.querySelector('[data-bf-preview-caption]');
  const original = h.run('MotifBriefFlow.previewCaption(briefHost.vm)');
  let writes = [];
  Object.defineProperty(caption, "innerHTML", {
    get: () => original,
    set: text => writes.push(text),
  });
  h.run('flushBriefPreview(briefHost)');
  await h.waitForRequests(1);
  await respondPreview(h,h.pending[0],{kind:'composition'});
  await h.run('briefHost.flight');
  assert.deepEqual(writes, []);
  h.run('briefHost.vm.preview.phase="pending";flushBriefPreview(briefHost)');
  await h.waitForRequests(2);
  await respondPreview(h,h.pending[1]);
  await h.run('briefHost.flight');
  assert.equal(writes.length,1);
  assert.match(writes[0], /No image exists/);
});

test("Handoff returns to an unfinished palette field or the default text color", () => {
  for (const blank of [true,false]) {
    const h = harness();
    const calls = [];
    h.c.$ = selector => {
      if (!blank && selector.includes('.bf-palette')) return null;
      return {
        focus(opts){ calls.push([selector,opts.preventScroll]); },
        scrollIntoView(opts){ calls.push([opts.block,opts.behavior]); },
      };
    };
    h.run("focusBriefColorIssue()");
    assert.deepEqual(calls,[
      [blank ? '#brief-root .bf-palette input[data-bf-field][aria-invalid="true"]' : '#bf-defaultColor', true],
      ['center','instant'],
    ]);
  }
});
