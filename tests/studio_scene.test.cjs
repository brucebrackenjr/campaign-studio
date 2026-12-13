const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const geometry = require("../src/campaign_studio/static/motif/scene-geometry.js");

const scripts = path.join(__dirname, "../src/campaign_studio/static/motif");
const tick = () => new Promise((resolve) => setImmediate(resolve));
const plain = (value) => JSON.parse(JSON.stringify(value));

function harness(t) {
  const requests = [], phases = [], messages = [], timers = new Map();
  let timerId = 0;
  const globals = {
    structuredClone, AbortController,
    copy: structuredClone,
    console,
    setTimeout(callback) { timers.set(++timerId, callback); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    studioWorkspace: null,
    model: { version: "v1", output_brief: { brand: {} }, metadata: { creatives: {} } },
    saveProject: async () => true,
    getSaveState: () => null,
    refreshStudioTargets: () => {},
    paintWordingAvailability: () => {},
    MotifTextLimits: { issue: () => null },
    MotifSceneGeometry: geometry,
    MotifManipulation: require("../src/campaign_studio/static/motif/direct-manipulation.js"),
    api: (requestPath, request) => new Promise((resolve, reject) => {
      requests.push({ path: requestPath, request: structuredClone(request), resolve, reject });
    }),
    useData(data) { globals.model = data; },
    recordPhase(state) { phases.push(state); },
    readLocalSession: async () => ({sameWorkspace: true, token: "current"}),
    $(selector) {
      if (selector === 'meta[name="campaign-token"]') return {};
      if (selector === 'meta[name="campaign-workspace-name"]') return null;
      throw new Error("Unexpected DOM access in state-only test");
    },
  };
  const context = vm.createContext(globals);
  for (const file of ["framing.js", "studio-autosave.js", "studio-scene.js"])
    vm.runInContext(fs.readFileSync(path.join(scripts, file), "utf8"), context, { filename: file });
  vm.runInContext("this.Scene = StudioScene; paintStudioSave = recordPhase;", context);
  const scene = Object.create(context.Scene.prototype);
  scene.owner = { campaign: "campaign", mode: "text", root: {} };
  scene.product = "p"; scene.market = "en-US"; scene.format = 0;
  scene.size = { ratio: "1:1", w: 1080, h: 1080 };
  scene.target = "p/en-US/1x1"; scene.selected = "message";
  scene.current = () => true;
  scene.sequence = 0; scene.blocks = {}; scene.brand = {};
  scene.state = {
    framing: { zoom: 1, focal_x: 0.5, focal_y: 0.5, text_placements: {}, logo_placement: null },
    values: { message: "Old", cta: "Go" }, scopes: {}, pendingStyles: {},
    asset: null, description: "",
  };
  scene.saved = structuredClone(scene.state);
  for (const method of ["paint", "paintControlsState", "textControls", "publishThumbnail"])
    scene[method] = () => {};
  scene.status = (message, retry) => messages.push({ message, retry });
  scene.createSaveQueue();
  t.after(() => scene.queue.stop());
  const acknowledge = (index, version, metadata = {}) => requests[index].resolve({
    version, output_brief: { brand: {} }, metadata: { creatives: metadata },
  });
  return { scene, requests, phases, messages, globals, context, acknowledge, timers };
}

function keyEvent(key, { shift = false, target = "canvas", corner } = {}) {
  return {
    key, shiftKey: shift, prevented: false, stopped: false,
    target: { closest(selector) {
      if (selector === ".ws-scene-safety" && target === "safety") return {};
      if (selector === "[data-mf-corner]" && corner) return { dataset: { mfCorner: corner } };
      return null;
    } },
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; },
  };
}

test("a loaded logo updates Reset in the existing controls, including when no logo is returned", async (t) => {
  for (const hasLogo of [true, false]) {
    const { scene, context, globals, requests } = harness(t);
    const reset = { disabled: hasLogo };
    scene.owner.mode = "logo";
    scene.paintControlsState = context.Scene.prototype.paintControlsState;
    globals.model.output_brief.markets = { "en-US": {} };
    globals.$ = selector => selector === '[data-scene-action="reset-logo"]' ? reset : null;
    scene.resource = async () => ({});
    const loading = scene.refresh(); await tick();
    assert.equal(reset.disabled, hasLogo, "control remains unchanged while the packet is pending");
    requests[0].resolve({
      source: { url: "/source.png", key: "source" },
      logo: hasLogo ? { url: "/logo.png", key: "logo" } : null,
      text_blocks: {}, findings: [],
    });
    await loading;
    assert.equal(scene.ready, true);
    assert.equal(reset.disabled, !hasLogo, "the already-mounted button follows loaded logo availability");
    assert.equal(requests.length, 1, "updating Reset does not save or request another preview");
  }
});

test("an in-flight logo save preserves later text and framing changes across tool selection", async (t) => {
  const { scene, requests, acknowledge } = harness(t);
  scene.owner.mode = "logo";
  scene.state.framing.logo_placement = { left: 0.1, top: 0.2, width: 0.3 };
  const saving = scene.queue.flush(); await tick();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].request.revision_id, "v1");
  scene.owner.mode = "text";
  scene.state.values.message = "New headline";
  scene.state.scopes.message = { kind: "product", sequence: 1 };
  scene.state.framing.zoom = 1.2;
  acknowledge(0, "v2"); await tick();
  assert.equal(scene.state.values.message, "New headline");
  assert.equal(requests.length, 2);
  assert.equal(requests[1].request.revision_id, "v2");
  assert.equal(requests[1].request.values.message, "New headline");
  assert.equal(requests[1].request.framing.zoom, 1.2);
  assert.deepEqual(plain(requests[1].request.framing.logo_placement), { left: 0.1, top: 0.2, width: 0.3 });
  acknowledge(1, "v3"); await saving;
  assert.equal(scene.queue.dirty(), false);
});

test("uncertain retry keeps the exact description request and sends newer CTA only after acknowledgement", async (t) => {
  const { scene, requests, acknowledge } = harness(t);
  scene.state.description = "A useful description";
  const failing = scene.queue.flush(); await tick();
  requests[0].reject(new Error("Response lost"));
  await assert.rejects(failing, /Response lost/);
  const original = structuredClone(requests[0].request);
  scene.state.values.cta = "Later CTA";
  scene.state.scopes.cta = { kind: "product", sequence: 1 };
  const retry = scene.queue.flush(); await tick();
  assert.deepEqual(requests[1].request, original);
  acknowledge(1, "v2", { [scene.target]: { version: 1 } }); await tick();
  assert.equal(requests[2].request.revision_id, "v2");
  assert.equal(requests[2].request.values.cta, "Later CTA");
  assert.equal(requests[2].request.description_edit, undefined);
  acknowledge(2, "v3", { [scene.target]: { version: 1 } }); await retry;
  assert.equal(scene.queue.dirty(), false);
});

test("a departing editor defers the background preview without blocking layout reads", async (t) => {
  const { scene, timers } = harness(t);
  let reads = 0;
  scene.refresh = () => { reads++; };
  scene.departure = {};
  scene.schedulePreview();
  await timers.get(scene.previewTimer)();
  assert.equal(reads, 0);
  assert.equal(scene.departure.preview, true);
  scene.refresh();
  assert.equal(reads, 1);
});

test("a stale-version refusal pauses saves without dropping cross-tool input", async (t) => {
  const { scene, requests, phases, timers } = harness(t);
  scene.state.framing.zoom = 1.3;
  const failing = scene.queue.flush(); await tick();
  requests[0].reject(Object.assign(new Error("Changed in another tab"), { status: 409 }));
  await assert.rejects(failing, /another tab/);
  scene.owner.mode = "text"; scene.state.values.message = "Keep my typing";
  assert.equal(await scene.queue.flush(), false);
  scene.schedulePreview();
  const preview = timers.get(scene.previewTimer)();
  assert.equal(requests.length, 1);
  await preview;
  assert.equal(scene.queue.dirty(), true);
  assert.equal(scene.state.values.message, "Keep my typing");
  assert.equal(phases.at(-1).phase, "conflict");
});

