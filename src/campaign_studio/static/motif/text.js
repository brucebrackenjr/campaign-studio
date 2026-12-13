"use strict";

// One transient target. Geometry and glyph layers always come from the renderer;
// the shared input helper supplies only pointer/keyboard ownership and snapshots.
let textEditor = null;
function beginText() {
  const product = C.products[currentProduct], format = FMT[currentFormat];
  textEditor = {
    campaign: C.id, product: product.id, language: lang, format: currentFormat,
    run: model.output_run_id, revision: model.manifest.revision_id,
    brand: copy(model.output_brief.brand), placements: {}, pendingStyles: {}, selected: "message",
    savedPlacements: copy(model.output_brief.products?.find(item => item.id === product.id)?.framing?.[MARKET[lang]]?.[format.ratio]?.text_placements || {}),
    initial: { message: valueFor(currentProduct, lang, "headline"), cta: valueFor(currentProduct, lang, "cta") },
    values: { message: valueFor(currentProduct, lang, "headline"), cta: valueFor(currentProduct, lang, "cta") },
    all: { message: false, cta: false }, applyingAll: null,
    geometry: null, geometrySequence: -1, layers: null, preview: null, sequence: 0, timer: null,
    pending: false, queued: false, saving: false, recovery: null, attempt: null, gestureBlock: null,
    anchor: null, anchorBlocked: false, message: MotifEditorControls.copy.previewing,
    width: format.w, height: format.h, input: null, observer: null,
  };
}
function textCurrent(editor) {
  return textEditor === editor && !editor.closing && C.id === editor.campaign && modal === "text";
}
function textBody(editor = textEditor) {
  return {
    run_id: editor.run, revision_id: editor.revision, product_id: editor.product,
    market: MARKET[editor.language], ratio: FMT[editor.format].ratio,
    placements: copy(editor.placements), ...wordingPatch(editor),
  };
}
function textParts() {
  const editor = textEditor, product = C.products.find(p => p.id === editor.product);
  return editorParts(
    `<div class="mf-editor-grid"><aside class="mf-editor-tools"><div class="mf-editor-target"><h3>${esc(product.name)}</h3><p>${LANG[editor.language]} · ${FMT[editor.format].name}</p></div>
    <div class="mf-blocks ws-blocks" role="group" aria-label="Text block">${[["message", "Headline"], ["cta", "Call to action"]].map(([id, label]) => `<button type="button" data-text-block="${id}" aria-pressed="${id === editor.selected}"><strong>${label}</strong><small hidden>No wording supplied</small></button>`).join("")}</div><div class="mf-combined-wording">${MotifEditorControls.wordingFields(editor)}</div>
    <div id="text-style"></div><div class="mf-instructions"><strong>Drag to move. Resize at corners.</strong><p>Arrows move; Shift moves ten pixels.</p><p>Tab to a corner; arrows resize.</p></div>
    </aside>
    <section class="mf-editor-preview"><div class="mf-preview-head"><span class="eyebrow">${esc(product.name)}</span></div>
    <div class="mf-stage" id="text-stage"><div class="mf-output" id="text-output"><canvas id="text-canvas" width="${editor.width}" height="${editor.height}" hidden></canvas><img id="text-image" hidden alt="Proposed text layout for ${esc(product.name)}">${MotifEditorControls.selection("Message")}</div></div>
    <p class="mf-preview-status" id="text-status" role="status"></p></section></div>`,
    `<div class="ws-text-footer">${btn("Retry preview", "recoverText", "", "hidden")}<div class="row ws-text-actions">${btn("Reset text style and layout", "resetText", "quiet")}${btn("Cancel", "close")}${btn("Apply text", "applyText", "primary", "disabled")}</div></div>`);
}
function textBlock(editor = textEditor) {
  return editor?.geometry?.text_blocks[editor.selected];
}
function textPlacement(editor = textEditor) {
  return editor.placements[editor.selected] || textBlock(editor)?.placement;
}
function textStyle(editor) {
  const placement = { font_id: "noto_sans", color: null,
    ...(textPlacement(editor) || editor.savedPlacements?.[editor.selected] || {}),
    ...editor.pendingStyles?.[editor.selected] };
  const style = $("#text-style"), signature = JSON.stringify([editor.selected, placement.font_id, placement.color, editor.brand]);
  if (style.dataset.signature === signature) return;
  const focused = document.activeElement, key = focused?.dataset?.mfColor;
  const fontFocused = focused?.matches?.("[data-mf-font]"), defaultFocused = focused?.hasAttribute?.("data-mf-color-default");
  style.innerHTML = MotifEditorControls.textStyleControls({
    fontId: placement.font_id, color: placement.color,
    campaignColor: editor.brand.text_color, palette: editor.brand.palette,
  });
  style.dataset.signature = signature;
  if (fontFocused) $("[data-mf-font]", style)?.focus({ preventScroll: true });
  else if (key) $$('[data-mf-color]', style).find(el => el.dataset.mfColor === key)?.focus({ preventScroll: true });
  else if (defaultFocused) $("[data-mf-color-default]", style)?.focus({ preventScroll: true });
}
function textLengthIssue(editor = textEditor) {
  return editor && (MotifTextLimits.issue("mf-word-message", editor.values.message) ||
    MotifTextLimits.issue("mf-word-cta", editor.values.cta));
}
function paintText() {
  const editor = textEditor;
  if (!editor || !textCurrent(editor)) return;
  const stale = editor.recovery === "stale", inlineConflict = stale && typeof studioSave !== "undefined" && studioSave;
  const routinePreview = typeof studioWorkspace !== "undefined" && studioWorkspace && !editor.recovery &&
    [MotifEditorControls.copy.previewing, "Preparing preview…", "The preview will refresh after your changes finish saving."].includes(editor.message);
  $("#text-status").textContent = inlineConflict || routinePreview ? "" : stale ? MotifSave.conflictMessage : editor.message;
  if (!$("#text-status").textContent && !editor.values.message.trim())
    $("#text-status").textContent = "Add a headline before downloading. Your image and draft are kept.";
  if (inlineConflict) studioSave.conflict(Object.assign(new Error(MotifSave.conflictMessage), { status: 409 }));
  $("#text-status").classList.toggle("is-error", !!$("#text-status").textContent.trim() &&
    (!!editor.recovery || !!editor.preview?.result.blocked || editor.anchorBlocked));
  const apply = $('[data-action="applyText"]');
  apply.textContent = editor.saving ? "Applying…" : "Apply text";
  apply.disabled = !!textLengthIssue(editor) || editor.saving || editor.pending || !!editor.recovery || editor.anchorBlocked || !editor.preview?.displayed || editor.preview.result.blocked || !editor.preview.result.impact.render_outputs.length;
  const recovery = $('[data-action="recoverText"]');
  recovery.hidden = !editor.recovery || !!inlineConflict;
  recovery.textContent = editor.recovery === "production" ? "Open recovery" : editor.recovery === "stale" ? "Refresh" : editor.recovery === "uncertain" ? "Check current image" : editor.recovery === "apply" ? "Try again" : "Retry preview";
  for (const el of $$('[data-text-block]')) {
    const block = editor.geometry?.text_blocks[el.dataset.textBlock];
    el.disabled = editor.saving;
    el.setAttribute("aria-pressed", String(editor.selected === el.dataset.textBlock));
    $("small", el).hidden = !editor.geometry || editor.pending || editor.geometrySequence !== editor.sequence || !!block;
  }
  MotifEditorControls.paintScopes($(".mf-combined-wording"), wordingIntent(editor), C.products.find(p => p.id === editor.product).name);
  for (const field of $$("[data-mf-field]", $(".mf-combined-wording"))) field.hidden = field.dataset.mfField !== editor.selected;
  textStyle(editor);
  for (const el of $$('button.close,[data-action="close"],[data-action="resetText"],[data-mf-font],[data-mf-color],[data-mf-color-default],[data-mf-value],[data-mf-apply-all]')) el.disabled = editor.saving || !!editor.applyingAll;
  paintTextWordingErrors(editor);
  if (typeof studioWorkspace !== "undefined" && studioWorkspace?.mode === "text" &&
      studioWorkspace.textBlock !== editor.selected && typeof retainStudioNavigation === "function") {
    studioWorkspace.textBlock = editor.selected;
    retainStudioNavigation();
  }
  positionTextSelection();
}
function paintTextWordingErrors(editor) {
  const local = editor.preview && editor.geometrySequence === editor.sequence
    ? MotifWording.fromIssue({ matches: editor.preview.result.findings || [] }).cases : currentWordingView().cases;
  for (const field of ["message", "cta"]) {
    const input = $(`#mf-word-${field}`);
    if (!input) continue;
    const item = local.find(item => item.target.productId === editor.product && item.target.market === MARKET[editor.language] && item.target.field === field && item.value === editor.values[field]);
    const id = `mw-${field}-error`;
    let note = $(`#${id}`);
    if (item) {
      if (!note) { input.insertAdjacentHTML("afterend", MotifWording.fieldMessage(item.terms).replace('id="mw-field-error"', `id="${id}"`)); note = $(`#${id}`); }
      note.textContent = `Remove ${item.terms.map(term => `“${term}”`).join(", ")} or edit the prohibited words.`;
      input.setAttribute("data-wording-invalid", "");
      input.setAttribute("aria-invalid", "true");
      const descriptions = new Set((input.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean));
      descriptions.add(id); input.setAttribute("aria-describedby", [...descriptions].join(" "));
    } else {
      note?.remove();
      const owned = input.hasAttribute("data-wording-invalid");
      input.removeAttribute("data-wording-invalid");
      const descriptions = (input.getAttribute("aria-describedby") || "").split(/\s+/).filter(value => value && value !== id);
      if (descriptions.length) input.setAttribute("aria-describedby", descriptions.join(" "));
      else input.removeAttribute("aria-describedby");
      if (owned && !input.hasAttribute("data-length-invalid")) input.removeAttribute("aria-invalid");
    }
  }
}
// The fallback preview includes the logo in the photo. Put the label in
// the nearest margin if it fits. The selected button also names the layer.
function fallbackLabel(frame, canvas, stage, label) {
  const gap = 8;
  if (label.height > frame.height || label.width > stage.width) return null;
  const right = canvas.width - frame.left - frame.width;
  if (frame.left < 48 && canvas.left - stage.left >= label.width + gap)
    return { left: -frame.left - gap - label.width, top: 0 };
  if (right < 48 && stage.right - canvas.right >= label.width + gap)
    return { left: canvas.width - frame.left + gap, top: 0 };
  const x = canvas.left - stage.left + frame.left;
  const left = Math.min(0, stage.width - x - label.width);
  if (frame.top < 20 && canvas.top - stage.top >= label.height + gap)
    return { left, top: -frame.top - gap - label.height };
  const bottom = canvas.height - frame.top - frame.height;
  if (bottom < 20 && stage.bottom - canvas.bottom >= label.height + gap)
    return { left, top: canvas.height - frame.top + gap };
  return null;
}
function fallbackTextFrame(editor, rect) {
  const [left, top, right, bottom] = textBlock(editor).bounds;
  const sx = rect.width / editor.width, sy = rect.height / editor.height;
  const frame = MotifManipulation.selectionFrame({
    left: left * sx - 7, top: top * sy - 7,
    width: (right - left) * sx + 14, height: (bottom - top) * sy + 14,
  }, rect);
  // Trim the extra grab space before a corner reaches the neighboring line.
  // Keep the 26px targets separate, including on short Story previews.
  const other = editor.geometry.text_blocks[editor.selected === "message" ? "cta" : "message"]?.bounds;
  if (!other || !frame.expanded || other[2] * sx < frame.left - 13 ||
      other[0] * sx > frame.left + frame.width + 13) return frame;
  const above = other[3] <= top && other[3] * sy + 13 > frame.top;
  const below = other[1] >= bottom && other[1] * sy - 13 < frame.top + frame.height;
  if (!above && !below) return frame;
  // On short landscapes, use the same outward handle padding as the
  // layered editor. The visible outline need not cross the logo above it.
  const inkHeight = (bottom - top) * sy;
  const height = rect.width > rect.height ? Math.max(16, inkHeight + 6) : Math.max(27, inkHeight + 14);
  frame.height = Math.min(frame.height, height);
  const middle = ((top + bottom) * sy - frame.height) / 2;
  const edge = above ? Math.min(other[3] * sy + 7, top * sy - 3)
    : Math.max(other[1] * sy - 7, bottom * sy + 3) - frame.height;
  const y = above ? Math.max(middle, edge) : Math.min(middle, edge);
  frame.top = Math.max(0, Math.min(rect.height - frame.height, y));
  return frame;
}
function positionTextSelection() {
  const editor = textEditor, block = textBlock(editor);
  if (!editor || !textCurrent(editor)) return;
  const frame = $(".mf-direct-selection"), canvas = $("#text-output");
  // A failed draft leaves the previous picture visible. Its old pixels
  // must not be surrounded by handles for the undelivered wording.
  frame.hidden = !block || editor.previewFailed || editor.recovery === "retry";
  if (frame.hidden) return;
  const rect = canvas.getBoundingClientRect();
  const bounds = fallbackTextFrame(editor, rect);
  Object.assign(frame.style, Object.fromEntries(["left", "top", "width", "height"].map(key => [key, `${bounds[key]}px`])));
  frame.style.setProperty?.("--handle-outset", Math.max(0, (27 - bounds.height) / 2) + "px");
  frame.classList.toggle("is-expanded", bounds.expanded);
  frame.classList.toggle("is-top-edge", bounds.top < 24);
  const label = editor.selected === "message" ? "Headline" : "Call to action";
  const badge = $(".mf-direct-label", frame);
  badge.textContent = label;
  const offset = fallbackLabel(bounds, rect, $("#text-stage").getBoundingClientRect(), badge.getBoundingClientRect());
  badge.style.visibility = offset ? "" : "hidden";
  if (offset) Object.assign(badge.style, { bottom: "auto", left: offset.left + "px", top: offset.top + "px" });
  frame.setAttribute("aria-label", `${label}. Drag inside to move; corners resize. Arrow keys move; Shift moves ten pixels.`);
  for (const handle of $$("[data-mf-corner]", frame)) handle.setAttribute("aria-label", `Resize ${label} from ${{nw:"top left",ne:"top right",sw:"bottom left",se:"bottom right"}[handle.dataset.mfCorner]}. Arrow keys resize. Shift uses ten pixels.`);
}
function sizeTextCanvas() {
  const editor = textEditor;
  if (!editor || !textCurrent(editor)) return;
  editor.input?.cancel();
  const stage = $("#text-stage"), output = $("#text-output");
  const width = Math.max(1, Math.min(stage.clientWidth, stage.clientHeight * editor.width / editor.height));
  output.style.width = `${width}px`;
  output.style.height = `${width * editor.height / editor.width}px`;
  positionTextSelection();
}
function readTextGesture() {
  const block = textBlock();
  return { id: textEditor.selected, placement: copy(textPlacement()), bounds: [...block.bounds], patch: copy(textEditor.placements), anchor: null };
}
function moveTextGesture(start, dx, dy) {
  if (!dx && !dy) return start;
  const editor = textEditor, [left, top, right, bottom] = start.bounds;
  const x = start.placement.left * editor.width, y = start.placement.top * editor.height;
  // Measured glyphs use rounded raster coordinates; the saved origin can be
  // fractional. Keep both within the canvas using the same translation.
  dx = Math.max(-left, -x, Math.min(editor.width - right, editor.width - x, dx));
  dy = Math.max(-top, -y, Math.min(editor.height - bottom, editor.height - y, dy));
  const placement = { ...start.placement, left: (x + dx) / editor.width, top: (y + dy) / editor.height };
  return { ...start, placement, bounds: [left + dx, top + dy, right + dx, bottom + dy], patch: { ...start.patch, [start.id]: placement }, anchor: null };
}
function resizeTextGesture(start, corner, dx, dy, keyboard = false) {
  if (!dx && !dy) return start;
  const editor = textEditor;
  const [left, top, right, bottom] = start.bounds, width = right - left, height = bottom - top;
  const directionX = corner.endsWith("e") ? 1 : -1, directionY = corner.startsWith("s") ? 1 : -1;
  const delta = keyboard ? directionX * dx + directionY * dy
    : start.placement.font_size * (directionX * dx * width + directionY * dy * height) / Math.max(1, width * width + height * height);
  const x = directionX > 0 ? left : right, y = directionY > 0 ? top : bottom;
  // Scale the wrapping column with the font. Holding it fixed turns a corner
  // drag into repeated reflow, changing the next gesture's scale and anchor.
  // One raster pixel leaves room for the renderer's integer glyph rounding.
  const maximum = Math.min(
    (directionX > 0 ? editor.width - x - 1 : x - 1) / Math.max(1, width),
    (directionY > 0 ? editor.height - y - 1 : y - 1) / Math.max(1, height),
  );
  const minimumFont = Math.min(24, start.placement.font_size);
  const fontSize = Math.max(minimumFont, Math.min(65535, Math.floor(start.placement.font_size * maximum), Math.round(start.placement.font_size + delta)));
  const scale = fontSize / start.placement.font_size;
  const placement = {
    ...start.placement, font_size: fontSize,
    width: Math.min(1, start.placement.width * scale),
    // Keep a fixed origin exact. Scaling its fractional distance from the
    // rounded glyph edge can otherwise move the saved line by one pixel.
    left: directionX > 0 ? start.placement.left
      : Math.max(0, (x + (start.placement.left * editor.width - x) * scale) / editor.width),
    top: directionY > 0 ? start.placement.top
      : Math.max(0, (y + (start.placement.top * editor.height - y) * scale) / editor.height),
  };
  if (placement.font_size === start.placement.font_size) return start;
  return { ...start, placement, bounds: [x + (left - x) * scale, y + (top - y) * scale, x + (right - x) * scale, y + (bottom - y) * scale], patch: { ...start.patch, [start.id]: placement }, anchor: {
    id: start.id, corner, x, y,
  } };
}
function writeTextGesture(value) {
  const editor = textEditor;
  if (!editor || editor.closing || editor.saving) return;
  const block = editor.geometry.text_blocks[value.id];
  if (JSON.stringify(editor.placements) === JSON.stringify(value.patch) &&
      JSON.stringify(block.bounds) === JSON.stringify(value.bounds)) return;
  editor.placements = copy(value.patch);
  editor.anchor = value.anchor;
  editor.anchorBlocked = false;
  block.placement = copy(value.placement);
  block.bounds = [...value.bounds];
  paintLocalText(editor);
  editor.gestureBlock = value.id;
  scheduleTextPreview(true);
  positionTextSelection();
}
function paintLocalText(editor = textEditor) {
  if (editor?.layers && textCurrent(editor)) {
    const canvas = $("#text-canvas"), ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, editor.width, editor.height);
    ctx.drawImage(editor.layers.base, 0, 0);
    for (const id of ["message", "cta"]) {
      const layer = editor.layers.blocks[id], geometry = editor.geometry.text_blocks[id];
      if (layer && geometry) {
        const scale = geometry.placement.font_size / layer.fontSize;
        const color = (editor.placements[id] || geometry.placement).color || editor.brand.text_color;
        let image = layer.image;
        if (color !== layer.color) {
          if (layer.tintColor !== color) {
            const mask = layer.tint || (layer.tint = document.createElement("canvas"));
            mask.width = editor.width; mask.height = editor.height;
            const tint = mask.getContext("2d");
            tint.drawImage(layer.image, 0, 0);
            tint.globalCompositeOperation = "source-in";
            tint.fillStyle = color; tint.fillRect(0, 0, editor.width, editor.height);
            layer.tintColor = color;
          }
          image = layer.tint;
        }
        ctx.drawImage(image, geometry.bounds[0] - layer.bounds[0] * scale, geometry.bounds[1] - layer.bounds[1] * scale, editor.width * scale, editor.height * scale);
      }
    }
    canvas.hidden = false;
    $("#text-image").hidden = true;
  }
}
function scheduleTextPreview(preserveGesture = false) {
  const editor = textEditor;
  if (!editor || editor.saving) return;
  scheduleStudioSave();
  editor.sequence++;
  if (!preserveGesture) editor.gestureBlock = null;
  editor.preview = null;
  clearTimeout(editor.timer);
  if (!["stale", "uncertain"].includes(editor.recovery)) {
    editor.message = MotifEditorControls.copy.previewing;
    editor.recovery = null;
    const issue = textLengthIssue(editor);
    if (issue) editor.message = issue;
    else if (!editor.input?.active()) editor.timer = setTimeout(previewText, 180);
  }
  paintText();
}
function previewText() {
  const editor = textEditor;
  if (!editor) return Promise.resolve();
  if (editor.pending) { editor.queued = true; return editor.previewWork || Promise.resolve(); }
  const work = performTextPreview();
  editor.previewWork = work;
  return work;
}
async function prepareTextStyleSave(editor = textEditor) {
  if (!editor || !Object.keys(editor.pendingStyles || {}).some(id => editor.values[id]?.trim())) return true;
  if (editor.styleWork) return editor.styleWork;
  const work = (async () => {
    // Only the renderer knows the unarranged block's measured placement.
    // Preserve an early style choice until that geometry arrives.
    await (editor.pending ? editor.previewWork : previewText());
    if (!textCurrent(editor)) return false;
    if (editor.geometrySequence !== editor.sequence) await previewText();
    if (!textCurrent(editor)) return false;
    for (const [id, style] of Object.entries(editor.pendingStyles)) {
      // Empty optional wording has no glyph geometry. Keep its style proposal
      // for later typing without blocking this image's other saves.
      if (!editor.values[id]?.trim()) continue;
      const placement = editor.geometrySequence === editor.sequence && editor.geometry?.text_blocks[id]?.placement;
      if (!placement) throw new Error("The text preview could not be prepared. Your font and color choices are still here. Retry the preview.");
      editor.placements[id] = { ...placement, ...style };
      delete editor.pendingStyles[id];
    }
    scheduleTextPreview();
    return true;
  })();
  editor.styleWork = work;
  try { return await work; } finally { if (editor.styleWork === work) editor.styleWork = null; }
}
function changeTextStyle(style) {
  const editor = textEditor;
  const placement = textPlacement(editor) || editor.savedPlacements?.[editor.selected];
  editor.anchor = null;
  if (placement) {
    const sameGeometry = Object.keys(style).every(key => key === "color") &&
      !!editor.layers && (editor.geometrySequence === editor.sequence || editor.gestureBlock === editor.selected);
    editor.placements[editor.selected] = { ...placement, ...style };
    // Color uses the already decoded glyph mask, so it is visible before
    // metadata persistence or a new renderer response.
    if ("color" in style) paintLocalText(editor);
    // Tinting does not change the measured glyph shape. Continue accepting
    // direct movement while the authoritative colored preview is on its way.
    if (sameGeometry) editor.gestureBlock = editor.selected;
    scheduleTextPreview(sameGeometry);
  } else {
    editor.pendingStyles ||= {};
    editor.pendingStyles[editor.selected] = { ...editor.pendingStyles[editor.selected], ...style };
    paintText();
    scheduleStudioSave();
    prepareTextStyleSave(editor).catch(error => {
      if (textCurrent(editor)) { editor.message = error.message; editor.recovery = "retry"; paintText(); }
    });
  }
}
async function performTextPreview() {
  const editor = textEditor;
  if (!editor || !textCurrent(editor) || editor.saving || editor.input?.active() || ["stale", "uncertain"].includes(editor.recovery)) return;
  if (textLengthIssue(editor)) return;
  if (editor.pending) { editor.queued = true; return; }
  const sequence = editor.sequence, current = () => textCurrent(editor) && editor.sequence === sequence;
  const waiting = $("#text-output .ws-text-wait");
  if (waiting?.textContent === "Preview unavailable") waiting.textContent = "Loading preview…";
  editor.pending = true;
  editor.recovery = null;
  paintText();
  try {
    let body = textBody(editor), result = await api(`/api/campaigns/${editor.campaign}/text/preview`, body);
    if (!current()) return;
    if (editor.anchor) {
      const anchor = editor.anchor, block = result.geometry.text_blocks[anchor.id];
      const x = anchor.corner.endsWith("e") ? block.bounds[0] : block.bounds[2];
      const y = anchor.corner.startsWith("s") ? block.bounds[1] : block.bounds[3];
      const placement = { ...body.placements[anchor.id], left: block.placement.left + (anchor.x - x) / editor.width, top: block.placement.top + (anchor.y - y) / editor.height };
      editor.anchorBlocked = placement.left < 0 || placement.top < 0 || placement.left > 1 || placement.top > 1;
      if (!editor.anchorBlocked && (Math.abs(x - anchor.x) > 0.5 || Math.abs(y - anchor.y) > 0.5)) {
        body.placements[anchor.id] = placement;
        result = await api(`/api/campaigns/${editor.campaign}/text/preview`, body);
        if (!current()) return;
      }
    }
    editor.geometry = result.geometry;
    editor.geometrySequence = sequence;
    positionTextSelection();
    // Selection belongs to the producer, including an optional block just cleared.
    const image = result.images[0];
    if (image) {
      const [final, base, entries] = await Promise.all([
        decodedImage(image.url), decodedImage(image.layers.base_url),
        Promise.all(Object.entries(image.layers.text_blocks).map(async ([id, block]) => [id, { image: await decodedImage(block.url), bounds: block.bounds, fontSize: result.geometry.text_blocks[id].placement.font_size, color: block.color || editor.brand.text_color }])),
      ]);
      if (!current()) return;
      const displayed = $("#text-image");
      displayed.src = final.src;
      try {
        await displayed.decode();
      } catch (error) {
        // Firefox can reject a decode started during a source change even
        // when the requested image has since loaded. Verify those pixels once.
        if (!current() || !displayed.complete || !displayed.naturalWidth ||
            displayed.currentSrc !== final.src || displayed.src !== final.src) throw error;
        await displayed.decode();
      }
      if (!current()) return;
      editor.previewFailed = false;
      displayed.hidden = false;
      $("#text-canvas").hidden = true;
      editor.layers = { base, blocks: Object.fromEntries(entries) };
      if (typeof studioPreviewReady === "function") studioPreviewReady();
    } else editor.layers = null;
    // Pointer-up can save the initial resize before the renderer measures
    // the fixed corner. Persist the measured correction exactly once, even
    // when it arrives after that save. A failed save still needs user retry.
    const adjusted = editor.anchor && !editor.anchorBlocked &&
      JSON.stringify(body.placements) !== JSON.stringify(editor.placements);
    editor.placements = copy(body.placements);
    if (!editor.anchorBlocked) editor.anchor = null;
    if (adjusted && typeof studioSave !== "undefined" && studioSave && !studioSave.state().error)
      scheduleStudioSave(true);
    editor.geometry = result.geometry;
    editor.geometrySequence = sequence;
    editor.gestureBlock = image && !editor.anchorBlocked ? editor.selected : null;
    editor.preview = { body, result, displayed: !!image && !result.blocked };
    editor.message = result.blocked ? wordingBlockDetails(result.findings.filter(finding => !finding.context?.phrase), `${editor.product}/${MARKET[editor.language]}/${FMT[editor.format].ratio.replace(":", "x")}`)
      : editor.anchorBlocked ? MotifEditorControls.copy.noFit
      : "";
    if (!image && !result.blocked) { editor.message = "Preview unavailable."; editor.recovery = "retry"; }
  } catch (error) {
    if (!current()) return;
    if (error.status === 409 && typeof studioSave !== "undefined" && studioSave?.dirty()) {
      editor.recovery = null; editor.message = "The preview will refresh after your changes finish saving."; return;
    }
    editor.gestureBlock = null;
    editor.recovery = error.code === "saved_images_unavailable" ? "production" : "retry";
    editor.previewFailed = true;
    editor.message = error.name === "EncodingError" ? (editor.layers ? "Preview failed. Showing previous image." : "Preview image could not load.")
      : error.message || "Preview unavailable.";
    if (error.status === 409) {
      const latest = await api(`/api/motif/campaigns/${editor.campaign}`).catch(() => null);
      if (!current()) return;
      if (latest && (latest.output_run_id !== editor.run || latest.manifest?.revision_id !== editor.revision)) {
        editor.recovery = "stale";
        editor.message = MotifEditorControls.copy.stale;
      }
    }
  } finally {
    editor.pending = false;
    if (waiting && current() && !editor.queued && !editor.preview?.displayed)
      waiting.textContent = "Preview unavailable";
    if (textCurrent(editor)) {
      paintText();
      if (editor.queued) {
        editor.queued = false;
        if (!current() || editor.recovery !== "retry") previewText();
      }
    }
  }
}
// The 26px targets include invisible padding. A click through that padding
// onto actual wording should select and move the wording, not resize it.
const textMoveEvents = new WeakSet();
function textResizeHandle(event) {
  const handle = event.target.closest("[data-mf-corner]");
  if (!handle?.getBoundingClientRect) return handle;
  const rect = handle.getBoundingClientRect();
  const outset = parseFloat(handle.parentElement?.style?.getPropertyValue("--handle-outset")) || 0;
  const center = rect.top + rect.height / 2 + (handle.dataset?.mfCorner?.startsWith("n") ? outset : -outset);
  return Math.abs(event.clientX - rect.left - rect.width / 2) <= 5 &&
    Math.abs(event.clientY - center) <= 5 ? handle : null;
}
function selectTextAtPointer(event, editor) {
  if (!textCurrent(editor) || editor.saving || editor.pending || editor.previewFailed ||
      editor.geometrySequence !== editor.sequence || !editor.geometry ||
      event.button !== 0 || event.isPrimary === false ||
      textResizeHandle(event)) return;
  const rect = $("#text-output").getBoundingClientRect();
  const x = (event.clientX - rect.left) * editor.width / rect.width;
  const y = (event.clientY - rect.top) * editor.height / rect.height;
  const selected = ["cta", "message"].find(id => {
    const bounds = editor.geometry.text_blocks[id]?.bounds;
    return bounds && x >= bounds[0] && x <= bounds[2] && y >= bounds[1] && y <= bounds[3];
  });
  if (selected) textMoveEvents.add(event);
  if (selected && selected !== editor.selected) {
    editor.input?.cancel();
    editor.selected = selected;
    paintText();
  }
}
function bindText() {
  const editor = textEditor;
  // Glyph selection precedes the enlarged frame's move handler. Explicit resize
  // handles retain priority, and overlapping blocks follow their final draw order.
  $("#text-output").addEventListener("pointerdown", event => selectTextAtPointer(event, editor), { capture: true });
  editor.input = MotifManipulation.bind({
    element: $(".mf-direct-selection"), canvas: $("#text-output"),
    moveOnly: event => textMoveEvents.has(event),
    outputSize: () => ({ width: editor.width, height: editor.height }),
    // Direct gestures transform the last measured layers locally. Wording or
    // font changes clear this permission until their new geometry arrives.
    enabled: () => textCurrent(editor) && !editor.saving && !!textBlock(editor) &&
      (editor.input?.active() || (!editor.pending && editor.geometrySequence === editor.sequence) ||
        editor.gestureBlock === editor.selected),
    read: readTextGesture, write: writeTextGesture, move: moveTextGesture,
    resize: resizeTextGesture,
    resizeKey: (start, corner, delta) => resizeTextGesture(start, corner, delta.dx, delta.dy, true),
    onStart: () => {
      clearTimeout(editor.timer);
      // A response already in flight must not replace a held pointer's basis.
      if (editor.pending && editor.input?.active()) editor.sequence++;
    },
    onFinish: ({ keyboard }) => {
      scheduleStudioSave(!keyboard);
      if (!keyboard && editor.geometrySequence !== editor.sequence) {
        clearTimeout(editor.timer);
        previewText();
      }
    },
  });
  editor.observer = new ResizeObserver(sizeTextCanvas);
  editor.observer.observe($("#text-stage"));
  sizeTextCanvas();
  previewText();
}
function endText() {
  const editor = textEditor;
  if (!editor || editor.saving) return false;
  // Destroy can cancel an active gesture. Keep its owner readable during that
  // callback, while preventing a cancelled editor from queuing another preview.
  editor.closing = true;
  clearTimeout(editor.timer);
  editor.observer?.disconnect();
  editor.input?.destroy();
  textEditor = null;
  return true;
}
function resetText() {
  if (!textEditor || textEditor.saving) return;
  textEditor.pendingStyles = {};
  textEditor.savedPlacements = {};
  textEditor.placements = { message: null, cta: null };
  textEditor.anchor = null;
  textEditor.anchorBlocked = false;
  scheduleTextPreview();
}
async function finishText(editor, latest) {
  if (!textCurrent(editor)) return false;
  editor.saving = true;
  paintText();
  try { return await studioApplied(latest, output => {
    editor.run = latest.output_run_id;
    editor.revision = latest.manifest.revision_id;
    editor.brand = copy(latest.output_brief.brand);
    editor.initial = { message: String(output.copy.message ?? ""), cta: String(output.copy.cta ?? "") };
    editor.values = copy(editor.initial);
    editor.all = { message: false, cta: false };
    editor.placements = {};
    editor.preview = null;
    editor.attempt = null;
    editor.anchor = null;
    editor.anchorBlocked = false;
    editor.recovery = null;
    editor.saving = false;
    editor.message = "";
    $("#text-image").src = output.url;
    paintText();
  }); } finally {
    if (textCurrent(editor) && editor.saving) { editor.saving = false; paintText(); }
  }
}
async function applyText() {
  const editor = textEditor, preview = editor?.preview;
  if (!editor || textLengthIssue(editor) || editor.saving || editor.pending || editor.recovery || editor.anchorBlocked || !preview?.displayed || preview.result.blocked || !preview.result.impact.render_outputs.length) return false;
  editor.saving = true;
  let accepted = false;
  paintText();
  try {
    if (!(await imageCleanupReady(editor.campaign, () => textCurrent(editor) && editor.preview === preview && JSON.stringify(textBody(editor)) === JSON.stringify(preview.body)))) {
      editor.saving = false; paintText(); return false;
    }
    editor.attempt = { body: copy(preview.body), digest: preview.result.digest, sequence: editor.sequence,
      values: copy(editor.values), all: copy(editor.all) };
    const applied = await api(`/api/campaigns/${editor.campaign}/text/apply`, { ...preview.body, preview_digest: preview.result.digest });
    accepted = true;
    const latest = await api(`/api/motif/campaigns/${editor.campaign}?after_edit=true`);
    if (latest.manifest?.revision_id !== applied.revision_id) throw { status: 409, message: MotifEditorControls.copy.stale };
    return await finishText(editor, latest);
  } catch (error) {
    if (!textCurrent(editor)) return false;
    editor.saving = false;
    paintText();
    const refused = !accepted && (error.code === "apply_not_accepted" ||
      await imageCapacity(error, "Applying this text layout"));
    editor.recovery = refused ? "apply" : !accepted && error.status === 409 ? "stale" : "uncertain";
    editor.message = refused ? MotifEditorControls.applyFailure(error) :
      editor.recovery === "uncertain" ? MotifEditorControls.copy.uncertain : error.message || MotifEditorControls.copy.stale;
    paintText();
    return false;
  }
}
async function recoverText() {
  const editor = textEditor;
  if (!editor || editor.saving) return;
  if (editor.recovery === "stale") return MotifSave.refreshPage();
  if (editor.recovery === "production") {
    const latest = await api(`/api/motif/campaigns/${editor.campaign}`);
    if (!textCurrent(editor) || editor.recovery !== "production") return;
    useData(latest);
    return navigate("production");
  }
  if (editor.recovery === "retry") return previewText();
  if (editor.recovery === "apply") {
    editor.recovery = null;
    return withProjectApply(applyText);
  }
  const recovery = editor.recovery, sequence = editor.sequence, attempt = editor.attempt;
  const latest = await api(`/api/motif/campaigns/${editor.campaign}`);
  if (!textCurrent(editor) || sequence !== editor.sequence) return;
  let acknowledged = false;
  if (recovery === "uncertain") {
    const receipt = latest.manifest?.edit_receipt;
    acknowledged = !!attempt && receipt?.kind === "text" && receipt.base_revision === attempt.body.revision_id && receipt.preview_digest === attempt.digest;
    if (acknowledged && sequence === attempt.sequence) return finishText(editor, latest);
    if (!acknowledged && latest.manifest?.revision_id !== editor.revision) {
      editor.recovery = "stale"; editor.message = MotifEditorControls.copy.stale; paintText(); return;
    }
  }
  const output = latest.manifest?.outputs.find(o => o.product_id === editor.product && o.market === MARKET[editor.language] && o.ratio === FMT[editor.format].ratio);
  if (!output?.url && !latest.rule_withheld_outputs?.includes(output?.id)) { editor.message = MotifEditorControls.copy.missing; paintText(); return; }
  useData(latest, { applied: acknowledged });
  editor.run = latest.output_run_id;
  editor.revision = latest.manifest.revision_id;
  editor.brand = copy(latest.output_brief.brand);
  if (acknowledged) {
    // The submitted command is saved. Keep only the producer's later intent
    // against that accepted image, including a revert to the original wording.
    for (const field of ["message", "cta"]) {
      editor.initial[field] = String(output.copy[field] ?? "");
      if (editor.values[field] === attempt.values[field] && editor.all[field] === attempt.all[field]) editor.all[field] = false;
      if (JSON.stringify(editor.placements[field]) === JSON.stringify(attempt.body.placements[field])) {
        delete editor.placements[field];
        if (editor.anchor?.id === field) { editor.anchor = null; editor.anchorBlocked = false; }
      }
    }
  }
  editor.attempt = null;
  editor.recovery = null;
  scheduleTextPreview();
}
document.addEventListener("click", event => {
  if (modal !== "text" || !textEditor || textEditor.saving) return;
  const block = event.target.closest("[data-text-block]"), color = event.target.closest("[data-mf-color],[data-mf-color-default]");
  if (block) {
    textEditor.input.cancel();
    textEditor.selected = block.dataset.textBlock;
    paintText();
  } else if (color) {
    changeTextStyle({ color: color.hasAttribute("data-mf-color-default") ? null : color.dataset.mfColor });
  }
});
document.addEventListener("change", event => {
  if (modal !== "text" || !textEditor || textEditor.saving || !event.target.matches("[data-mf-font]")) return;
  changeTextStyle({ font_id: event.target.value });
});

