const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function cache() {
  const requests = [],
    revoked = [];
  const context = vm.createContext({
    C: { id: "campaign" },
    model: {
      output_brief: {
        products: [{ id: "p", source: { path: "source.png" }, framing: {} }],
        brand: { logo_path: "logo.png", text_color: "#000000" },
      },
      visual_sources: { p: "source-sha" },
      visual_logo: "logo-sha",
      manifest: {
        outputs: [
          {
            product_id: "p",
            market: "en-US",
            ratio: "1:1",
            copy: { message: "Hello" },
          },
        ],
      },
    },
    Image: class {
      constructor() {
        this.naturalWidth = 640;
        this.naturalHeight = 640;
      }
      async decode() {}
    },
    URL: {
      createObjectURL: () => `blob:${requests.length}`,
      revokeObjectURL: (url) => revoked.push(url),
    },
    fetch: async (url) => {
      requests.push(url);
      return {
        ok: !url.includes("failure"),
        blob: async () => ({ type: "image/png", size: 64 }),
      };
    },
    window: { addEventListener(name, handler) { this[name] = handler; } },
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(
    fs.readFileSync(
      require.resolve("../src/campaign_studio/static/motif/visuals.js"),
      "utf8",
    ),
    context,
  );
  return { visuals: context.window.MotifVisuals, context, requests, revoked };
}
const visual = (version = "v1", format = "1x1", campaign = "campaign") =>
  `/api/campaigns/${campaign}/composition/${version}/thumbnails/p/en-US/${format}?edge=640`;

test("visual reuse survives save-version changes but distinguishes changed content and campaign", async () => {
  const { visuals, context, requests } = cache();
  const square = visuals.load(visual());
  await square.ready;
  assert.equal(visuals.load(visual("v2")), square);
  context.model.output_brief.products[0].framing = {
    "en-US": { "9:16": { zoom: 1.3 } },
  };
  assert.equal(
    visuals.load(visual("v3")),
    square,
    "editing Story preserves Square",
  );
  context.model.output_brief.products[0].framing["en-US"]["1:1"] = {
    zoom: 1.2,
  };
  const changed = visuals.load(visual("v4"));
  await changed.ready;
  assert.notEqual(changed, square);
  context.model.visual_sources.p = "changed-same-path";
  const sourceChanged = visuals.load(visual("v4"));
  await sourceChanged.ready;
  assert.notEqual(sourceChanged, changed);
  context.model.visual_logo = "replaced-same-path";
  const logoChanged = visuals.load(visual("v4"));
  await logoChanged.ready;
  assert.notEqual(logoChanged, sourceChanged);
  context.model.visual_fonts = { noto_sans: "replacement-font-sha" };
  const fontChanged = visuals.load(visual("v4"));
  await fontChanged.ready;
  assert.notEqual(fontChanged, logoChanged);
  context.model.visual_products = { p: "replacement-prepared-cutout-sha" };
  const cutoutChanged = visuals.load(visual("v4"));
  await cutoutChanged.ready;
  assert.notEqual(cutoutChanged, fontChanged);
  const other = visuals.load(visual("v4", "1x1", "other"));
  await assert.rejects(other.ready, /superseded/);
  assert.notEqual(other, cutoutChanged);
  assert.equal(requests.length, 6);
});
test("adding a font on another format leaves this format's visual identity unchanged", async () => {
  const { visuals, context } = cache();
  context.model.visual_fonts = { noto_sans: "noto-sha" };
  const square = visuals.load(visual());
  await square.ready;
  context.model.visual_fonts.barlow_condensed = "barlow-sha";
  context.model.output_brief.products[0].framing = {
    "en-US": {
      "9:16": { text_placements: { message: { font_id: "barlow_condensed" } } },
    },
  };
  assert.equal(visuals.load(visual("v2")), square);
});
test("queued unchanged previews adopt the new version while superseded content is never fetched", async () => {
  const { visuals, context } = cache();
  const held = [],
    fetched = [];
  const response = {
    ok: true,
    blob: async () => ({ type: "image/png", size: 64 }),
  };
  context.model.version = "v1";
  context.fetch = (url) => {
    fetched.push(url);
    return url.includes("/hold/")
      ? new Promise((resolve) => held.push(() => resolve(response)))
      : Promise.resolve(response);
  };
  const occupying = [0, 1, 2].map((i) => visuals.load(`/hold/${i}`).ready);
  const queued = visuals.load(visual());
  const obsolete = visuals.load(visual("v1", "9x16"));
  context.model.version = "v2";
  context.model.output_brief.products[0].framing = {
    "en-US": { "9:16": { zoom: 1.2 } },
  };
  held.forEach((release) => release());
  await Promise.all(occupying);
  await queued.ready;
  await assert.rejects(obsolete.ready, /superseded/);
  assert.equal(fetched.at(-1), visual("v2"));
  assert.equal(fetched.length, 4);
});
test("compressed images are evicted according to decoded pixel cost", async () => {
  const { visuals, revoked } = cache();
  const first = visuals.load("/fixture/0.png");
  await first.ready;
  for (let i = 1; i < 36; i++) await visuals.load(`/fixture/${i}.png`).ready;
  assert.ok(
    revoked.includes(first.blobURL),
    "64-byte PNG still costs 640×640 RGBA bytes",
  );
  const reloaded = visuals.load("/fixture/0.png");
  await reloaded.ready;
  assert.notEqual(reloaded, first);
});
test("failed preview requests do not poison subsequent requests", async () => {
  const { visuals, requests } = cache();
  const first = visuals.load("/failure.png");
  await assert.rejects(first.ready);
  const retry = visuals.load("/failure.png");
  await assert.rejects(retry.ready);
  assert.notEqual(first, retry);
  assert.equal(requests.length, 2);
});

for (const [view, url] of [
  ["Studio", visual()],
  ["Production", "/campaigns/campaign/sources/p/1x1"],
]) test(`${view} retains unchanged photos and replaces mounted images when bytes change at a stable URL`, async () => {
  const { visuals, context, requests } = cache();
  const root = { current: null };
  class Node {
    constructor() {
      this.naturalWidth = 640; this.naturalHeight = 640;
      this.dataset = {}; this.attrs = new Map(); this.isConnected = false;
    }
    get attributes() { return [...this.attrs].map(([name, value]) => ({ name, value })); }
    setAttribute(name, value) {
      this.attrs.set(name, value);
      if (name === "data-visual-url") this.dataset.visualUrl = value;
      if (name === "data-visual-mounted") this.dataset.visualMounted = value;
    }
    removeAttribute(name) {
      this.attrs.delete(name);
      if (name === "data-visual-url") delete this.dataset.visualUrl;
      if (name === "data-visual-mounted") delete this.dataset.visualMounted;
    }
    replaceWith(next) { this.isConnected = false; next.isConnected = true; root.current = next; }
    cloneNode() { const next = new Node(); next.src = this.src; return next; }
    async decode() {}
  }
  context.Image = Node;
  context.$$ = () => [root.current];
  context.page = "editor";
  root.current = new Node();
  root.current.isConnected = true;
  root.current.setAttribute("data-visual-url", url);
  root.current.setAttribute("title", "Preview unavailable. Reopen this view to retry.");
  visuals.mount(root);
  await visuals.load(url).ready;
  await new Promise((resolve) => setImmediate(resolve));
  const first = root.current;
  assert.equal(first.dataset.visualMounted, "true");
  assert.equal(first.attrs.has("title"),false,"a loaded photo must not inherit an earlier failure");
  assert.equal(requests.length, 1);
  context.model.version = "unrelated-save";
  visuals.mount(root);
  assert.equal(root.current, first);
  assert.equal(requests.length, 1);
  context.model.visual_sources.p = "replacement-at-same-path";
  visuals.mount(root);
  await visuals.load(url).ready;
  await new Promise((resolve) => setImmediate(resolve));
  assert.notEqual(root.current, first);
  assert.equal(first.isConnected, false);
  assert.equal(root.current.dataset.visualUrl, url);
  assert.equal(root.current.dataset.visualMounted, "true");
  assert.equal(requests.length, 2);
});

test("a delayed Production response cannot fill the old cache slot after a photo change", async () => {
  const { visuals, context } = cache();
  const url = "/campaigns/campaign/sources/p/1x1";
  const previous = visuals.load(url);
  context.model.visual_sources.p = "new-photo";
  const current = visuals.load(url);
  await assert.rejects(previous.ready, /superseded/);
  await current.ready;
  assert.equal(visuals.load(url), current);
  context.model.value = { products: [{ id: "p", source: { role: "prepared_product" } }] };
  assert.notEqual(visuals.load(url), current);
});

test("a reload pauses queued thumbnails and a restored page can resume them", async () => {
  const { visuals, context, requests } = cache();
  context.window.beforeunload();
  const queued = visuals.load(visual());
  context.window.pagehide();
  assert.equal(visuals.leaving, true);
  assert.equal(requests.length, 0);
  context.window.pageshow();
  assert.equal(visuals.leaving, false);
  await queued.ready;
  assert.equal(requests.length, 1);
});

test("no timer resumes a slow unload, but staying and interacting resumes the queue", async () => {
  const { visuals, context, requests } = cache();
  context.setTimeout = () => assert.fail("a timeout cannot tell if navigation was cancelled");
  const event = { defaultPrevented: false };
  context.window.beforeunload(event);
  assert.equal(visuals.leaving, true);
  // A later listener detects dirty edits and requests a leave prompt.
  event.defaultPrevented = true;
  assert.equal(visuals.leaving, false);
  const queued = visuals.load(visual());
  assert.equal(requests.length, 0);
  // The browser also marks an accepted Leave prompt as defaultPrevented.
  // Scrolling the outgoing gallery is not evidence that the user stayed.
  context.window.wheel?.();
  context.window.touchstart?.();
  assert.equal(requests.length, 0);
  context.window.keydown?.({ key: "ArrowLeft", isTrusted: true });
  context.window.click({ type: "click", isTrusted: true });
  context.window.input({ type: "input", isTrusted: false });
  assert.equal(requests.length, 0);
  // The trusted edit, rather than elapsed time, authorizes resumption.
  let afterEdit;
  context.setTimeout = fn => { afterEdit = fn; };
  context.window.input({ type: "input", isTrusted: true });
  assert.equal(requests.length, 0);
  afterEdit();
  await queued.ready;
  assert.equal(requests.length, 1);
  context.window.pagehide();
  const other = visuals.load(visual("v1", "9x16"));
  context.window.click({ type: "click", isTrusted: true, target: { closest: () => true } });
  assert.equal(requests.length, 1);
  context.window.pageshow();
  await other.ready;
  assert.equal(requests.length, 2);
});

test("input on the outgoing page cannot restart reads during a slow reload", async () => {
  const { visuals, context, requests } = cache();
  context.window.beforeunload({ defaultPrevented: false });
  const queued = visuals.load(visual());
  for (const type of ["wheel", "click", "keydown", "touchstart"])
    context.window[type]?.();
  assert.equal(requests.length, 0);
  context.window.pageshow();
  await queued.ready;
  assert.equal(requests.length, 1);
});

test("a retained page can resume previews by activating a control without editing", async () => {
  const { visuals, context, requests } = cache();
  context.window.beforeunload({ defaultPrevented: true });
  const queued = visuals.load(visual());
  context.window.click({ type: "click", isTrusted: true, target: { closest: () => true } });
  await queued.ready;
  assert.equal(requests.length, 1);
});

test("visible previews start in reading order and promote pending prefetch only once", async () => {
  const { visuals, context } = cache();
  const requests = [], releases = [];
  const response = { ok: true, blob: async () => ({ type: "image/png", size: 64 }) };
  context.fetch = async url => {
    requests.push(url);
    if (url.startsWith("/pending/")) await new Promise(resolve => releases.push(resolve));
    return response;
  };
  const loading = [1, 2, 3].map(n => visuals.load("/pending/" + n));
  const later = visuals.load("/later"), queued = visuals.load("/queued");
  const first = visuals.load("/first", true);
  assert.equal(queued, visuals.load("/queued", true));
  const last = visuals.load("/last", true);
  releases.forEach(resolve => resolve());
  await Promise.all([...loading, later, queued, first, last].map(entry => entry.ready));
  assert.deepEqual(requests.slice(3), ["/first", "/queued", "/last", "/later"]);
});

test("Production waits for a current estimate before fetching Studio previews", async () => {
  const { visuals, context, requests } = cache();
  let timer, status = "pending";
  Object.assign(context, {
    $$: () => [], page: "production", studioWorkspace: null,
    MARKET: { en: "en-US" }, lang: "en",
    currentPreparation: () => ({ status }),
    setTimeout: fn => { timer = fn; },
  });
  const output = context.model.manifest.outputs[0];
  output.gallery_url = visual();
  visuals.mount({});
  timer();
  assert.deepEqual(requests, []);
  status = "error";
  context.model.unplanned_draft = true;
  visuals.mount({});
  timer();
  assert.deepEqual(requests, []);
  status = "ready";
  context.model.unplanned_draft = false;
  output.gallery_url = visual("v2");
  visuals.mount({});
  timer();
  assert.deepEqual(requests, [visual("v2")]);
});

test("Production does not prefetch old formats during a product edit or save", async () => {
  const { visuals, context, requests } = cache();
  let timer, phase = "saved";
  Object.assign(context, {
    $$: () => [], page: "production", studioWorkspace: null, modal: "product",
    MARKET: { en: "en-US" }, lang: "en", getSaveState: () => ({phase}),
    currentPreparation: () => null, setTimeout: fn => { timer = fn; },
  });
  context.model.manifest.outputs[0].gallery_url = visual();
  visuals.mount({});
  timer();
  assert.deepEqual(requests, []);
  context.modal = "";
  phase = "saving";
  visuals.mount({});
  timer();
  assert.deepEqual(requests, []);
  phase = "saved";
  visuals.mount({});
  timer();
  assert.deepEqual(requests, [visual()]);
});

test("queued gallery images lose priority when Production replaces the gallery", async () => {
  const { visuals, context, requests } = cache();
  context.page = "review";
  context.window.beforeunload();
  const queued = visuals.load(visual(), true);
  context.page = "production";
  context.getSaveState = () => ({phase:"saving"});
  context.window.pageshow();
  await assert.rejects(queued.ready, /superseded/);
  assert.deepEqual(requests, []);
});

test("a failed preview updates a mounted live region once and a new view clears it", async () => {
  const { visuals, context } = cache();
  let text = "", changes = 0, announcements = 0, spoken = "";
  const live = {
    get textContent() { return spoken; },
    set textContent(value) { spoken = value; announcements++; },
  };
  context.document = {getElementById:id=>id==="preview-status" ? live : null};
  const advice = {
    get textContent() { return text; },
    set textContent(v) { text = v; changes++; },
  };
  const images = [1,2].map(n=>({isConnected:true,dataset:{visualUrl:"/failure.png?"+n}}));
  const root = {querySelector(selector) {
    if (selector === ".pr-preview-advice") return advice;
    return images.find(i=>i.title);
  }};
  context.$$ = () => images;
  context.page = "editor";
  visuals.mount(root);
  assert.equal(text,"");
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(changes,1);
  assert.match(text,/Reopen this view/);
  assert.equal(spoken,text);
  // Replacing the gallery during one outage does not repeat the announcement.
  text = "";
  visuals.mount(root);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(announcements,1);
  assert.equal(spoken,text);
  images.length = 0;
  visuals.mount(root);
  assert.equal(spoken,"");
  assert.equal(text,"");
});

test("a stale campaign gives the correct recovery advice even with a separate thumbnail outage", async () => {
  const { visuals, context } = cache();
  context.page = "editor";
  context.model.version = "v1";
  const hint = "This campaign changed. Reload the page to see the latest previews.";
  const advice = {}, live = {};
  const images = [visual(), visual("v1", "9x16")].map(visualUrl => ({
    isConnected: true, dataset: { visualUrl },
  }));
  const root = { querySelector(selector) {
    if (selector === ".pr-preview-advice") return advice;
    return images.find(image => selector.includes("[data-preview-stale]") ? image.dataset.previewStale : image.title);
  }};
  context.document = { getElementById: () => live };
  context.$$ = () => images;
  context.fetch = async url => ({
    ok: false, status: 409,
    json: async () => ({ code: url.includes("/1x1?") ? "source" : "composition_conflict" }),
  });
  visuals.mount(root);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(images[0].title, /Reopen this view/);
  assert.equal(images[1].title, hint);
  assert.equal(advice.textContent, hint);
  assert.equal(live.textContent, hint);
  images.pop();
  visuals.mount(root);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(live.textContent, hint);
  context.model.version = "v2";
  visuals.mount(root);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(live.textContent, /Reopen this view/);
});

test("a warm gallery checks only the saved marker and ignores checks for an old version", async () => {
  const {visuals, context} = cache();
  const live = {}, advice = {}, reads = [];
  const root = {querySelector: selector => selector === ".pr-preview-advice" ? advice : null};
  Object.assign(context, {
    page: "review", reviewTab: "all", document: {getElementById: () => live}, $$: () => [],
    studioWorkspace: null, MARKET: {en: "en-US"}, lang: "en",
    fetch: (url, options) => new Promise(resolve => {
      reads.push({url, cache: options.cache, finish: version =>
        resolve({ok: true, json: async () => ({version})})});
    }),
  });
  context.model.version = "v1";
  visuals.mount(root);
  visuals.mount(root);
  await Promise.resolve();
  assert.equal(reads.length, 1);
  assert.equal(reads[0].url, "/api/motif/campaigns/campaign/preview-version");
  assert.equal(reads[0].cache, "no-store");
  context.model.version = "v2";
  visuals.mount(root);
  await Promise.resolve();
  reads[0].finish("v3");
  reads[1].finish("v2");
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(!advice.textContent);
  context.window.focus();
  context.window.online();
  context.window.focus();
  await Promise.resolve();
  reads[2].finish("v3");
  await new Promise(resolve => setImmediate(resolve));
  assert.match(advice.textContent, /Reload the page/);
  advice.textContent = "";
  visuals.mount(root);
  await Promise.resolve();
  assert.equal(reads.length, 3);
  assert.equal(advice.textContent, live.textContent);
  assert.match(advice.textContent, /Reload the page/);
  context.C.id = "other";
  visuals.mount(root);
  await Promise.resolve();
  reads[3].finish("v2");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(live.textContent, "");
});

test("a known gallery conflict stops queued and repeated stale requests until the version changes", async () => {
  const {visuals, context} = cache();
  const sent = [];
  context.model.version = "v1";
  context.fetch = async url => {
    sent.push(url);
    return {ok: false, status: 409, json: async () => ({code: "composition_conflict"})};
  };
  const again = () => Promise.allSettled(Array.from({length: 20}, (_, i) =>
    visuals.load(visual("v1", "1x1") + "&n=" + i, true).ready));
  await again();
  assert.equal(sent.length, 3);
  await again();
  assert.equal(sent.length, 3);
  context.model.version = "v2";
  await assert.rejects(visuals.load(visual("v2"), true).ready);
  assert.equal(sent.length,4);
  assert.ok(sent.at(-1).includes("/composition/v2/"));
});

test("incoming preview reads wait for a retained document to resume", async () => {
  const { visuals, context } = cache();
  assert.equal(visuals.pendingResume, null);
  context.window.beforeunload({ defaultPrevented: true });
  const pause = visuals.pendingResume;
  assert.ok(pause);
  context.window.pagehide();
  assert.equal(visuals.pendingResume, pause);
  context.window.click({ type: "click", isTrusted: true, target: { closest: () => true } });
  assert.equal(visuals.pendingResume, pause);
  context.window.pageshow({ persisted: true });
  await pause;
  assert.equal(visuals.pendingResume, null);
});

test("a missing marker leaves cached tiles unverified until the next check", async () => {
  const { visuals, context } = cache();
  const advice = {}, live = {};
  const root = { querySelector: s => s === ".pr-preview-advice" ? advice : null };
  Object.assign(context, {
    page: "review", reviewTab: "all", document: { getElementById: () => live }, $$: () => [],
    studioWorkspace: null, MARKET: { en: "en-US" }, lang: "en",
    fetch: async () => ({ ok: false, status: 503 }),
  });
  context.model.version = "v1";
  visuals.mount(root);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(advice.textContent, /couldn’t check for changes/);
  assert.match(advice.textContent, /reconnect/);
  assert.equal(live.textContent, advice.textContent);
  context.fetch = async () => ({ ok: true, json: async () => ({ version: "v1" }) });
  context.window.online();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(advice.textContent, "");
  assert.equal(live.textContent, "");
});

test("resuming after a canceled reload cannot release a later navigation", async () => {
  const { visuals, context } = cache();
  let afterEdit;
  context.setTimeout = fn => { afterEdit = fn; };
  context.window.beforeunload({ defaultPrevented: true });
  const paused = visuals.pendingResume;
  context.window.input({ type: "input", isTrusted: true });
  context.window.beforeunload({ defaultPrevented: true });
  afterEdit();
  assert.equal(visuals.pendingResume, paused);
  context.window.pageshow();
  await paused;
});

test("a cached gallery opened by the first click after a canceled reload checks the version once", async () => {
  const { visuals, context } = cache();
  const advice = {}, live = {};
  const root = { querySelector: s => s === ".pr-preview-advice" ? advice : null };
  let checks = 0;
  Object.assign(context, {
    page: "review", reviewTab: "all", document: { getElementById: () => live }, $$: () => [],
    studioWorkspace: null, MARKET: { en: "en-US" }, lang: "en",
    fetch: async () => { checks++; return { ok: true, json: async () => ({ version: "v2" }) }; },
  });
  context.model.version = "v1";
  context.window.beforeunload({ defaultPrevented: true });
  const resumed = visuals.pendingResume;
  context.window.click({ type: "click", isTrusted: true, target: { closest: () => true } });
  visuals.mount(root);
  await resumed;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(checks, 1);
  assert.match(advice.textContent, /Reload the page/);
  assert.equal(live.textContent, advice.textContent);
});

test("synchronous gallery focus events share a check, while a later focus checks again", async () => {
  const {visuals, context} = cache();
  const reads = [], advice = {};
  const root = {querySelector: s => s === ".pr-preview-advice" ? advice : null};
  Object.assign(context, {
    page: "review", reviewTab: "all", document: {getElementById: () => null}, $$: () => [],
    studioWorkspace: null, MARKET: {en: "en-US"}, lang: "en",
    fetch: () => new Promise(resolve => reads.push(() =>
      resolve({ok: true, json: async () => ({version: "v1"})}))),
  });
  context.model.version = "v1";
  visuals.mount(root);
  await Promise.resolve();
  reads[0]();
  await new Promise(resolve => setImmediate(resolve));
  context.window.focus();
  context.window.focus();
  context.window.online();
  await Promise.resolve();
  reads[1]();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads.length, 2);
  context.window.focus();
  await Promise.resolve();
  assert.equal(reads.length, 3);
  context.window.focus();
  await Promise.resolve();
  reads[2]();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads.length, 4);
  reads[3]();
});

test('a pending Campaign save can resume preview reads after canceling Reload and waiting', async () => {
  const { visuals, context } = cache();
  context.page = 'campaign';
  context.window.beforeunload({defaultPrevented:false});
  visuals.campaignSaveSettled();
  assert.ok(visuals.pendingResume);
  context.window.beforeunload({defaultPrevented:true});
  const pause = visuals.pendingResume;
  visuals.campaignSaveSettled();
  assert.equal(visuals.pendingResume, null);
  await pause;
  context.window.beforeunload({defaultPrevented:true});
  context.window.pagehide();
  visuals.campaignSaveSettled();
  assert.ok(visuals.pendingResume);
});