test("style chosen before geometry is dirty, survives preview failure, and saves after recovery", async (t) => {
  const { scene, requests, messages, acknowledge } = harness(t);
  scene.style({ font_id: "barlow_condensed", color: "#112233" });
  assert.equal(scene.queue.dirty(), true);
  assert.deepEqual(plain(scene.state.pendingStyles.message), { font_id: "barlow_condensed", color: "#112233" });
  assert.equal(scene.rasterDirty, true);
  scene.refresh = async () => { scene.previewError = new Error("Preview offline"); };
  await assert.rejects(scene.queue.flush(), /Retry the preview/);
  assert.equal(requests.length, 0);
  assert.equal(scene.queue.dirty(), true);
  assert.equal(messages.at(-1).retry, true);
  scene.refresh = async () => {
    scene.previewError = null;
    scene.state.framing.text_placements.message = {
      left: 0.1, top: 0.2, width: 0.6, font_size: 40, ...scene.pendingStyles.message,
    };
    delete scene.pendingStyles.message;
  };
  const saving = scene.queue.flush(); await tick();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].request.framing.text_placements.message.font_id, "barlow_condensed");
  assert.equal(requests[0].request.framing.text_placements.message.color, "#112233");
  acknowledge(0, "v2"); await saving;
  assert.equal(scene.queue.dirty(), false);
});

test("save preparation waits for a current geometry packet after the first is superseded", async (t) => {
  const { scene, requests, acknowledge } = harness(t);
  scene.style({ font_id: "barlow_condensed" });
  let reads = 0;
  scene.refresh = async () => {
    if (++reads === 1) return;
    scene.state.framing.text_placements.message = {
      left: 0.1, top: 0.2, width: 0.6, font_size: 40, ...scene.pendingStyles.message,
    };
    delete scene.pendingStyles.message;
  };
  const saving = scene.queue.flush(); await tick();
  assert.equal(reads, 2);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].request.framing.text_placements.message.font_id, "barlow_condensed");
  acknowledge(0, "v2"); await saving;
});

test("a pending text raster cannot publish an old thumbnail as the new composition", (t) => {
  const { scene, context, globals } = harness(t);
  scene.ready = true; scene.rasterDirty = true;
  scene.owner.localThumbnail = { signature: "previous", pixels: "previous words" };
  let domAccess = false;
  globals.$ = () => { domAccess = true; throw new Error("Must not publish old pixels"); };
  context.Scene.prototype.publishThumbnail.call(scene);
  assert.equal(domAccess, false);
  assert.deepEqual(scene.owner.localThumbnail, { signature: "previous", pixels: "previous words" });
});

test("a completed resize may publish provisional pixels but only the exact raster receives a current signature", (t) => {
  const { scene, context, globals } = harness(t);
  scene.ready = true; scene.rasterDirty = true;
  let drawings = 0;
  const canvas = { getContext: () => ({ drawImage: () => { drawings++; } }) };
  const slot = { querySelector: () => canvas };
  const button = { title: "Preview unavailable.", removeAttribute(name) { delete this[name]; } };
  const pending = { sequence: 2, pending: "/old-thumbnail", signature: "old" };
  scene.owner.thumbnails = new Map([[button, pending]]);
  globals.$ = (selector) => selector === ".ws-thumb" ? slot : button;
  globals.studioVisualTarget = () => "current-target";
  globals.studioThumbnailSignature = () => "exact-current-signature";
  globals.outputFor = () => ({});
  globals.currentProduct = 0; globals.lang = "en";
  context.Scene.prototype.publishThumbnail.call(scene);
  assert.equal(drawings, 0, "ordinary wording/font changes cannot publish a stale raster");
  context.Scene.prototype.publishThumbnail.call(scene, { provisional: true });
  assert.equal(button.title, undefined);
  assert.equal(drawings, 1);
  assert.equal(scene.owner.localThumbnail.signature, null);
  assert.equal(pending.signature, null);
  assert.equal(pending.pending, null);
  assert.equal(pending.sequence, 3, "late image requests cannot replace the provisional canvas");
  scene.rasterDirty = false;
  context.Scene.prototype.publishThumbnail.call(scene);
  assert.equal(drawings, 2);
  assert.equal(scene.owner.localThumbnail.signature, "exact-current-signature");
  assert.equal(pending.signature, "exact-current-signature");
});

test("apply-all remains field-specific and later ordinary typing returns to product scope", (t) => {
  const { scene } = harness(t);
  scene.state.scopes.message = { kind: "all_products", sequence: 1 };
  let request = scene.body();
  assert.deepEqual(plain(request.values), { message: "Old" });
  assert.deepEqual(plain(request.field_scopes), { message: "all_products" });
  scene.saved = structuredClone(scene.state);
  scene.state.values.message = "One product";
  scene.state.scopes.message = { kind: "product", sequence: 2 };
  request = scene.body();
  assert.deepEqual(plain(request.values), { message: "One product" });
  assert.deepEqual(plain(request.field_scopes), { message: "product" });
  assert.equal(request.framing, undefined);
});

test("an unchanged native change event preserves apply-all scope and the pending save sequence", (t) => {
  const { scene } = harness(t);
  scene.scopeSequence = 7;
  scene.sequence = 12;
  scene.state.scopes.message = { kind: "all_products", sequence: 7 };
  const before = structuredClone(scene.state);
  let stopped = false;
  scene.input({
    type: "change",
    target: { dataset: { mfValue: "message" }, value: scene.state.values.message, matches: () => false },
    stopPropagation() { stopped = true; },
  });
  assert.equal(stopped, true);
  assert.deepEqual(plain(scene.state), before);
  assert.equal(scene.scopeSequence, 7);
  assert.equal(scene.sequence, 12);
  assert.equal(scene.body().field_scopes.message, "all_products");
  scene.input({
    type: "input",
    target: { dataset: { mfValue: "message" }, value: "New typing", matches: () => false },
    stopPropagation() {},
  });
  assert.deepEqual(plain(scene.state.scopes.message), { kind: "product", sequence: 8 });
  assert.equal(scene.sequence, 13);
});

test("text bounds outrank neighboring text padding and real overlaps follow paint order", (t) => {
  const { scene } = harness(t);
  scene.output = { getBoundingClientRect: () => ({ width: 540, height: 540 }) };
  scene.textBounds = (id) => id === "cta" ? [100, 100, 200, 110] : [0, 0, 400, 300];
  scene.logoBounds = () => [0, 0, 1080, 1080];
  const frame = scene.selectionFrame("cta");
  assert.equal(frame.height, 64);
  assert.equal(scene.hit({ x: 150, y: 105 }), "cta", "both text blocks overlap");
  assert.equal(scene.hit({ x: 150, y: 70 }), "message", "only the headline covers this point");
  assert.equal(scene.hit({ x: 20, y: 20 }), "message");
  assert.equal(scene.hit({ x: 1000, y: 1000 }), "logo");
  scene.textBounds = (id) => id === "cta" ? [100, 100, 200, 110] : null;
  assert.equal(scene.hit({ x: 150, y: 70 }), "logo", "the real logo outranks extra CTA padding");
  scene.logoBounds = () => null;
  assert.equal(scene.hit({ x: 150, y: 70 }), "cta", "padding is available on the photo");
  assert.equal(scene.hit({ x: 1000, y: 1000 }), "framing");
});

test("Story reset keeps both neighboring text blocks individually selectable", t => {
  const { scene } = harness(t);
  scene.size = { w: 1080, h: 1920 };
  scene.output = { getBoundingClientRect: () => ({ width: 262, height: 466 }) };
  scene.textBounds = id => id === "cta" ? [65, 1558, 359, 1596] : [65, 1454, 590, 1514];
  scene.logoBounds = () => null;
  assert.equal(scene.hit({ x: 327, y: 1484 }), "message");
  assert.equal(scene.hit({ x: 212, y: 1577 }), "cta");
  for (const height of [466, 568]) {
    scene.output = { getBoundingClientRect: () => ({ width: height * 9 / 16, height }) };
    const headline = scene.selectionFrame("message"), cta = scene.selectionFrame("cta");
    assert.equal(scene.selectionFrame("cta", false).height, 64);
    assert.equal(scene.selectionFrame("message", false).height, 64);
    for (const [frame, center] of [[headline, 1484], [cta, 1577]]) {
      assert.ok(frame.height >= 18 && frame.height < 64);
      assert.ok(Math.abs(frame.top + frame.height / 2 - center * height / 1920) < 5.5);
    }
    assert.ok(cta.top - 13 > 1484 * height / 1920);
    assert.ok(headline.top + headline.height + 13 < 1577 * height / 1920);
    assert.ok(cta.top + cta.height <= height);
    assert.ok(headline.top >= 0);
    assert.equal(scene.hit({ x: 212, y: 1620 }), "cta", "padding still works below the CTA");
  }
});

