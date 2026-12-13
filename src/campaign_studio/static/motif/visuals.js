"use strict";

// Bounded, decoded presentation reuse. This cache never authorizes a save or export.
const MotifVisuals = (() => {
  const entries = new Map(),
    visible = new Map(), prefetch = new Map(),
    nodeKeys = new WeakMap();
  let running = 0,
    bytes = 0,
    warmTimer = null,
    advicePage = null;
  let staleSnapshot = null, updateAdvice = null, checkGallery = null;
  let uncheckedSnapshot = null, markerCheck = null;
  class StalePreview extends Error {}
  function snapshot() {
    const version = model?.composition_version || model?.version;
    return C?.id && version ? JSON.stringify([C.id, version]) : null;
  }
  function markStale(identity) {
    if (identity && identity === snapshot()) {
      staleSnapshot = identity;
      updateAdvice?.();
    }
  }
  // A warm gallery can display every tile without a request. Check the
  // saved marker in the background, never replacing this tab's work.
  async function checkVersion(identity, campaign, version) {
    if (suspended || !identity || identity !== snapshot() || identity === staleSnapshot) return;
    // Repainting the same view can mount its gallery more than once.
    // A later visit or focus event still needs a fresh check.
    if (markerCheck?.identity === identity) {
      markerCheck.again = true;
      return;
    }
    const check = markerCheck = { identity, again: false };
    let saved;
    try {
      const response = await fetch(
        `/api/motif/campaigns/${encodeURIComponent(campaign)}/preview-version`,
        { cache: "no-store" },
      );
      if (response.ok) saved = (await response.json()).version;
    } catch {
      // An unavailable server is not evidence of a different revision.
    }
    if (check !== markerCheck) return;
    markerCheck = null;
    if (identity !== snapshot() || staleSnapshot === identity) return;
    if (saved && saved !== version) return markStale(identity);
    uncheckedSnapshot = saved ? null : identity;
    updateAdvice?.();
    if (check.again) checkGallery?.();
  }
  // A render, focus, and reconnect can all describe one visit in the same turn.
  let scheduled = false;
  function scheduleGalleryCheck() {
    if (scheduled || !checkGallery) return;
    scheduled = true;
    Promise.resolve().then(() => {
      scheduled = false;
      checkGallery?.();
    });
  }
  window.addEventListener?.("focus", scheduleGalleryCheck);
  window.addEventListener?.("online", scheduleGalleryCheck);
  const staleHint = "This campaign changed. Reload the page to see the latest previews.";
  const limit = 48 * 1024 * 1024;
  function fontKey(product, market, ratio, wording) {
    const placements = product?.framing?.[market]?.[ratio]?.text_placements;
    return ["message", "cta"]
      .filter((id) => wording?.[id])
      .map((id) => {
        const font = placements?.[id]?.font_id || "noto_sans";
        return [font, model.visual_fonts?.[font]];
      });
  }
  // The Production photo route is stable even when planning replaces its file.
  const productionPhoto = /^\/campaigns\/([^/]+)\/sources\/([^/]+)\/[^/?]+$/;
  function key(url) {
    const photo = url?.match(productionPhoto);
    if (photo && photo[1] === C?.id) {
      const id = photo[2];
      const source = model?.visual_sources?.[id] || model?.version;
      const role = model?.value?.products?.find((p) => p.id === id)?.source?.role;
      return JSON.stringify([url, source, role]);
    }
    const match = url?.match(
      /\/api\/campaigns\/([^/]+)\/composition\/[^/]+\/(thumbnails|source-thumbnails)\/([^/?]+)(?:\/([^/?]+)\/([^/?]+))?/,
    );
    if (!match || match[1] !== C.id) return url;
    const [, campaign, kind, productId, market, ratio] = match;
    const product = (model.output_brief || model.value)?.products.find(
      (p) => p.id === productId,
    );
    const source = [product?.source, model.visual_sources?.[productId]];
    if (kind === "source-thumbnails")
      return JSON.stringify([campaign, kind, productId, source]);
    const output = model.manifest?.outputs.find(
      (o) =>
        o.product_id === productId &&
        o.market === market &&
        o.ratio.replace(":", "x") === ratio,
    );
    const brand = (model.output_brief || model.value)?.brand;
    return JSON.stringify([
      campaign,
      kind,
      productId,
      market,
      ratio,
      url.split("?")[1],
      source,
      model.visual_products?.[productId],
      fontKey(product, market, ratio.replace("x", ":"), output?.copy),
      output?.copy,
      product?.framing?.[market]?.[ratio.replace("x", ":")] || {},
      brand?.logo_path,
      model.visual_logo,
      brand?.text_color,
    ]);
  }
  function prune() {
    for (const [id, entry] of entries) {
      if (entries.size <= 96 && bytes <= limit) break;
      if (
        entry.users ||
        entry.nodes?.some((node) => node.isConnected) ||
        !entry.blobURL
      )
        continue;
      URL.revokeObjectURL(entry.blobURL);
      bytes -= entry.bytes;
      entries.delete(id);
    }
  }
  // A reload cancels in-flight reads. Don't start the rest of the gallery
  // queue from their completion handlers while WebKit tears the page down.
  let suspended = null, resumeReads, pageHidden = false, pendingUnload = null;
  function suspend() {
    suspended ??= new Promise(resolve => { resumeReads = resolve; });
  }
  function resume() {
    if (!suspended || pageHidden) return;
    suspended = null;
    resumeReads();
    resumeReads = null;
    pendingUnload = null;
    pump();
  }
  window.addEventListener?.("beforeunload", (event) => {
    suspend();
    pendingUnload = event;
  });
  window.addEventListener?.("pagehide", () => {
    suspend();
    pageHidden = true;
    pendingUnload = null;
    clearTimeout(warmTimer);
  });
  window.addEventListener?.("pageshow", (event) => {
    pageHidden = false;
    resume();
    if (event?.persisted) checkGallery?.();
  });
  function campaignSaveSettled() {
    // A user who cancels Reload may simply wait for the pending save.
    // Resume only reads once that save settles. A refused write still
    // needs an explicit retry. Conflicts wait for the user to refresh.
    if (pendingUnload?.defaultPrevented && !pageHidden && page === "campaign") resume();
  }
  // Both choices prevent beforeunload. Scrolling and raw keystrokes can
  // reach a departing document. Wait for an edit or an activated control
  // before resuming work on a retained page, including keyboard activation.
  function resumeAfterPrompt(event) {
    if (!pendingUnload?.defaultPrevented || !event.isTrusted) return;
    if (event.type !== "input" && !event.target?.closest?.("button, a[href], [role=button]")) return;
    // Capture sees the trusted action before the field or button handles it.
    // Let that edit supersede an older preview before restarting reads.
    const prompt = pendingUnload;
    setTimeout(() => {
      if (pendingUnload !== prompt) return;
      resume();
      // The control may already have mounted a fully cached gallery.
      checkGallery?.();
    }, 0);
  }
  for (const type of ["input", "click"])
    window.addEventListener?.(type, resumeAfterPrompt, { capture: true, passive: true });
  function productionPreviewChanging() {
    if (typeof page === "undefined" || page !== "production") return false;
    const phase = typeof getSaveState === "function" && getSaveState()?.phase;
    return (typeof modal !== "undefined" && modal === "product") ||
      phase === "dirty" || phase === "saving" || model?.unplanned_draft ||
      currentPreparation()?.status === "pending";
  }
  function pump() {
    // Visit mounted cards in reading order. Promote queued prefetch work
    // when it becomes visible without starting another decode for the same key.
    while (!suspended && running < 3 && (visible.size || prefetch.size)) {
      const queue = visible.size ? visible : prefetch;
      const [id, job] = queue.entries().next().value;
      queue.delete(id);
      running++;
      job().finally(() => {
        running--;
        pump();
      });
    }
  }
  function load(url, priority = false) {
    const id = key(url);
    if (entries.has(id)) {
      const entry = entries.get(id);
      if (priority && prefetch.has(id)) {
        visible.set(id, prefetch.get(id));
        prefetch.delete(id);
      }
      entries.delete(id);
      entries.set(id, entry);
      return entry;
    }
    const entry = { id, url, nodes: [], blobURL: null, bytes: 0, users: 0 };
    entry.ready = new Promise((resolve, reject) => {
      const job = async () => {
        try {
          const versioned = url.match(
            /\/api\/campaigns\/([^/]+)\/composition\/[^/]+\//,
          );
          if (versioned && (versioned[1] !== C.id || key(url) !== id ||
              (url.includes("/thumbnails/") && productionPreviewChanging())))
            throw new Error("Preview was superseded");
          const currentVersion = model?.composition_version || model?.version;
          if (versioned && staleSnapshot && staleSnapshot === snapshot())
            throw new StalePreview(staleHint);
          const requestURL =
            versioned && currentVersion
              ? url.replace(
                  /\/composition\/[^/]+\//,
                  `/composition/${currentVersion}/`,
                )
              : url;
          const response = await fetch(requestURL);
          if (!response.ok) {
            if (versioned && response.status === 409) {
              const failure = await response.json().catch(() => null);
              if (failure?.code === "composition_conflict") {
                markStale(JSON.stringify([versioned[1], currentVersion]));
                throw new StalePreview(staleHint);
              }
            }
            throw new Error("Preview unavailable");
          }
          const blob = await response.blob();
          if (productionPhoto.test(url) && key(url) !== id)
            throw new Error("Preview was superseded");
          if (!blob.type.startsWith("image/"))
            throw new Error("Preview unavailable");
          const blobURL = URL.createObjectURL(blob),
            image = new Image();
          image.src = blobURL;
          try {
            await image.decode();
          } catch (error) {
            URL.revokeObjectURL(blobURL);
            throw error;
          }
          entry.image = image;
          entry.blobURL = blobURL;
          entry.pixelBytes = image.naturalWidth * image.naturalHeight * 4;
          entry.bytes = blob.size + entry.pixelBytes;
          bytes += entry.bytes;
          resolve(entry);
          prune();
        } catch (error) {
          entries.delete(id);
          reject(error);
        }
      };
      (priority ? visible : prefetch).set(id, job);
    });
    // Prefetch is best effort; an actual visible image offers its normal retry on revisit.
    entry.ready.catch(() => {});
    entries.set(id, entry);
    pump();
    return entry;
  }
  function image(url, alt = "") {
    if (!url) return "";
    return `<img data-visual-url="${esc(url)}" alt="${esc(alt)}">`;
  }
  function mount(root = document) {
    // The live region outlives gallery replacement. Keep one announcement
    // through tab switches while the same set of photos is unavailable.
    const scope = root.closest?.("main") || root;
    const advice = scope.querySelector?.(".pr-preview-advice");
    const live = typeof document !== "undefined" && document.getElementById?.("preview-status");
    // Production and Studio share a live region during the same outage.
    const view = advice ? C.id : null;
    if (live?.textContent && view !== advicePage) live.textContent = "";
    advicePage = view;
    const identity = snapshot();
    if (identity !== staleSnapshot) staleSnapshot = null;
    if (identity !== uncheckedSnapshot) uncheckedSnapshot = null;
    const gallery = advice && page === "review" && reviewTab !== "product";
    function syncAdvice() {
      if (!advice || updateAdvice !== syncAdvice) return;
      const missing = "img[data-visual-url]:not([src])";
      const stale = identity && staleSnapshot === identity && identity === snapshot();
      const message = stale ? staleHint :
        scope.querySelector(missing + "[title]")
          ? "Some previews couldn’t load. Reopen this view to retry."
          : gallery && identity && identity === uncheckedSnapshot
            ? "Motif couldn’t check for changes. It will check again when you return or reconnect." : "";
      if (advice.textContent !== message) advice.textContent = message;
      if (live && live.textContent !== message &&
          (message || !scope.querySelector("img[data-visual-url]:not([src])")))
        live.textContent = message;
    }
    updateAdvice = advice ? syncAdvice : null;
    checkGallery = null;
    if (gallery && identity) {
      const campaign = C.id, version = model.composition_version || model.version;
      checkGallery = () => checkVersion(identity, campaign, version);
      scheduleGalleryCheck();
    }
    if (staleSnapshot || uncheckedSnapshot || advice?.textContent || live?.textContent) syncAdvice();
    for (const placeholder of $$("img[data-visual-url]", root)) {
      if (
        placeholder.dataset.visualMounted &&
        nodeKeys.get(placeholder) === key(placeholder.dataset.visualUrl)
      )
        continue;
      const url = placeholder.dataset.visualUrl,
        entry = load(url, true);
      entry.users++;
      const install = () => {
        if (!placeholder.isConnected || placeholder.dataset.visualUrl !== url)
          return;
        // A newer plan can target this same mounted card during decoding.
        if (productionPhoto.test(url) && key(url) !== entry.id) return;
        const node =
          entry.nodes.find((image) => !image.isConnected) ||
          (entry.nodes.length ? entry.image.cloneNode() : entry.image);
        for (const attribute of [...node.attributes])
          if (attribute.name !== "src") node.removeAttribute(attribute.name);
        for (const attribute of [...placeholder.attributes])
          if (!["src", "title", "data-preview-stale", "aria-describedby"].includes(attribute.name))
            node.setAttribute(attribute.name, attribute.value);
        node.dataset.visualMounted = "true";
        nodeKeys.set(node, entry.id);
        if (!entry.nodes.includes(node)) {
          entry.nodes.push(node);
          if (node !== entry.image) {
            entry.bytes += entry.pixelBytes;
            bytes += entry.pixelBytes;
          }
        }
        placeholder.replaceWith(node);
        if (live?.textContent || (advice?.textContent && placeholder.title)) updateAdvice?.();
        prune();
      };
      const release = () => {
        entry.users--;
        prune();
      };
      if (entry.blobURL) {
        install();
        release();
      } else
        entry.ready
          .then(install)
          .catch((error) => {
            if (placeholder.isConnected && placeholder.dataset.visualUrl === url &&
                (!productionPhoto.test(url) || key(url) === entry.id)) {
              if (error instanceof StalePreview && identity === snapshot() && identity === staleSnapshot) {
                placeholder.dataset.previewStale = "true";
                if (live) placeholder.setAttribute?.("aria-describedby", "preview-status");
              }
              placeholder.title = placeholder.dataset.previewStale
                ? staleHint : "Preview unavailable. Reopen this view to retry.";
              updateAdvice?.();
            }
          })
          .finally(release);
    }
    clearTimeout(warmTimer);
    if (
      page === "production" ||
      (page === "review" && reviewTab !== "product")
    ) {
      const campaign = C.id,
        version = model?.composition_version || model?.version;
      warmTimer = setTimeout(() => {
        if (
          C.id !== campaign ||
          (model?.composition_version || model?.version) !== version ||
          studioWorkspace || (staleSnapshot && staleSnapshot === snapshot()) ||
          // Planning can retire every preview URL. The updated Production
          // cards mount again when it finishes, including after a retry.
          productionPreviewChanging()
        )
          return;
        for (const output of model?.manifest?.outputs || [])
          if (output.market === MARKET[lang] && output.gallery_url)
            load(output.gallery_url);
      }, 400);
    }
  }
  return {
    image, mount, key, load, fontKey, campaignSaveSettled,
    get pendingResume() { return suspended; },
    // A cancelled leave prompt may keep this tab and its pending saves alive.
    get leaving() { return pageHidden || (!!pendingUnload && !pendingUnload.defaultPrevented); },
  };
})();
window.MotifVisuals = MotifVisuals;
