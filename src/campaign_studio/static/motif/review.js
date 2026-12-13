"use strict";

// Shared text intent, precise blocked-copy guidance, and current image metadata/export.
function wordingIntent(editor) {
  return MotifEditorControls.changes({
    initial: editor.initial, values: editor.values, all: editor.all,
    openingProductId: editor.product, productIds: C.products.map(p => p.id),
    market: MARKET[editor.language],
  });
}
function wordingPatch(editor) {
  const intent = wordingIntent(editor);
  return {
    values: Object.fromEntries(intent.fields.map(f => [f.field, f.field === "cta" ? f.value || null : f.value])),
    field_scopes: Object.fromEntries(intent.fields.map(f => [f.field, f.scope === "all" ? "all_products" : "product"])),
  };
}
function wordingBlockDetails(findings, localTarget = null) {
  const view = MotifWording.fromIssue({ matches: findings.filter(f => f.severity === "blocking") });
  const wording = view.cases.map(item => `${item.product} · ${item.language} · ${item.field}: remove ${item.terms.map(term => `“${term}”`).join(", ")}.`);
  const errors = findings.filter(f => f.severity === "blocking" && !f.context?.phrase).map(f => {
    const [productId, market, ratio] = (f.item || "").split("/");
    const context = f.context || {}, product = C.products.find(p => p.id === (context.product_id || productId));
    const language = Object.keys(MARKET).find(key => MARKET[key] === (context.market || market));
    const format = context.ratio || FMT.find(item => item.ratio.replace(":", "x") === ratio)?.ratio;
    const evidence = f.evidence === "An unbroken copy segment is too wide for the output."
      ? "A word is too wide for its text area. Shorten the word or reset the text layout." : f.evidence;
    return f.item === localTarget ? evidence
      : [context.product_name || product?.name, LANG[language], format, evidence].filter(Boolean).join(" · ");
  });
  return [...new Set([...wording, ...errors])].join("\n");
}
function metadataPath() {
  return `/api/campaigns/${C.id}/runs/${model.output_run_id}/revisions/${model.manifest.revision_id}`;
}
async function saveMetadata(product, language, format, values) {
  return withProjectApply(() => applyMetadata(product, language, format, values));
}
async function applyMetadata(product, language, format, values) {
  if (!model.can_describe)
    throw new Error(
      "Return to the current version before changing its image description.",
    );
  const creativeId = `${C.products[product].id}/${MARKET[language]}/${FMT[format].ratio.replace(":", "x")}`;
  const row = model.metadata.creatives[creativeId];
  const target = metadataPath();
  const formKey = `review/${C.products[product].id}/${language}/${format}`;
  const pending = projectBuffers.form_drafts.fields?.[formKey];
  const submittedFields = pending && JSON.stringify(pending);
  const result = await api(`${target}/metadata/${creativeId}`, {
    mode: "current",
    expected_version: row.version,
    ...values,
  });
  if (!model?.manifest || metadataPath() !== target) return;
  // A delayed snapshot must not replace newer image details from another save.
  if (
    Object.entries(model.metadata.creatives).some(
      ([id, value]) => (result.creatives[id]?.version ?? -1) < value.version,
    )
  )
    return;
  model.metadata = result;
  // Updating image details clears only the fields this request submitted. A
  // newer description typed while it was in flight remains pending and saved.
  if ("description" in values && submittedFields && modal === "inspect" &&
      projectFormKey() === formKey && JSON.stringify(projectFormValues(imageEditorRoot())) === submittedFields) {
    delete projectBuffers.form_drafts.fields[formKey];
    delete projectBuffers.review_drafts[creativeId];
    projectFieldDefaults[formKey] = projectFormValues(imageEditorRoot());
  }
  model.project.base.metadata_snapshot_id = result.snapshot_id;
  projectQueue.applied(model.project);
  // Refresh descriptions under the dialog without recreating its draft or event bindings.
  render({ preserveModal: true });
  if (modal === "inspect" && currentProduct === product && lang === language && currentFormat === format) {
    const image = $('img[data-action="fullsize"]', imageEditorRoot());
    if (image) image.alt = result.creatives[creativeId].description ||
      `Image description not supplied. ${C.products[product].name}, ${LANG[language]}, ${FMT[format].name}.`;
  }
}
async function downloadImage(product, language, format) {
  if (!await flushCurrentWork()) throw new Error("Your changes are still here. Save them before downloading.");
  requireIntactExport();
  const output = outputFor(product, language, format), owner = model;
  if (!output?.url) throw new Error("This image is unavailable. Recover it before downloading.");
  const downloadURL = output.download_url || `/api/campaigns/${C.id}/composition/${deliveryVersion()}/download/${C.products[product].id}/${MARKET[language]}/${FMT[format].ratio.replace(":", "x")}`;
  const response = await fetch(downloadURL);
  if (model !== owner) return;
  if (!response.ok) {
    const body = await response.json();
    const error = Object.assign(new Error(body.message || "The image could not be downloaded."), { code: body.code, status: response.status });
    if (await wordingExportRefused(error)) return;
    throw error;
  }
  const blob = await response.blob();
  if (model !== owner) return;
  const anchor = document.createElement("a"), url = URL.createObjectURL(blob);
  anchor.href = url;
  anchor.download = decodeURIComponent(response.headers.get("Content-Disposition").split("UTF-8''")[1]);
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
function deliveryPath() { return `/api/campaigns/${C.id}/delivery`; }
function deliveryVersion() { return model.composition_version || model.version; }
function requireIntactExport() {
  if (model.composition_issues?.length) throw new Error("Finish the incomplete campaign fields before exporting.");
  if (wordingExportBlocked()) throw new Error("Correct the prohibited wording before exporting.");
  if (currentLayoutFindings().length) throw new Error("Correct the listed image layouts in Studio before exporting.");
  if (!model?.manifest?.metrics.completed_images)
    throw new Error(
      "Nothing to export yet. Open Production to recover or create images.",
    );
  if (!model.composition_version && damagedFiles())
    throw new Error(
      "Saved files are missing or changed. Use local recovery before exporting this version.",
    );
}
let exportRecovery = null;
let exportReceipt = null;
function exportReceiptSummary() {
  const count = exportReceipt?.count ?? model.manifest.metrics.completed_images;
  const unit = exportReceipt?.selected ? `selected image${count === 1 ? "" : "s"}` : `full-size PNG${count === 1 ? "" : "s"}`;
  const missing = exportReceipt?.missing || 0;
  return `${count} ${unit}, the offline overview, and delivery details were sent to your browser.${missing ? ` ${missing} campaign ${missing === 1 ? "image was" : "images were"} unavailable and ${missing === 1 ? "is" : "are"} listed in the report.` : ""}`;
}
function campaignImageCount() {
  const { metrics, outputs } = model.manifest;
  return metrics.expected_images ?? metrics.requested_images ?? outputs?.length ?? metrics.completed_images;
}
let pendingExport = "zip";
let pendingExportSelection = null;
let pendingExportIds = null;
function currentExportSelection() {
  const selected = selectedExportImages();
  const available = model.manifest.outputs.filter(selectableExportImage);
  const allAvailable = selected.length === available.length &&
    selected.every(selectableExportImage);
  return allAvailable && selected.length ? null : selected.map(output => output.id);
}
let reportPreviewURL = null;
async function exportFailure(error, target, snapshot, kind, allowPartial, operationId = null, outputIds = null, capturedIds = null) {
  if (await wordingExportRefused(error)) return;
  if (!model?.manifest || deliveryPath() !== target) return;
  // Never probe or cancel the old job after a rejected session or workspace change.
  if (error.code === "workspace_changed" || error.code === "session") operationId = null;
  let progress = null;
  // Losing connectivity does not invalidate the receipt for a later retry.
  if (operationId && await sameDeliverySession()) {
    try { progress = await api(`${target}/progress/${operationId}`); } catch {}
  }
  const interrupted = kind === "zip" && !error.status && !error.code &&
    (error.name === "TypeError" || error.name === "NetworkError");
  const message = interrupted
    ? "Check that Motif is running, then retry the download."
    : error.message;
  exportRecovery = { target, snapshot, kind, allowPartial, operationId, outputIds, capturedIds, progress, code: error.code, interrupted, message };
  openModal("export-failure");
}
function exportRequiresRefresh(recovery) {
  // Another tab's save is not reflected in this tab's unchanged model version.
  return ["composition_conflict", "stale_snapshot", "stale_report"].includes(recovery?.code);
}
function exportFailureModal() {
  const recovery = exportRecovery, progress = recovery?.progress;
  if (recovery?.code === "workspace_changed") {
    const original = $('meta[name="campaign-workspace-name"]')?.content;
    const detail = original ? `Original folder: ${original}` : "";
    return dialog(
      "The workspace changed.",
      notice("Reopen the original workspace. Restart Motif with the original data folder, then reload this tab and return to Handoff.", detail, "block"),
      btn("Close", "cancelExport", "primary"),
    );
  }
  if (recovery?.code === "font_unavailable") {
    return dialog(
      "A required font is unavailable.",
      notice(recovery.message, "", "block"),
      btn("Close", "cancelExport", "primary"),
    );
  }
  if (exportRequiresRefresh(recovery)) {
    const next = recovery.kind === "report"
      ? "After refreshing, open the report preview again."
      : "After refreshing, review the selected images before choosing Download ZIP again.";
    return dialog(
      "The campaign has changed.",
      `${notice(window.MotifSave.conflictMessage, "", "block")}<p>${next}</p>`,
      btn("Refresh", "retryExport", "primary"),
    );
  }
  const changed = recovery && deliveryVersion() !== recovery.snapshot;
  const failures = progress?.failed_outputs?.length ? progress.failed_outputs : progress?.failed_output ? [progress.failed_output] : [];
  const labels = failures.map(failed => {
    const language = Object.keys(MARKET).find(key => MARKET[key] === failed.market);
    const format = FMT.find(item => item.ratio === failed.ratio || item.ratio.replace(":", "x") === failed.ratio);
    return [failed.product_name, format?.name || failed.ratio, LANG[language] || failed.market].filter(Boolean).join(" · ");
  });
  const detail = labels.length ? labels.length === 1 ? `We couldn’t create ${labels[0]}.` : "We couldn’t create these images:" : recovery?.message || "Try again.";
  const failedList = labels.length > 1 ? `<ul>${labels.map(label => `<li>${esc(label)}</li>`).join("")}</ul>` : "";
  const created = Number.isInteger(progress?.completed) && progress.total > 1 ? `<p>${progress.completed} of ${progress.total} images have been created. Retrying keeps those images and creates the failed ones.</p>` : "";
  const retryLabel = progress?.total === 1 ? "Retry failed image" : "Retry failed images";
  return dialog(
    recovery?.kind === "report" ? "The report could not be opened." :
      recovery?.interrupted ? "The ZIP download was interrupted." : "The download is not ready yet.",
    `${notice(detail, "", "block")}${failedList}${created}${changed ? '<p>Your campaign has changed. Start a new export to include the latest saved edits.</p>' : ''}`,
    btn("Cancel export", "cancelExport") + btn(changed ? "Start new export" : recovery?.kind === "zip" ? progress?.status === "failed" ? retryLabel : "Retry ZIP download" : "Retry report preview", "retryExport", "primary"),
  );
}
async function cancelExport() {
  const previous = exportRecovery;
  if (previous?.operationId && await sameDeliverySession()) {
    try {
      await api(`${previous.target}/cancel`, { operation_id: previous.operationId });
    } catch (error) {
      // An interrupted download can outlive the local process. Dismiss the
      // retry prompt even while offline. Temporary jobs expire server-side.
      if (!previous.interrupted && previous.code !== "session") throw error;
      if (error.status && error.code !== "session") throw error;
    }
  }
  exportRecovery = null;
  closeModal();
}
async function retryExport() {
  const previous = exportRecovery;
  if (!previous || !model?.manifest || deliveryPath() !== previous.target) { closeModal(); return; }
  if (exportRequiresRefresh(previous)) { window.MotifSave.refreshPage(); return; }
  if (!await flushCurrentWork()) return;
  const changed = deliveryVersion() !== previous.snapshot;
  if (changed && previous.operationId && await sameDeliverySession()) await api(`${previous.target}/cancel`, { operation_id: previous.operationId });
  if (previous.kind === "zip") await downloadZIP(previous.allowPartial, changed ? null : previous.operationId, previous.outputIds, previous.capturedIds);
  else await previewReport(previous.allowPartial);
}
async function sameDeliverySession() {
  try {
    // A process owns one workspace and generates a fresh token on startup.
    // Avoid rendering and parsing the whole workbench on every progress poll.
    const token = $('meta[name="campaign-token"]')?.content;
    if (!token) return false;
    const response = await fetch("/api/motif/session", {
      method: "HEAD", mode: "same-origin", redirect: "error", cache: "no-store",
      headers: { "X-Campaign-Token": token },
    });
    return response.status === 204 && token === $('meta[name="campaign-token"]')?.content;
  } catch { return false; }
}
function deliveryCount(completed, total) {
  return total === 1 ? (completed ? "Preparing ZIP…" : "Creating image…") : `Creating images: ${completed} of ${total}.`;
}
function watchDeliveryProgress(campaign, operationId, button) {
  let stopped = false, timer;
  const stages = new Set(["Creating finished images", "Retrying image", "Preparing ZIP", "Checking download", "Download ready"]);
  let detail = null;
  if (button?.parentElement && typeof document.createElement === "function") {
    detail = document.createElement("p"); detail.className = "small muted";
    detail.setAttribute("role", "status"); detail.setAttribute("aria-live", "polite");
    detail.className += " delivery-progress-detail";
    button.parentElement.append(detail);
  }
  async function poll() {
    // A replacement server can reject a request before the browser receives
    // the rejection. Verify the session before sending it any progress IDs.
    if (stopped) return;
    const same = await sameDeliverySession();
    if (stopped || !same) return;
    try {
      const progress = await api(`/api/campaigns/${campaign}/delivery/progress/${operationId}`);
      if (!stopped && detail) detail.textContent = progress.message || "";
      if (!stopped && button && stages.has(progress.stage)) {
        button.textContent = progress.stage === "Creating finished images" && Number.isInteger(progress.completed)
          ? deliveryCount(progress.completed, progress.total)
          : progress.stage + (progress.stage === "Download ready" ? "" : "…");
      }
    } catch { /* The operation may not yet be registered, or its response is closing. */ }
    if (!stopped) timer = setTimeout(poll, 350);
  }
  timer = setTimeout(poll, 200);
  return () => { stopped = true; clearTimeout(timer); detail?.remove(); };
}
async function downloadZIP(allowPartial, retryOperationId = null, outputIds = null, capturedIds = null) {
  // Freeze the exact requested subset before waiting for saves or a response.
  outputIds = outputIds === null ? null : [...outputIds];
  capturedIds = capturedIds === null ? outputIds : [...capturedIds];
  const campaign = C.id;
  if (!await flushCurrentWork()) throw new Error("Your changes are still here. Save them before exporting.");
  if (C.id !== campaign) throw new Error("The campaign changed. Review your selection before downloading.");
  requireIntactExport();
  if (outputIds !== null && (!outputIds.length || outputIds.some(id =>
    !selectableExportImage(model.manifest.outputs.find(output => output.id === id)))))
    throw new Error("Review your selected images before downloading.");
  if (outputIds === null && capturedIds !== null) {
    const currentIds = model.manifest.outputs.filter(selectableExportImage).map(output => output.id);
    if (currentIds.length !== capturedIds.length || capturedIds.some(id => !currentIds.includes(id)))
      throw new Error("The available images changed. Review your selection before downloading.");
  }
  const target = deliveryPath(), snapshot = deliveryVersion();
  const count = outputIds?.length ?? model.manifest.metrics.completed_images;
  const missing = outputIds === null ? Math.max(0, campaignImageCount() - count) : 0;
  const button = $("#overlay [data-action='confirmPartial'], #overlay [data-action='retryExport']") ||
    $("[data-action='exportZip']");
  const label = button?.textContent;
  const operationId = retryOperationId || crypto.randomUUID().replaceAll("-", "");
  try {
    const payload = {
      operation_id: operationId,
      version: snapshot,
      allow_partial: allowPartial,
      ...(outputIds === null ? {} : { output_ids: outputIds }),
    };
    // Poll only while this request is rendering. A rejected session must
    // finish the workspace check before another attempt can start polling.
    const submit = async () => {
      // Until this server reports progress, a retry might still be rejected.
      if (button) {
        button.textContent = "Requesting ZIP…";
        button.setAttribute("aria-busy", "true");
      }
      const stopProgress = watchDeliveryProgress(campaign, operationId, button);
      try {
        return await apiResponse(`${target}/zip`, payload);
      } finally {
        stopProgress();
      }
    };
    const response = await withSessionRenewal(submit, () => {
      if (button) button.textContent = "Checking workspace…";
    });
    if (response.headers.get("Content-Type")?.split(";")[0] !== "application/zip")
      throw new Error("Motif did not receive the ZIP. Try the download again.");
    const blob = await response.blob();
    if (!model?.manifest || deliveryPath() !== target) return;
    const disposition = response.headers.get("Content-Disposition") || "";
    const encoded = disposition.match(/(?:^|;)\s*filename\*=UTF-8''([^;]+)/i);
    const filename = encoded ? decodeURIComponent(encoded[1]) : "Motif.zip";
    const anchor = document.createElement("a");
    const url = URL.createObjectURL(blob);
    try {
      anchor.href = url;
      anchor.download = filename;
      document.body.append(anchor);
      anchor.click();
    } finally {
      anchor.remove();
      // Give the browser's download manager time to take ownership of a large ZIP.
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    exportReceipt = { filename, count, missing, selected: outputIds !== null };
    openModal("export-success");
  } catch (error) {
    await exportFailure(error, target, snapshot, "zip", allowPartial, operationId, outputIds, capturedIds);
  } finally {
    if (button) {
      button.textContent = label;
      button.removeAttribute("aria-busy");
    }
  }
}
async function previewReport(allowPartial = false) {
  requireIntactExport();
  if (!model.manifest.complete && !allowPartial) {
    pendingExport = "report";
    openModal("partial-export");
    return;
  }
  const target = deliveryPath();
  let snapshot = deliveryVersion();
  // Open in response to the click, before the asynchronous validation, so
  // browsers that require an active user gesture can still show the report.
  const tab = window.open("about:blank", "_blank");
  try {
    if (tab) {
      tab.opener = null;
      tab.document.title = "Motif – Report preview";
      tab.document.body.textContent = "Preparing report…";
    }
    if (!await flushCurrentWork()) throw new Error("Your changes are still here. Save them before opening the report.");
    snapshot = deliveryVersion();
    const result = await api(`${target}/report-preview`, {
      version: snapshot,
      allow_partial: allowPartial,
    });
    if (!model?.manifest || deliveryPath() !== target) {
      tab?.close();
      return;
    }
    if (tab) {
      if (!tab.closed) tab.location.replace(result.url);
      if (modal) closeModal();
    } else {
      reportPreviewURL = result.url;
      openModal("open-report");
    }
  } catch (error) {
    tab?.close();
    await exportFailure(error, target, snapshot, "report", allowPartial);
  }
}
document.addEventListener("change", event => {
  if (event.target.matches?.("[data-export-select]")) {
    const id = event.target.dataset.exportSelect;
    if (busy) { event.target.checked = handoffSelection.has(id); return; }
    automaticSelection = false;
    if (event.target.checked) handoffSelection.add(id);
    else handoffSelection.delete(id);
    render();
    $$('[data-export-select]').find(input => input.dataset.exportSelect === id)?.focus({ preventScroll: true });
  }
  if (event.target.id === "overview-filter") {
    filter = event.target.value;
    pageNum = 0;
    render();
    $("#overview-filter")?.focus({ preventScroll: true });
  }
});

// Handoff's modal owns a current-composition description queue, just as Studio
// Inspect does. It never saves a generated-image revision or a form-only draft.
let handoffDescriptionSave = null;
function beginHandoffDescriptionSave() {
  if (page !== "handoff" || modal !== "inspect") return;
  const field = $("#image-description"), campaign = C.id;
  if (!canDescribeCreative(currentProduct, lang, currentFormat)) { field.readOnly = true; return; }
  const product = C.products[currentProduct].id, market = MARKET[lang], ratio = FMT[currentFormat].ratio.replace(":", "x");
  const owner = { field, campaign, product, market, ratio, confirmed: false };
  const queue = compositionSaveQueue({
    capture: () => ({ description: field.value || null, confirmed: owner.confirmed }),
    send: async attempt => {
      if (!await saveProject()) throw new Error("Finish saving the campaign before saving its description.");
      if (C.id !== campaign) throw new Error("The editing target changed before saving.");
      if (!attempt.request) {
        attempt.path = `/api/campaigns/${campaign}/composition/${model.composition_version || model.version}/metadata/${product}/${market}/${ratio}`;
        attempt.request = { description: attempt.captured.description, mode: "current", expected_version: model.metadata.creatives[`${product}/${market}/${ratio}`]?.version || 0 };
      }
      return api(attempt.path, attempt.request);
    },
    accept: async data => {
      if (handoffDescriptionSave?.owner !== owner) return;
      useData(mergeStudioAcknowledgement(model, data), { applied: true });
      $("#description-review")?.remove();
      render({ preserveModal: true });
    },
    changed: state => {
      const status = $("#handoff-description-status");
      if (status) status.textContent = state.phase === "error" || state.phase === "conflict"
        ? state.error?.message || "The description could not be saved. Your changes are still here."
        : state.phase === "saving" ? "Saving description…" : "Changes save automatically.";
      const retry = $('[data-action="retryDescription"]');
      if (retry) {
        retry.hidden = !["error", "conflict"].includes(state.phase);
        retry.textContent = state.phase === "conflict" ? "Refresh" : "Try saving description again";
      }
    },
  });
  handoffDescriptionSave = { owner, queue };
  field.addEventListener("input", () => queue.schedule());
}
async function flushHandoffDescriptionSave() {
  try { return handoffDescriptionSave ? await handoffDescriptionSave.queue.flush() : true; }
  catch { return false; }
}
function endHandoffDescriptionSave() {
  handoffDescriptionSave?.queue.stop(); handoffDescriptionSave = null;
}