test("retained scene signatures preserve unaffected formats and reject changed owned image or font contents", () => {
  const context = vm.createContext({
    window: {},
    C: { id: "campaign", products: [{ id: "p" }] },
    currentProduct: 0, lang: "en", MARKET: { en: "en-US" },
    FMT: [{ ratio: "1:1" }, { ratio: "9:16" }],
    model: {
      output_brief: { products: [{ id: "p", source: { path: "same.png" }, framing: {} }], brand: {} },
      visual_sources: { p: "source-sha" }, visual_products: { p: "cutout-sha" },
      visual_logo: "logo-sha", visual_fonts: { noto_sans: "font-sha" },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(scripts, "visuals.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(scripts, "studio-workspace.js"), "utf8"), context);
  const output = { url: "/composition/v1/image", copy: { message: "Hello", cta: "Go" } };
  const signature = () => context.studioThumbnailSignature(output, 0);
  let previous = signature();
  output.url = "/composition/v2/image";
  context.model.output_brief.products[0].framing = { "en-US": { "9:16": { zoom: 1.3 } } };
  assert.equal(signature(), previous, "a Story-only edit and new save version preserve Square");
  context.model.visual_fonts.barlow_condensed = "first-use-barlow-sha";
  context.model.output_brief.products[0].framing["en-US"]["9:16"].text_placements = {
    message: { font_id: "barlow_condensed" },
  };
  assert.equal(signature(), previous, "a new font used only in Story preserves Square");
  for (const change of [
    () => { context.model.visual_sources.p = "new-source"; },
    () => { context.model.visual_products.p = "new-cutout"; },
    () => { context.model.visual_logo = "new-logo"; },
    () => { context.model.visual_fonts.noto_sans = "new-font"; },
  ]) {
    change();
    const current = signature();
    assert.notEqual(current, previous);
    previous = current;
  }
});

test("logo corner resizing publishes locally without scheduling a text raster", (t) => {
  const { scene } = harness(t);
  scene.ready = true;
  scene.owner.mode = "logo";
  scene.logo = { size: [400, 200], default_bounds: [100, 100, 300, 200] };
  scene.output = { hasPointerCapture: () => false };
  scene.rasterDirty = false;
  let previews = 0, thumbnails = 0;
  scene.schedulePreview = () => { previews++; };
  scene.publishThumbnail = () => { thumbnails++; };
  scene.keyDown(keyEvent("ArrowRight", { corner: "se", shift: true }));
  assert.ok(scene.state.framing.logo_placement.width > 200 / 1080);
  assert.equal(scene.rasterDirty, false);
  assert.equal(previews, 0);
  assert.equal(thumbnails, 1);
  scene.gesture = { id: "logo", corner: "se", pointer: 7, start: scene.readGesture("logo") };
  scene.state.framing.logo_placement.width += 0.02;
  scene.pointerEnd({ pointerId: 7 });
  assert.equal(scene.rasterDirty, false);
  assert.equal(previews, 0);
  assert.equal(thumbnails, 2);
  assert.equal(scene.queue.dirty(), true);
});

test("Framing arrow keys pan the photograph and Shift uses ten output pixels", (t) => {
  const { scene } = harness(t);
  scene.ready = true; scene.owner.mode = "framing";
  scene.layers = { source: { naturalWidth: 1920, naturalHeight: 1920 } };
  scene.state.framing.zoom = 2;
  const right = keyEvent("ArrowRight"); scene.keyDown(right);
  assert.ok(Math.abs(scene.state.framing.focal_x - (0.5 - 1 / 1080)) < 1e-12);
  const down = keyEvent("ArrowDown", { shift: true }); scene.keyDown(down);
  assert.ok(Math.abs(scene.state.framing.focal_y - (0.5 - 10 / 1080)) < 1e-12);
  assert.equal(right.prevented && down.prevented, true);
  assert.equal(scene.queue.dirty(), true);
});

test("focused safety area moves, resizes, and clamps without panning the photograph", (t) => {
  const { scene } = harness(t);
  scene.ready = true; scene.owner.mode = "framing";
  scene.sourceSubject = { left: 0.2, top: 0.3, right: 0.5, bottom: 0.6 };
  scene.state.framing.inherit_subject = true;
  scene.keyDown(keyEvent("ArrowRight", { target: "safety" }));
  assert.ok(Math.abs(scene.state.framing.subject_box.left - 0.21) < 1e-12);
  assert.deepEqual(plain({ ...scene.state.framing.subject_box, left: 0.21 }), { left: 0.21, top: 0.3, right: 0.51, bottom: 0.6 });
  scene.keyDown(keyEvent("ArrowDown", { target: "safety", shift: true }));
  assert.equal(scene.state.framing.subject_box.bottom, 0.61);
  assert.equal(scene.state.framing.focal_x, 0.5);
  assert.equal(scene.state.framing.focal_y, 0.5);
  assert.equal(scene.state.framing.inherit_subject, false);
  scene.state.framing.subject_box = { left: 0.5, top: 0.5, right: 1, bottom: 1 };
  scene.keyDown(keyEvent("ArrowRight", { target: "safety" }));
  scene.keyDown(keyEvent("ArrowDown", { target: "safety", shift: true }));
  assert.deepEqual(plain(scene.state.framing.subject_box), { left: 0.5, top: 0.5, right: 1, bottom: 1 });
});

test("Escape cancels a held layer gesture and restores its prior framing", (t) => {
  const { scene } = harness(t);
  const original = structuredClone(scene.state.framing);
  scene.gesture = { id: "logo", pointer: 7, start: { framing: original } };
  scene.state.framing.logo_placement = { left: 0.5, top: 0.5, width: 0.2 };
  scene.output = { hasPointerCapture: () => false };
  const escape = keyEvent("Escape"); scene.keyDown(escape);
  assert.equal(scene.gesture, null);
  assert.deepEqual(plain(scene.state.framing), original);
  assert.equal(escape.prevented, true);
  assert.equal(escape.stopped, true);
  assert.equal(scene.queue.dirty(), false);
  const idle = keyEvent("Escape");
  scene.keyDown(idle);
  assert.equal(idle.prevented, false);
  assert.equal(idle.stopped, false);
});

for (const arrival of ["before request", "during response"])
  test(`pending text pixels resume after a held pointer ${arrival}`, async (t) => {
    const { scene, requests, globals, timers } = harness(t);
    scene.ready = true;
    scene.rasterDirty = true;
    scene.layers = { marker: "old pixels" };
    scene.state.values.message = "New wording";
    scene.output = { hasPointerCapture: () => false };
    scene.resource = async () => ({ naturalWidth: 1080, naturalHeight: 1080 });
    globals.decodedImage = async url => ({ url });
    const packet = {
      source: { url: "/source", key: "source-sha" }, logo: null, findings: [],
      text_blocks: { message: { url: "/new-words", placement: { font_size: 40 } } },
    };
    let first;
    if (arrival === "during response") first = scene.refresh();
    scene.gesture = { id: "logo", pointer: 7, start: { framing: structuredClone(scene.state.framing) } };
    if (first) requests[0].resolve(packet);
    else first = scene.refresh();
    await first;
    assert.equal(scene.layers.marker, "old pixels", "do not replace pixels during the held gesture");
    scene.pointerEnd({ pointerId: 7 });
    assert.ok(timers.has(scene.previewTimer), "release must resume the skipped text raster");
    const refresh = timers.get(scene.previewTimer)();
    requests.at(-1).resolve(packet);
    await refresh;
    assert.equal(scene.rasterDirty, false);
    assert.equal(scene.layers.blocks.message.image.url, "/new-words");
    assert.equal(scene.state.values.message, "New wording");
  });

test("persistent resize handles announce the selected logo, headline, or CTA", (t) => {
  const { scene, globals } = harness(t);
  scene.ready = true;
  const label = { style: {}, getBoundingClientRect: () => ({ width: 70, height: 18 }) };
  scene.output = { getBoundingClientRect: () => ({ width: 400, height: 300 }) };
  const handles = ["nw", "ne", "sw", "se"].map(corner => ({
    dataset: { mfCorner: corner }, setAttribute(name, value) { this[name] = value; },
  }));
  scene.selection = { style: { setProperty(name, value) { this[name] = value; } }, classList: { toggle() {} }, setAttribute(name, value) { this[name] = value; } };
  scene.selectionFrame = () => ({ left: 20, top: 30, width: 100, height: 80 });
  globals.$ = () => label;
  globals.$$ = () => handles;
  for (const [mode, selected, name] of [["logo", "message", "Logo"], ["text", "cta", "Call to action"], ["text", "message", "Headline"]]) {
    scene.owner.mode = mode; scene.selected = selected;
    scene.paintSelection();
    assert.equal(label.textContent, name);
    assert.equal(handles[0]["aria-label"], `Resize ${name} from top left. Arrow keys resize. Shift uses ten pixels.`);
    assert.ok(handles.every(handle => handle["aria-label"].startsWith(`Resize ${name} from `)));
  }
});

test("acknowledging a lost save retries the stale preview once, with current text", async (t) => {
  const { scene, requests, acknowledge, timers } = harness(t);
  scene.state.values.message = "First edit";
  const lost = scene.queue.flush(); await tick();
  requests[0].reject(new TypeError("Reply lost"));
  await assert.rejects(lost);
  scene.state.values.message = "Latest edit";
  const preview = scene.refresh(); await tick();
  requests[1].reject(Object.assign(new Error("Stale read"), {status:409}));
  await preview;
  assert.equal(scene.rejectedPreviewVersion,"v1");
  const retry = scene.queue.flush(); await tick();
  assert.deepEqual(requests[2].request,requests[0].request);
  acknowledge(2,"v2"); await tick();
  acknowledge(3,"v3"); await retry;
  assert.equal(timers.size,1);
  const refresh = [...timers.values()][0](); await tick();
  assert.match(requests[4].path,/scene\/preview$/);
  assert.equal(requests[4].request.revision_id,"v3");
  assert.match(JSON.stringify(requests[4].request),/Latest edit/);
  scene.resource = async () => ({});
  requests[4].resolve({source:{url:"/source.png",key:"source"},logo:null,text_blocks:{},findings:[]});
  await refresh;
  assert.equal(scene.previewError,null);
  assert.equal(scene.rejectedPreviewVersion,null);
});

test("keeping a description after a photo change confirms its existing text once", async t => {
  const { scene, globals, requests, acknowledge } = harness(t);
  scene.state.description = scene.saved.description = "A red sled";
  globals.model.metadata.creatives[scene.target] = { version: 3, reset_reason: "source_changed" };
  scene.state.confirmDescription = true;
  const save = scene.queue.flush(); await tick();
  assert.deepEqual(requests[0].request.description_edit, {description:"A red sled",expected_version:3});
  acknowledge(0, "v2", {[scene.target]:{version:4,description:"A red sled",reset_reason:null}});
  await save;
  assert.equal(scene.queue.dirty(),false);
  assert.equal(scene.body(scene.state).description_edit,undefined);
});

test("completion recovers only a blocked preview whether the busy reply arrives early or late", async (t) => {
  for (const mode of ["early", "late", "conflict"]) {
    const { scene, requests, globals, timers } = harness(t);
    globals.model.output_brief.markets = { "en-US": {} };
    const loading = scene.refresh();
    if (mode !== "early") scene.productionFinished();
    requests[0].reject(Object.assign(new Error("Blocked"), { status: 409, code: mode === "conflict" ? "conflict" : "busy" }));
    await loading;
    if (mode === "early") scene.productionFinished();
    if (mode === "conflict") {
      assert.equal(timers.size, 0);
      continue;
    }
    assert.equal(timers.size, 1);
    scene.state.values.cta = "New wording";
    const retry = timers.get(scene.previewTimer)();
    assert.equal(requests[1].request.values.cta, "New wording");
    requests[1].reject(Object.assign(new Error("Still busy"), { status: 409, code: "busy" }));
    await retry;
    assert.equal(requests.length, 2);
    assert.ok(requests.every(item => item.path.endsWith("/scene/preview")));
    assert.equal(timers.size, 1, "no additional retry scheduled");
  }
});

test("the terminal poll recovers a superseded preview once in either arrival order", async (t) => {
  for (const order of ["preview first", "poll first"]) {
    const { scene, requests, globals, timers, messages, phases } = harness(t);
    globals.model.output_brief.markets = { "en-US": {} };
    globals.model.run = { id: "run" };
    globals.operation = { active: true, run_id: "run" };
    globals.model.composition_version = "c1";
    const finish = () => {
      globals.model.composition_version = "c2";
      globals.operation.active = false;
      scene.productionFinished();
    };
    const conflict = Object.assign(new Error("Another tab"), { status: 409, code: "composition_conflict" });
    const reading = scene.refresh();
    if (order === "poll first") finish();
    requests[0].reject(conflict);
    await reading;
    if (order === "preview first") {
      assert.doesNotMatch(messages.at(-1).message, /Another tab/);
      finish();
    }
    assert.equal(timers.size, 1);
    scene.state.values.cta = "Latest";
    const retry = timers.get(scene.previewTimer)();
    assert.equal(requests[1].request.values.cta, "Latest");
    requests[1].reject(conflict);
    await retry;
    scene.productionFinished();
    assert.equal(timers.size, 1, "no retry loop on the same version");
    assert.equal(phases.at(-1).phase, "conflict");
    assert.equal(phases.at(-1).error.message, "Another tab");
    assert.ok(requests.every(item => item.path.endsWith("/scene/preview")));
    assert.equal(requests.length, 2);
  }
});

test("terminal recovery leaves real conflicts, unchanged versions, and closed scenes alone", async (t) => {
  for (const mode of ["unchanged", "save conflict", "closed", "unrelated"]) {
    const { scene, requests, globals, timers } = harness(t);
    globals.model.output_brief.markets = { "en-US": {} };
    globals.model.composition_version = "c1";
    const reading = scene.refresh();
    const code = mode === "unrelated" ? "conflict" : "composition_conflict";
    requests[0].reject(Object.assign(new Error("Conflict"), { status: 409, code }));
    await reading;
    globals.model.version = "v2";
    if (mode !== "unchanged") globals.model.composition_version = "c2";
    if (mode === "save conflict") scene.queue.state = () => ({ error: { status: 409 } });
    if (mode === "closed") scene.current = () => false;
    scene.productionFinished();
    assert.equal(timers.size, 0, mode);
  }
});

test("editor labels avoid the neighboring headline, edges, and crowded artwork", () => {
  const frame = { left: 100, top: 90, width: 100, height: 30 };
  const badge = { width: 80, height: 20 }, canvas = { width: 220, height: 200 };
  const headline = { left: 40, top: 50, width: 165, height: 35 };
  assert.deepEqual(geometry.labelPosition(frame, badge, canvas, [headline]), { left: 0, top: 37 });
  const corner = { left: 195, top: 175, width: 25, height: 25 };
  assert.deepEqual(geometry.labelPosition(corner, badge, canvas, []), { left: -55, top: -27 });
  assert.equal(geometry.labelPosition({ ...canvas, left: 0, top: 0 }, badge, canvas, []), null);
});

function resetText(scene) {
  return scene.click({
    target: { closest: selector => selector === "[data-scene-action]"
      ? { dataset: { sceneAction: "reset-text" } } : null },
    preventDefault() {}, stopPropagation() {},
  });
}

test("Reset clears both styles immediately and saves the measured corner after a stale preview", async t => {
  const { scene, globals, requests, acknowledge, context } = harness(t);
  const old = { left: 0.4, top: 0.3, width: 0.5, font_id: "barlow_condensed", color: "#112233" };
  scene.state.framing.copy_placement = "top";
  scene.state.framing.text_placements = { message: old, cta: old };
  scene.state.pendingStyles.cta = { font_id: "barlow_condensed" };
  scene.blocks.message = { placement: old };
  const controls = [];
  globals.document = { activeElement: null };
  globals.$ = () => ({ contains: () => false });
  globals.$$ = () => [];
  globals.MotifEditorControls = { textStyleControls: args => controls.push(args) };
  scene.textControls = context.Scene.prototype.textControls;
  scene.resource = async () => ({});
  const response = anchor => ({
    source: {}, logo: null, framing: { copy_placement: anchor }, text_blocks: {}, findings: [],
  });
  const prior = scene.refresh();
  await resetText(scene);
  assert.deepEqual(plain(scene.state.pendingStyles), {});
  assert.deepEqual(plain(scene.state.framing.text_placements), {});
  assert.equal(controls.at(-1).fontId, "noto_sans");
  assert.equal(controls.at(-1).color, null);
  const saving = scene.queue.flush();
  requests[0].resolve(response("top"));
  await prior; await tick();
  assert.equal(requests[1].request.reset_text_layout, true);
  assert.ok(requests[1].path.endsWith("/scene/preview"));
  requests[1].resolve(response("bottom"));
  await tick();
  assert.ok(requests[2].path.endsWith("/scene/save"));
  assert.equal(requests[2].request.framing.copy_placement, "bottom");
  assert.equal(requests[2].request.reset_text_layout, undefined);
  assert.deepEqual(plain(requests[2].request.values), {});
  acknowledge(2, "v2"); await saving;
  assert.equal(scene.queue.dirty(), false);
});

test("style picked during Reset uses the new layout, even after a preview failure", async t => {
  const { scene, globals, requests, acknowledge } = harness(t);
  scene.blocks.message = { placement: { font_id: "barlow_condensed", left: 0.6 } };
  scene.resource = globals.decodedImage = async () => ({});
  await resetText(scene);
  scene.style({ color: "#223344" });
  const fail = scene.queue.flush();
  requests[0].reject(new Error("Offline"));
  await assert.rejects(fail, /Retry the preview/);
  assert.equal(requests.length, 1);
  const save = scene.queue.flush();
  const placement = { font_id: "noto_sans", left: 0.06, top: 0.7 };
  requests[1].resolve({
    source: {}, framing: { copy_placement: "bottom" },
    text_blocks: { message: { placement, url: "message" } },
  });
  await tick();
  assert.deepEqual(plain(requests[2].request.framing.text_placements.message),
    { ...placement, color: "#223344" });
  acknowledge(2, "v2"); await save;
  assert.equal(scene.queue.dirty(), false);
});

test("Story resize targets yield to adjacent ink outside the painted square", t => {
  const {scene} = harness(t);
  scene.size = { w: 1080, h: 1920 };
  scene.ready = true;
  scene.textBounds = id => id === "cta" ? [65,1525,359,1563] : [65,1454,590,1514];
  scene.output = {getBoundingClientRect: () => ({left:0,top:0,width:270,height:480}),setPointerCapture(){}};
  scene.selection = {focus(){}};
  scene.setMode = () => {};
  scene.readGesture = id => ({id});
  for (const [selected,other,corner] of [["cta","message","ne"],["message","cta","sw"]]) {
    scene.selected = selected;
    const bounds = scene.textBounds(selected), frame = scene.selectionFrame(selected);
    assert.ok(frame.left + 6 <= bounds[0] / 4);
    assert.ok(frame.left + frame.width - 6 >= bounds[2] / 4);
    const y = scene.textBounds(other)[1] / 4 + 5;
    for (const offset of [10,0]) {
      const handle = {dataset:{mfCorner:corner},focus(){},
        closest: s => s === "[data-mf-corner]" ? handle : null,
        getBoundingClientRect: () => ({left:50-13,top:y-offset-13,width:26,height:26})};
      scene.pointerDown({button:0,target:handle,clientX:50,clientY:y,preventDefault(){},stopPropagation(){}});
      assert.equal(scene.gesture.id, offset ? other : selected);
      assert.equal(!!scene.gesture.corner, !offset);
    }
  }
});

test("Framing reports individually positioned text instead of the unused corner", t => {
  const { scene, context, globals } = harness(t);
  const anchor = {};
  globals.$ = key => key === "#scene-copy-placement" ? anchor : null;
  globals.model.output_brief.markets = {};
  scene.state.framing.copy_placement = "bottom";
  scene.state.framing.text_placements = { message: { top: 0.2 } };
  context.Scene.prototype.paintControlsState.call(scene);
  assert.deepEqual(anchor, { value: "custom", disabled: true });
  scene.state.framing.text_placements = {};
  context.Scene.prototype.paintControlsState.call(scene);
  assert.deepEqual(anchor, { value: "bottom", disabled: false });
});

test("a reset Story logo stays draggable under headline and corner padding", t => {
  const { scene } = harness(t);
  scene.size = { w: 1080, h: 1920 };
  scene.ready = true;
  scene.output = { getBoundingClientRect: () => ({left:0,top:0,width:235,height:418}), setPointerCapture(){} };
  scene.selection = { focus(){} };
  scene.textBounds = id => id === "cta" ? [65,401,359,439] : [65,297,590,357];
  scene.logoBounds = () => [65,67,475,243];
  scene.readGesture = id => ({id});
  scene.setMode = () => {};
  scene.selected = "message";
  assert.equal(scene.hit({x:270, y:155}), "logo");
  for (const offset of [10, 0]) {
    const handle = {dataset:{mfCorner:"nw"},focus(){},
      closest: s => s === "[data-mf-corner]" ? handle : null,
      getBoundingClientRect: () => ({left:18-13,top:32-offset-13,width:26,height:26})};
    scene.pointerDown({button:0,target:handle,clientX:18,clientY:32,preventDefault(){},stopPropagation(){}});
    assert.equal(scene.gesture.id, offset ? "logo" : "message");
    assert.equal(!!scene.gesture.corner, !offset);
  }
});

test("a tight Story outline clears the adjacent artwork and keeps separate handles", t => {
  const { scene } = harness(t);
  scene.size = { w: 1080, h: 1920 };
  const logo = [65,67,475,243], headline = [65,297,590,357], cta = [65,401,359,439];
  scene.textBounds = id => id === "cta" ? cta : headline;
  scene.logoBounds = () => logo;
  for (const height of [418,466,568]) {
    const scale = height / 1920;
    scene.output = { getBoundingClientRect: () => ({width:1080 * scale,height}) };
    const brand = scene.selectionFrame("logo"), title = scene.selectionFrame("message");
    assert.ok(brand.top + brand.height + 6 < headline[1] * scale);
    // The outline is 2px wide. Its larger corner squares sit outside
    // the horizontal extent of the other layers.
    assert.ok(title.top > logo[3] * scale + 2);
    assert.ok(title.left + 6 < logo[0] * scale);
    assert.ok(title.left + title.width - 6 > logo[2] * scale);
    assert.ok(title.top + title.height + 1 < cta[1] * scale);
    assert.ok(title.top < headline[1] * scale && title.top + title.height > headline[3] * scale);
    assert.ok(brand.height >= 26 && title.height >= 18);
  }
  assert.deepEqual(logo,[65,67,475,243]);
  assert.deepEqual(headline,[65,297,590,357]);
});

test("a selection label prefers its own side over crowding the other line", () => {
  const frame = { left: 284, top: 102, width: 225, height: 49 };
  const badge = { width: 64, height: 20 }, canvas = { width: 790, height: 440 };
  const logo = { left: 275, top: 56, width: 261, height: 39 };
  const cta = { left: 284, top: 152, width: 158, height: 64 };
  assert.deepEqual(geometry.labelPosition(frame, badge, canvas, [logo, cta]), { left: 232, top: 0 });
});

test("shrinking a failed Reset panel keeps the control accessible without disturbing an active field", t => {
  const {scene, globals} = harness(t);
  const reset = {dataset:{sceneAction:"reset-text"}};
  const retry = {dataset:{sceneAction:"retry"}};
  const panel = {scrollHeight:483, clientHeight:260, scrollTop:71};
  globals.document = {body:{}};
  scene.stage = {clientWidth:512,clientHeight:350};
  scene.output = {style:{}};
  scene.paintSelection = () => {};
  scene.owner.root.querySelector = selector => selector === ".ws-control-body" ? panel : null;
  scene.state.pendingTextReset = true;
  for (const focus of [reset,retry,globals.document.body,{id:"main"}]) {
    panel.scrollTop = 71;
    globals.document.activeElement = focus;
    scene.sizeSurface();
    assert.equal(panel.scrollTop,483);
  }
  panel.scrollTop = 16;
  globals.document.activeElement = {id:"mf-word-message"};
  scene.sizeSurface();
  assert.equal(panel.scrollTop,16);
  globals.document.activeElement = reset;
  scene.state.pendingTextReset = false;
  scene.sizeSurface();
  assert.equal(panel.scrollTop,16);
});

test("stage resize updates coalesce outside observer delivery and stop on exit", t => {
  const {scene,context} = harness(t);
  let draws = 0;
  const frames = new Map();
  let nextId = 0;
  context.requestAnimationFrame = callback => { frames.set(++nextId, callback); return nextId; };
  context.cancelAnimationFrame = id => frames.delete(id);
  scene.sizeSurface = () => {draws++};
  scene.resizeObserver = {disconnect(){}};
  scene.events = {abort(){}};
  scene.scheduleSurfaceResize();
  scene.scheduleSurfaceResize();
  assert.equal(draws, 0);
  assert.equal(frames.size, 1);
  frames.get(1)();
  frames.clear();
  assert.equal(draws, 1);
  scene.scheduleSurfaceResize();
  scene.dispose();
  assert.equal(frames.size, 0);
});

test("reconnection only resends an interrupted local scene request, once and unchanged", async t => {
  const {scene,requests,acknowledge} = harness(t);
  scene.state.values.message = "A change";
  const sent = scene.queue.flush();
  await tick();
  requests[0].reject(new TypeError("Failed to fetch"));
  await assert.rejects(sent, /Lost connection/);
  scene.resumeLocalSave();
  scene.resumeLocalSave();
  await tick();
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].request, requests[0].request);
  acknowledge(1, "v2"); await tick();
  scene.resumeLocalSave(); await tick();
  assert.equal(requests.length, 2);
  scene.state.values.message = "Next";
  const conflict = scene.queue.flush(); await tick();
  requests[2].reject(Object.assign(new Error("Changed"),{status:409}));
  await assert.rejects(conflict, /Changed/);
  scene.resumeLocalSave(); await tick();
  assert.equal(requests.length, 3);
});
test("text overlap needs visible strokes at the same pixel, not intersecting padding", () => {
  const ink = [32,30,24,255], clear = [32,30,24,0], faint = [255,255,255,28];
  assert.equal(geometry.inkOverlaps([...ink,...clear], [...clear,...ink]), false);
  assert.equal(geometry.inkOverlaps(ink, faint), false);
  assert.equal(geometry.inkOverlaps([...clear,...ink], [...ink,...ink]), true);
});
test("contrast advice ignores padding and considers only the solid text strokes", () => {
  const dark = [24,30,40,255], clear = [24,30,40,0], light = [230,225,218,255];
  assert.equal(geometry.lowContrast([...dark,...dark], [...dark,...clear]),true);
  assert.equal(geometry.lowContrast([...dark,...dark], [...light,...clear]),false);
  assert.equal(geometry.lowContrast([...dark,...dark], [...light,...dark]),false);
  assert.equal(geometry.lowContrast(dark,clear),false);
});

test("a drag on visible lettering cannot move the photo while Reset measures new text bounds", async t => {
  const { scene } = harness(t);
  scene.ready = true;
  await resetText(scene);
  const before = plain(scene.state.framing);
  scene.point = () => assert.fail("Pending reset must not start a canvas gesture");
  scene.pointerDown({ button: 0, isPrimary: true, target: { closest() { return null; } } });
  scene.keyDown(keyEvent("ArrowRight"));
  assert.ok(!scene.gesture);
  assert.deepEqual(plain(scene.state.framing), before);
});

test("a superseded slow preview keeps one status until its replacement finishes", async (t) => {
  const { scene, requests, timers } = harness(t);
  const progress = { textContent: "" };
  scene.owner.root.querySelector = selector => selector === "[data-preview-wait]" ? progress : null;
  const first = scene.refresh();
  [...timers.values()][0]();
  assert.equal(progress.textContent, "Updating preview…");
  scene.sequence++;
  requests[0].reject(new TypeError("Superseded"));
  await first;
  assert.equal(progress.textContent, "Updating preview…");
  const replacement = [...timers.values()][0]();
  assert.equal(progress.textContent, "Updating preview…");
  requests[1].reject(new TypeError("Offline"));
  await replacement;
  assert.equal(progress.textContent, "");
});


test("a local disconnect retries once even if the browser never goes offline", async t => {
  for (const outcome of ["saved", "offline", "replaced", "conflict", "closed"]) {
    const {scene, requests, timers, globals, acknowledge} = harness(t);
    scene.state.values.message = "Keep the edit";
    const sent = scene.queue.flush(); await tick();
    requests[0].reject(new TypeError("No reply"));
    await assert.rejects(sent, /Lost connection/);
    assert.equal(timers.size, 1);
    if (outcome === "replaced") globals.readLocalSession = async () => ({sameWorkspace: false});
    if (outcome === "closed") {
      scene.events = {abort(){}};
      scene.resizeObserver = {disconnect(){}};
      scene.dispose();
      assert.equal(timers.size, 0);
      continue;
    }
    [...timers.values()][0](); await tick();
    if (outcome === "replaced") {
      assert.equal(requests.length, 1);
      assert.match(scene.queue.state().error.message, /workspace changed/);
    } else {
      assert.equal(requests.length, 2);
      assert.deepEqual(requests[1].request, requests[0].request);
      if (outcome === "saved") acknowledge(1, "v2");
      if (outcome === "offline") requests[1].reject(new TypeError("Still down"));
      if (outcome === "conflict") requests[1].reject(Object.assign(new Error("Stale"),{status:409}));
      await tick();
    }
    assert.equal(scene.queue.dirty(), outcome !== "saved");
    assert.equal(timers.size, 0);
  }
});

test("a mouse move with no buttons finishes a captured drag at its last held position", t => {
  const {scene} = harness(t);
  scene.output = {hasPointerCapture: () => false};
  scene.gesture = {pointer: 7, id: "cta", point:{x:0,y:0}};
  scene.state.framing.text_placements.cta = {left:0,top:0.7};
  scene.point = () => assert.fail("unheld pointer coordinates must be ignored");
  const changes = [];
  scene.changed = change => changes.push(change);
  const released = {pointerId:7, pointerType:"mouse", buttons:0, clientX:0, clientY:-85};
  scene.pointerMove({...released, pointerId:8});
  assert.equal(changes.length, 0);
  scene.pointerMove(released);
  scene.pointerEnd(released);
  assert.equal(scene.gesture, null);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].immediate, true);
  assert.equal(scene.state.framing.text_placements.cta.top, 0.7);
});

