const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  let listener, position = 0;
  const entries = [{ state: null, path: '/' }];
  const location = { pathname: '/', href: '/' };
  const history = {
    get state() { return entries[position].state; },
    replaceState(state, _, path) { entries[position] = { state: structuredClone(state), path }; location.pathname = location.href = path; },
    pushState(state, _, path) { entries.splice(++position); entries.push({ state: structuredClone(state), path }); location.pathname = location.href = path; },
    go(delta) { position += delta; location.pathname = location.href = entries[position].path; queueMicrotask(() => listener({ state: history.state })); },
  };
  const c = vm.createContext({ history, location, window: { addEventListener: (_, fn) => listener = fn },
    page: 'library', draft: { campaign_id: 'a' }, tab: 'campaign', lang: 'en', reviewTab: 'products', selected: [0,1], formats: [0,0], imageMarket: 'all', pageNum: 0, filter: 'all', studioWorkspace: null,
    render() {}, toast(message) { throw new Error(message); }, flushCurrentWork: async () => true,
    openCampaign: async (id, page) => { c.draft = { campaign_id: id }; c.page = page; },
    navigate: async page => { c.page = page; return true; },
  });
  vm.runInContext(fs.readFileSync('src/campaign_studio/static/motif/navigation.js', 'utf8'), c);
  const run = code => vm.runInContext(code, c);
  run('recordNavigation()');
  return { c, run, history, location, entries };
}
test('history records routes and restores Back/Forward view without adding entries', async () => {
  const f = fixture();
  f.run("page='campaign';recordNavigation();retainNavigationView();page='review';reviewTab='images';pageNum=1;recordNavigation()");
  f.c.tab = 'copy';
  f.history.go(-1); await tick(); await tick();
  assert.equal(f.c.page, 'campaign'); assert.equal(f.location.pathname, '/campaigns/a/campaign');
  f.history.go(1); await tick(); await tick();
  assert.equal(f.c.page, 'review'); assert.equal(f.c.reviewTab, 'images'); assert.equal(f.c.pageNum, 1); assert.equal(f.c.tab, 'copy');
  assert.equal(f.entries.length, 3);
});
test('Back restores original URL while a save is pending, then traverses after success', async () => {
  const f = fixture(); f.run("page='campaign';recordNavigation();page='handoff';recordNavigation()");
  let finish; f.c.navigate = page => new Promise(resolve => finish = () => { f.c.page = page; resolve(true); });
  f.history.go(-1); await tick();
  assert.equal(f.location.pathname, '/campaigns/a/handoff'); assert.equal(f.c.page, 'handoff');
  finish(); await tick(); await tick();
  assert.equal(f.location.pathname, '/campaigns/a/campaign'); assert.equal(f.c.page, 'campaign');
});
test('refused navigation retains URL, editing state, and forward history', async () => {
  const f = fixture(); f.run("page='campaign';recordNavigation();page='review';recordNavigation()");
  f.c.navigate = async () => {}; // Existing save/conflict guard refused departure.
  f.history.go(-1); await tick(); await tick();
  assert.equal(f.location.pathname, '/campaigns/a/studio'); assert.equal(f.c.page, 'review');
  assert.equal(f.history.state.motifIndex, 2); assert.equal(f.entries.length, 3);
});

test("an editor has one entry and forward restores the selected layer", async () => {
  const f=fixture();
  f.c.currentStudioGallery=()=>({campaign:"a",reviewTab:"products"});
  f.c.restoreStudioGallery=()=>{};
  f.c.validatedStudioGallery=value=>value;
  f.c.restoreStudioNavigation=async state=>{ f.c.restored=state;return true };
  f.run("page='review';recordNavigation();enterStudioEditor();history.replaceState({...history.state,studio:{block:'cta'}},'',location.href);enterStudioEditor()");
  assert.equal(f.entries.length,3);
  f.history.go(-1);await tick();await tick();
  assert.equal(f.history.state.studio,undefined);
  f.history.go(1);await tick();await tick();
  assert.equal(f.c.restored.block,"cta");
  assert.equal(f.entries.length,3);
});

test("Handoff restores an empty or fixed selection for the same workspace and campaign only",()=>{
  const f=fixture();
  f.c.exportSelectionFrozen=false;f.c.automaticSelection=false;f.c.handoffSelection=new Set();
  f.c.$=()=>({content:f.c.workspace});f.c.workspace="one";
  f.c.setCustomSelection=ids=>{f.c.restored=[...ids]};
  f.run("page='handoff';recordNavigation();retainHandoffView();restoreHandoffView('a')");
  assert.deepEqual(f.c.restored,[]);
  f.c.handoffSelection.add('tote/en-US/1x1');
  f.run("retainHandoffView();restoreHandoffView('b')");
  assert.deepEqual(f.c.restored,[]);
  f.c.workspace="two";f.run("restoreHandoffView('a')");
  assert.deepEqual(f.c.restored,[]);
  f.c.workspace="one";f.run("restoreHandoffView('a')");
  assert.deepEqual(f.c.restored,['tote/en-US/1x1']);
  f.c.automaticSelection=true;f.run("retainHandoffView()");
  assert.equal(f.history.state.handoff,null);
});

test("Back keeps the editor entry if a failed save prevents leaving for the same campaign gallery", async () => {
  const f = fixture();
  f.c.currentStudioGallery = () => ({campaign: "a", reviewTab: "products"});
  f.c.restoreStudioGallery = () => assert.fail("Refused navigation restored the gallery");
  f.c.validatedStudioGallery = view => view;
  f.run("page='review';recordNavigation();enterStudioEditor();history.replaceState({...history.state,studio:{block:'cta'}},'',location.href)");
  f.c.navigate = async () => {};
  f.history.go(-1); await tick(); await tick();
  assert.equal(f.history.state.motifIndex, 2);
  assert.equal(f.history.state.studio.block, "cta");
  assert.equal(f.entries.length, 3);
});

test("cross-campaign Back and Forward restore the destination selection before rendering", async () => {
  const f = fixture();
  f.c.exportSelectionFrozen = false;
  f.c.automaticSelection = false;
  f.c.handoffSelection = new Set(["tote/en-US/1x1"]);
  f.c.$ = () => ({content:"local"});
  f.c.setCustomSelection = ids => {
    f.c.handoffSelection = new Set(ids);
    f.c.automaticSelection = false;
  };
  f.c.openCampaign = async (id, page, gallery, handoff) => {
    assert.notEqual(f.history.state.view.campaign, id);
    f.c.draft = {campaign_id:id};
    f.c.page = page;
    f.c.automaticSelection = true;
    f.c.restoreHandoffView(id, handoff);
  };
  f.c.navigate = async (page, handoff) => {
    f.c.page = page;
    if (handoff) f.c.restoreHandoffView(f.c.draft.campaign_id, handoff);
    return true;
  };
  f.run("page='handoff';recordNavigation();retainHandoffView()");
  f.run("draft={campaign_id:'b'};page='campaign';recordNavigation()");
  f.run("page='handoff';handoffSelection.clear();recordNavigation();retainHandoffView()");
  for (const delta of [-1, 1, -1]) {
    f.history.go(delta); await tick(); await tick();
    f.history.go(delta); await tick(); await tick();
    assert.deepEqual(f.history.state.handoff.ids, delta < 0 ? ["tote/en-US/1x1"] : []);
    assert.equal(f.history.state.handoff.campaign, delta < 0 ? "a" : "b");
  }
});