function recordCombinedText(event) {
  const editor = textEditor;
  if (modal !== "text" || !editor || editor.saving || !event.target.matches("[data-mf-value]")) return;
  editor.values = MotifEditorControls.readFields($(".mf-combined-wording")).values;
  if (event.target.dataset.mfValue) {
    editor.selected = event.target.dataset.mfValue;
    event.target.closest(".mf-word-field").querySelector(".mw-field-message")?.remove();
  }
  editor.anchor = null;
  scheduleTextPreview();
}
document.addEventListener("input", recordCombinedText);
async function applyTextToAllProducts(field) {
  const editor = textEditor;
  if (!editor || !textCurrent(editor) || editor.saving || editor.applyingAll || !["message", "cta"].includes(field)) return;
  if (!MotifTextLimits.guardFields([`mf-word-${field}`])) return;
  editor.applyingAll = field;
  editor.all[field] = true;
  paintText();
  try { await flushStudioSave(); }
  finally {
    if (textCurrent(editor)) {
      editor.all[field] = false;
      editor.applyingAll = null;
      paintText();
    }
  }
}
document.addEventListener("click", event => {
  const button = event.target.closest("[data-mf-apply-all]");
  if (!button || button.disabled || modal !== "text") return;
  event.preventDefault();
  applyTextToAllProducts(button.dataset.mfApplyAll).catch(error => toast(error.message));
});