function expiredScene() {
  return Object.assign(new Error("Refresh this page before taking an action."), {status:403, code:"session"});
}

test("Studio renews a rejected save once, for the same scene and revision only", async t => {
  for (const outcome of ["saved", "replaced", "closed", "offline", "expired", "conflict", "origin"]) {
    const {scene, requests, globals, acknowledge, timers} = harness(t);
    const meta = {content:"old"};
    let checks = 0;
    globals.$ = selector => selector.includes("workspace-name") ? {content:"Example & Review"} : meta;
    globals.readLocalSession = async () => {
      checks++;
      if (outcome === "closed") scene.current = () => false;
      if (outcome === "offline") throw new TypeError("Restarting");
      return {sameWorkspace: outcome !== "replaced", token:"next"};
    };
    scene.state.values.message = "Preserve my edit";
    const save = scene.queue.flush(); await tick();
    const result = save.catch(error => error);
    const rejection = expiredScene();
    if (outcome === "origin") rejection.code = "origin";
    requests[0].reject(rejection); await tick();
    assert.equal(checks, outcome === "origin" ? 0 : 1, outcome);
    const renewed = ["saved","expired","conflict"].includes(outcome);
    assert.equal(requests.length, renewed ? 2 : 1, outcome);
    if (renewed) {
      assert.equal(meta.content, "next");
      assert.deepEqual(requests[1].request, requests[0].request);
      if (outcome === "saved") acknowledge(1,"v2");
      if (outcome === "expired") requests[1].reject(expiredScene());
      if (outcome === "conflict") requests[1].reject(Object.assign(new Error("Newer edit"),{status:409}));
    }
    const answer = await result;
    if (outcome === "replaced") assert.match(answer.message, /workspace changed.*Restart Motif.*Original folder: Example & Review/s);
    if (outcome === "expired" || outcome === "offline") assert.match(answer.message, /Keep this tab open/);
    if (outcome === "conflict") assert.equal(scene.queue.state().error.status,409);
    assert.equal(scene.queue.dirty(), outcome !== "saved", outcome);
    assert.equal(scene.state.values.message, "Preserve my edit");
    assert.equal(timers.size, 0);
    assert.equal(checks, outcome === "origin" ? 0 : 1);
  }
});

test("a Studio preview can renew its session, but an abandoned preview cannot be resent", async t => {
  for (const abandoned of [false,true]) {
    const {scene, requests, globals} = harness(t);
    scene.resource = async () => ({});
    globals.readLocalSession = async () => {
      if (abandoned) scene.readController.abort();
      return {sameWorkspace:true, token:"new"};
    };
    const preview = scene.refresh(); await tick();
    requests[0].reject(expiredScene()); await tick();
    assert.equal(requests.length,abandoned ? 1 : 2);
    if (!abandoned) {
      assert.deepEqual(requests[0].request, requests[1].request);
      requests[1].resolve({source:{url:"/source",key:"src"},logo:null,text_blocks:{},findings:[]});
    }
    await preview;
    assert.equal(!!scene.ready,!abandoned);
    assert.equal(scene.queue.dirty(),false);
  }
});

test("a successful save repairs a disconnected preview and clears its stale notice", async t => {
  const {scene, requests, acknowledge, timers, messages} = harness(t);
  scene.resource = async () => ({});
  scene.state.values.message = "Saved through a restart";
  const old = scene.refresh(); await tick();
  requests[0].reject(new TypeError("Unavailable")); await old;
  const save = scene.queue.flush(); await tick();
  acknowledge(1,"v2"); await save;
  assert.equal(timers.size,1);
  const replacement = timers.get(scene.previewTimer)(); await tick();
  assert.equal(requests[2].request.revision_id,"v2");
  requests[2].resolve({source:{url:"/source",key:"src"},logo:null,text_blocks:{},findings:[]});
  await replacement;
  assert.equal(scene.previewError,null);
  assert.equal(messages.at(-1).message,"");
});

test("an expanded retry footer keeps a previously visible Reset in view", t => {
  const {scene, globals} = harness(t);
  const footer = { hidden:false, classList:{ toggle(key,on) {footer[key] = on;} } };
  const reset = {getBoundingClientRect: () => ({top:470,bottom:517})};
  const panel = {
    querySelector: () => reset, scrollHeight:480, scrollTop:190,
    getBoundingClientRect: () => ({top:240,bottom:527}), contains: () => true,
  };
  globals.$ = () => footer;
  globals.esc = String;
  globals.document = {activeElement:reset};
  scene.owner.root.querySelector = () => panel;
  delete scene.status;
  scene.status("Preview out of date.");
  assert.equal(footer["is-stale"],true);
  panel.scrollTop = 190;
  scene.status("Preview unavailable",true);
  assert.equal(footer["is-stale"],false);
  assert.equal(panel.scrollTop,480);
  panel.scrollTop = 27;
  globals.document.activeElement = {};
  scene.status("Still unavailable",true);
  assert.equal(panel.scrollTop,27);
});

test("a shorter panel after a failed retry brings Reset back only while retry owns focus", t => {
  const {scene, globals} = harness(t);
  const retry = {}, field = {}, message = {textContent:"Retrying preview…"};
  const footer = {querySelector: selector => selector.includes("status") ? message : retry};
  const reset = {getBoundingClientRect: () => ({top:560,bottom:602})};
  const panel = {
    querySelector: () => reset, scrollHeight:483, scrollTop:116,
    getBoundingClientRect: () => ({top:245,bottom:505}), contains: el => el === field,
  };
  globals.$ = () => footer;
  globals.document = {activeElement:retry};
  scene.owner.root.querySelector = () => panel;
  scene.state.pendingTextReset = true;
  delete scene.status;
  scene.status("Preview unavailable",true);
  assert.equal(panel.scrollTop,483);
  globals.document.activeElement = field;
  panel.scrollTop = 26;
  scene.status("Preview unavailable",true);
  assert.equal(panel.scrollTop,26);
});

test("a refused Reset and a dropped connection each keep their own recovery advice", async t => {
  for (const network of [false, true]) {
    const {scene, requests, messages} = harness(t);
    scene.state.pendingTextReset = true;
    const error = network ? new TypeError("Offline") : Object.assign(new Error("Failed"), {status:500});
    const pending = scene.queue.flush();
    requests[0].reject(error);
    await assert.rejects(pending, /Retry the preview/);
    const first = messages.at(-1).message;
    assert.equal(/Motif is running/.test(first), network);
    const retry = scene.refresh();
    requests[1].reject(error);
    await retry;
    assert.equal(messages.at(-1).message,first);
    assert.ok(scene.state.pendingTextReset);
    assert.equal(requests.length,2);
  }
});

test("Retry preview shows progress without losing the focused button or starting a second request", async t => {
  const {scene, requests, globals} = harness(t);
  const flags = new Map();
  const retry = {
    dataset: {sceneAction:"retry"},
    focus() { globals.document.activeElement = this; },
    setAttribute:(key,value)=>flags.set(key,value),
    removeAttribute:key=>flags.delete(key),
  };
  const text = {textContent:"Previous failure",style:{},getBoundingClientRect:()=>({height:38})};
  const foot = {querySelector:selector=>selector.includes("status") ? text : retry};
  globals.document = {activeElement:retry};
  globals.$ = () => foot;
  scene.owner.root.querySelector = selector => selector.includes("commit") ? foot : null;
  delete scene.status;
  const click = () => scene.click({
    target:{closest:selector=>selector==="[data-scene-action]" ? retry : null},
    preventDefault(){},stopPropagation(){},
  });
  const first = click();
  assert.equal(flags.get("aria-busy"),"true");
  assert.equal(flags.get("aria-disabled"),"true");
  assert.match(text.textContent,/Retrying preview/);
  // A mouse press in WebKit drops focus before the click reaches the button.
  globals.document.activeElement = {};
  const second = click();
  assert.equal(globals.document.activeElement,retry);
  assert.equal(requests.length,1);
  requests[0].reject(new TypeError("Offline"));
  await Promise.all([first,second,scene.previewWork]);
  assert.match(text.textContent,/Motif is running/);
  assert.equal(flags.size,0);
  assert.equal(globals.document.activeElement,retry);
  const field = {};
  globals.document.activeElement = {};
  const third = click();
  assert.equal(globals.document.activeElement,retry);
  globals.document.activeElement = field;
  requests[1].reject(new TypeError("Offline"));
  await Promise.all([third,scene.previewWork]);
  assert.equal(globals.document.activeElement,field);
});

test("the autosave timer leaves a failed Reset for an explicit retry", async t => {
  const {scene, requests, timers, messages} = harness(t);
  await resetText(scene);
  const autosave = [...timers.entries()].find(([id]) => id !== scene.previewTimer)[1];
  const preview = timers.get(scene.previewTimer)();
  requests[0].reject(new TypeError("Offline"));
  await preview;
  const message = messages.at(-1);
  await autosave();
  assert.equal(requests.length, 1);
  assert.equal(messages.at(-1), message);
  assert.ok(scene.queue.dirty());
  const explicit = scene.queue.flush();
  assert.equal(requests.length, 2);
  requests[1].reject(new TypeError("Offline"));
  await assert.rejects(explicit, /Retry the preview/);
});

test("a preview queued behind a save respects reload and rechecks the restored editor", async t => {
  for (const [leaving, replaced] of [[true, false], [true, true], [false, false], [false, true]]) {
    const {scene, requests, timers, acknowledge, globals} = harness(t);
    const button = {hidden: true};
    const tool = {focus() { globals.document.activeElement = this; }};
    globals.document = {activeElement: leaving || replaced ? null : button};
    scene.owner.root.querySelector = selector => {
      if (selector === "[data-resume-preview]") return button;
      if (selector === '[data-ws-mode][aria-pressed="true"]') return tool;
      return null;
    };
    scene.resource = globals.decodedImage = async () => ({});
    scene.state.values.message = "Saved before reload";
    const saving = scene.queue.flush();
    await tick();
    scene.schedulePreview();
    const preview = timers.get(scene.previewTimer)();
    let resume;
    globals.MotifVisuals = {leaving, pendingResume: new Promise(resolve => { resume = resolve; })};
    acknowledge(0, "v2");
    await saving;
    await tick();
    assert.equal(requests.length, 1);
    assert.equal(button.hidden, leaving);
    if (replaced) scene.schedulePreview();
    globals.MotifVisuals = {leaving: false, pendingResume: null};
    resume();
    await tick();
    assert.equal(button.hidden, true);
    assert.equal(globals.document.activeElement, leaving || replaced ? null : tool);
    assert.equal(requests.length, replaced ? 1 : 2);
    if (!replaced) {
      assert.ok(requests[1].path.endsWith("/scene/preview"));
      assert.equal(requests[1].request.revision_id, "v2");
      requests[1].resolve({source:{},text_blocks:{},findings:[]});
    }
    await preview;
  }
});

test("a debounced preview waits for both consecutive saves to return the current marker", async t => {
  const {scene, requests, timers, acknowledge, globals} = harness(t);
  scene.resource = globals.decodedImage = async () => ({});
  scene.state.values.message = "One";
  const saving = scene.queue.flush();
  await tick();
  scene.state.values.message = "Two";
  scene.changed({raster:true});
  const pending = timers.get(scene.previewTimer)();
  assert.equal(requests.length, 1);
  acknowledge(0, "v2");
  await tick();
  assert.equal(requests[1].request.revision_id, "v2");
  assert.ok(requests[1].path.endsWith("/scene/save"));
  assert.equal(requests.length,2);
  acknowledge(1,"v3");
  await saving;
  await tick();
  assert.ok(requests[2].path.endsWith("/scene/preview"));
  assert.equal(requests[2].request.revision_id, "v3");
  requests[2].resolve({source:{},text_blocks:{},findings:[]});
  await pending;
  assert.equal(scene.queue.dirty(),false);
});

test("a slow superseded scene read is canceled before a write and replaced with saved artwork", async t => {
  const {scene,requests,timers,acknowledge} = harness(t);
  scene.state.values.message = "Updated";
  scene.resource = async () => ({});
  const first = scene.refresh();
  const signal = scene.readController.signal;
  const saving = scene.queue.flush();
  await tick();
  assert.equal(signal.aborted,true);
  assert.ok(requests[1].path.endsWith("/scene/save"));
  requests[0].reject(new Error("canceled"));
  await first;
  const latest = timers.get(scene.previewTimer)();
  assert.equal(requests.length,2);
  acknowledge(1,"v2");
  await saving;
  await tick();
  assert.equal(requests[2].request.revision_id,"v2");
  assert.match(JSON.stringify(requests[2].request),/Updated/);
  requests[2].resolve({source:{},text_blocks:{},findings:[]});
  await latest;
  assert.equal(scene.previewError,null);
  assert.equal(scene.queue.dirty(),false);
});

test("a superseded preview lets the interrupted save reconnect before it reads again", async t => {
  for (const outcome of ["recovered", "replaced", "conflict"]) {
    const {scene, requests, timers, globals, acknowledge} = harness(t);
    const progress = {textContent: ""};
    scene.owner.root.querySelector = s => s === "[data-preview-wait]" ? progress : null;
    scene.resource = async () => ({});
    let checks = 0;
    globals.readLocalSession = async () => {
      checks++;
      return {sameWorkspace: outcome !== "replaced", token:"renewed"};
    };
    scene.state.values.message = "Keep this draft";
    const first = scene.refresh();
    [...timers.values()][0]();
    assert.equal(progress.textContent, "Updating preview…");
    const saving = scene.queue.flush();
    await tick();
    requests[0].reject(new Error("Canceled"));
    await first;
    const replacement = timers.get(scene.previewTimer)();
    requests[1].reject(outcome === "conflict"
      ? Object.assign(new Error("Newer tab"), {status:409})
      : new TypeError("Disconnected"));
    await assert.rejects(saving);
    await tick();
    assert.equal(progress.textContent, "");
    assert.equal(requests.length, 2);
    await replacement;
    scene.resumeLocalSave();
    await tick();
    assert.equal(checks, outcome === "conflict" ? 0 : 1);
    if (outcome === "recovered") {
      assert.deepEqual(requests[2].request,requests[1].request);
      acknowledge(2, "v2");
      await tick();
      assert.equal(progress.textContent, "Updating preview…", "no gap after the save receipt");
      const latest = timers.get(scene.previewTimer)();
      assert.equal(requests[3].request.revision_id, "v2");
      requests[3].resolve({source:{},text_blocks:{},findings:[]});
      await latest;
      assert.equal(progress.textContent, "");
      assert.equal(scene.queue.dirty(),false);
    } else {
      assert.equal(progress.textContent, "");
      assert.equal(requests.length,2);
      assert.equal(scene.queue.dirty(),true);
    }
    assert.equal(scene.state.values.message,"Keep this draft");
  }
});

test("a stale Studio preview offers Refresh instead of repeatedly reading the rejected version", async t => {
  for (const layout of [false, true]) {
    const {scene,requests,phases,timers}=harness(t);
    if (layout) scene.state.pendingTextReset=true;
    const reading=layout ? scene.queue.flush() : scene.refresh();
    await tick();
    requests[0].reject(Object.assign(new Error("Newer campaign"),{status:409,code:"composition_conflict"}));
    await reading;
    assert.equal(phases.at(-1).phase,"conflict");
    assert.equal(scene.queue.state().error.status,409);
    scene.state.values.cta="Keep this local draft";
    scene.queue.schedule();
    assert.equal(await scene.queue.flush(),false);
    assert.equal(scene.state.values.cta,"Keep this local draft");
    assert.equal(requests.length,1);
    assert.equal(timers.size,0);
  }
});

test("retrying a saved edit while the previous preview is still loading announces its replacement immediately", async t => {
  const {scene,requests,acknowledge,timers} = harness(t);
  const progress = {textContent:""};
  scene.owner.root.querySelector = s => s === "[data-preview-wait]" ? progress : null;
  scene.resource = async () => ({});
  scene.state.values.message = "Keep this edit";
  const save = scene.queue.flush(); await tick();
  requests[0].reject(Object.assign(new Error("Connection interrupted"), {status:503}));
  await assert.rejects(save);
  const stale = scene.refresh(); await tick();
  const signal = scene.readController.signal;
  const retry = scene.queue.flush(); await tick();
  assert.equal(signal.aborted, true);
  requests[1].reject(new Error("Cancelled"));
  await stale;
  assert.equal(progress.textContent, "");
  acknowledge(2, "v2"); await retry;
  assert.equal(progress.textContent, "Updating preview…");
  const current = timers.get(scene.previewTimer)(); await tick();
  assert.equal(requests[3].request.revision_id, "v2");
  requests[3].resolve({source:{},text_blocks:{},findings:[]});
  await current;
  assert.equal(progress.textContent, "");
  assert.equal(scene.previewAfterRecovery, false);
});

test("an unresolved receipt owns the recovery message and retries before new layout work", async (t) => {
  const { scene, requests, messages, acknowledge, phases, timers } = harness(t);
  scene.state.values.message = "First edit";
  const lost = scene.queue.flush(); await tick();
  requests[0].reject(Object.assign(new Error("Unavailable"), {status: 503}));
  await assert.rejects(lost);
  const preview = scene.refresh(); await tick();
  requests[1].reject(Object.assign(new Error("Changed in another tab"), {
    status: 409, code: "composition_conflict",
  }));
  await preview;
  assert.equal(phases.at(-1).phase, "error");
  assert.ok(!messages.some(m => m.message.includes("another tab") || m.retry));
  assert.equal(messages.at(-1).message, "Preview out of date.");
  scene.state.pendingTextReset = true;
  const retry = scene.queue.flush(); await tick();
  assert.deepEqual(requests[2].request, requests[0].request);
  assert.match(requests[2].path, /scene\/save$/);
  delete scene.state.pendingTextReset;
  const announcements = [];
  const progress = {
    get textContent() { return announcements.at(-1) || ""; },
    set textContent(value) { announcements.push(value); },
  };
  scene.owner.root.querySelector = key => key === ".ws-control-footer.is-stale" ? {}
    : key === "[data-preview-wait]" ? progress : null;
  acknowledge(2, "v2"); await retry;
  assert.equal(messages.at(-1).message, "");
  assert.equal(progress.textContent, "Updating preview…");
  const refresh = [...timers.values()][0](); await tick();
  [...timers.values()].at(-1)();
  assert.equal(messages.at(-1).message, "");
  assert.deepEqual(announcements, ["Updating preview…"]);
  scene.resource = async () => ({});
  requests[3].resolve({source:{},logo:null,text_blocks:{},findings:[]});
  await refresh;
  assert.equal(progress.textContent, "");
  assert.equal(scene.queue.state().pending, false);
  assert.equal(scene.rejectedPreviewVersion, null);
});

test("Production can advance unchanged artwork but cannot replace the open composition", (t) => {
  const {scene, globals, phases} = harness(t);
  const original = globals.model;
  original.project = {authored_hash: "current"};
  original.visual_sources = {p: "current"};
  const result = {...original, version: "v2", visual_sources: {p: "current", other: "new"}};
  assert.equal(scene.acceptsProduction(result), true);
  for (const change of [
    {project: {authored_hash: "different"}},
    {visual_sources: {p: "different"}},
    {visual_logo: "different"},
    {metadata: {creatives: {[scene.target]: {version: 2, description: "Changed"}}}},
  ]) {
    assert.equal(scene.acceptsProduction({...result, ...change}), false);
    assert.equal(phases.at(-1).phase, "conflict");
    assert.equal(globals.model.version, "v1");
    assert.equal(scene.queue.state().error.status, 409);
  }
});
