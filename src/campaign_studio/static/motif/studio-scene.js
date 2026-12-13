"use strict";

// A product visit owns the scene. Tool selection never owns persistence or pixels.
class StudioScene {
  constructor(owner) {
    this.owner = owner;
    owner.scene = this;
    this.sequence = 0;
    this.events = new AbortController();
    this.layers = null;
    this.blocks = {};
    this.selected = owner.textBlock || "message";
    this.ready = false;
    this.closed = false;
    this.previewTimer = null;
    this.previewError = null;
    this.previewAfterRecovery = false;
    this.rejectedPreviewVersion = null;
    this.gesture = null;
    this.scopeSequence = 0;
    this.pending = false;
    this.queued = false;
    this.prepareTarget();
    this.mount();
    this.createSaveQueue();
    const held = owner.scenes?.get(this.sceneKey());
    if (held) {
      this.layers = held.layers;
      this.blocks = copy(held.blocks);
      this.logo = copy(held.logo);
      this.ready = true;
      this.paint();
    }
    this.setMode(owner.mode);
    if (!held) this.refresh();
  }
  sceneKey() {
    return studioThumbnailSignature(
      outputFor(currentProduct, lang, this.format),
      this.format,
    );
  }
  get pendingStyles() {
    return this.state.pendingStyles;
  }
  resource(url, key) {
    this.owner.resources ||= new Map();
    if (!this.owner.resources.has(key)) {
      const promise = decodedImage(url).catch((error) => {
        this.owner.resources.delete(key);
        throw error;
      });
      this.owner.resources.set(key, promise);
      while (this.owner.resources.size > 8)
        this.owner.resources.delete(this.owner.resources.keys().next().value);
    }
    return this.owner.resources.get(key);
  }
  current() {
    return (
      !this.closed &&
      studioWorkspace === this.owner &&
      this.owner.scene === this
    );
  }
  prepareTarget() {
    this.product = this.owner.product;
    this.market = MARKET[lang];
    this.format = currentFormat;
    this.size = FMT[this.format];
    this.target = `${this.product}/${this.market}/${this.size.ratio.replace(":", "x")}`;
    const product = model.output_brief.products.find(
      (p) => p.id === this.product,
    );
    this.prepared = product.source.role === "prepared_product";
    this.sourceSubject = copy(product.source.subject_box || null);
    this.state = {
      framing: {
        focal_x: 0.5,
        focal_y: 0.5,
        zoom: 1,
        copy_placement: "top",
        subject_box: null,
        inherit_subject: true,
        logo_placement: null,
        text_placements: {},
        ...copy(product.framing?.[this.market]?.[this.size.ratio] || {}),
      },
      values: {
        message: String(valueFor(currentProduct, lang, "headline") || ""),
        cta: String(valueFor(currentProduct, lang, "cta") || ""),
      },
      scopes: {},
      pendingStyles: {},
      asset: null,
      description: model.metadata?.creatives?.[this.target]?.description || "",
    };
    this.saved = copy(this.state);
    this.brand = copy(model.output_brief.brand);
  }
  mount() {
    // Format changes reuse the shell. A previous preview warning belongs to its own scene.
    this.status("");
    const slot = $('[data-ws-slot="surface"]', this.owner.root);
    slot.innerHTML = `<div class="ws-scene-stage"><div class="ws-scene-output"><canvas class="ws-scene-canvas" width="${this.size.w}" height="${this.size.h}" aria-label="Editable campaign image"></canvas>${MotifEditorControls.selection("Headline")}<div class="ws-scene-missing" hidden><strong>Your logo belongs here.</strong><button type="button" class="btn" data-scene-action="upload">Attach a logo</button></div><div class="ws-scene-safety" tabindex="0" role="group" aria-label="Marked product area. Arrow keys move it; Shift and arrows resize it." hidden><span>PRODUCT AREA</span></div></div></div>`;
    this.stage = $(".ws-scene-stage", slot);
    this.output = $(".ws-scene-output", slot);
    this.canvas = $(".ws-scene-canvas", slot);
    this.selection = $(".mf-direct-selection", slot);
    this.output.tabIndex = 0;
    this.selection.hidden = true;
    this.resizeObserver = new ResizeObserver(() => this.scheduleSurfaceResize());
    this.resizeObserver.observe(this.stage);
    this.sizeSurface();
    const events = { signal: this.events.signal };
    window.addEventListener("online", () => this.resumeLocalSave(), events);
    this.output.addEventListener(
      "pointerdown",
      (event) => this.pointerDown(event),
      events,
    );
    this.output.addEventListener(
      "pointermove",
      (event) => this.pointerMove(event),
      events,
    );
    this.output.addEventListener(
      "pointerup",
      (event) => this.pointerEnd(event),
      events,
    );
    this.output.addEventListener(
      "pointercancel",
      (event) => this.pointerEnd(event, true),
      events,
    );
    this.output.addEventListener(
      "lostpointercapture",
      (event) => {
        if (this.gesture) this.pointerEnd(event, true);
      },
      events,
    );
    this.output.addEventListener(
      "keydown",
      (event) => this.keyDown(event),
      events,
    );
    this.owner.root.addEventListener(
      "click",
      (event) => this.click(event),
      events,
    );
    this.owner.root.addEventListener(
      "input",
      (event) => this.input(event),
      events,
    );
    this.owner.root.addEventListener(
      "change",
      (event) => this.input(event),
      events,
    );
    // Keep the already visible format while the first layer packet is prepared.
    const output = outputFor(currentProduct, lang, this.format);
    if (output?.url && !this.owner.scenes?.has(this.sceneKey()))
      decodedImage(output.gallery_url || output.url)
        .then((image) => {
          if (this.current() && !this.layers)
            this.canvas
              .getContext("2d")
              .drawImage(image, 0, 0, this.size.w, this.size.h);
        })
        .catch(() => {});
  }
  scheduleSurfaceResize() {
    // A size write can change the stage itself. Let the observer finish
    // delivering this batch before measuring and painting the final bounds.
    if (this.resizeFrame != null || this.closed) return;
    this.resizeFrame = requestAnimationFrame(() => {
      this.resizeFrame = null;
      if (!this.closed) this.sizeSurface();
    });
  }
  sizeSurface() {
    const width = Math.max(
      1,
      Math.min(
        this.stage.clientWidth,
        (this.stage.clientHeight * this.size.w) / this.size.h,
      ),
    );
    this.output.style.width = `${width}px`;
    this.output.style.height = `${(width * this.size.h) / this.size.w}px`;
    this.paintSelection();
    // A shorter window can hide Reset even after the preview error has settled.
    if (this.state.pendingTextReset && this.owner.mode === "text") {
      const active = document.activeElement;
      // WebKit can leave focus on the main region after a pointer click.
      if (active === document.body || active?.id === "main" ||
          ["reset-text", "retry"].includes(active?.dataset?.sceneAction)) {
        const panel = this.owner.root.querySelector(".ws-control-body");
        if (panel && panel.scrollHeight > panel.clientHeight) panel.scrollTop = panel.scrollHeight;
      }
    }
  }
  body(state = this.state, { preview = false } = {}) {
    const body = {
      revision_id: model.composition_version || model.version,
      product_id: this.product,
      market: this.market,
      ratio: this.size.ratio,
      values: {},
      field_scopes: {},
    };
    if (
      preview ||
      JSON.stringify(state.framing) !== JSON.stringify(this.saved.framing)
    )
      body.framing = copy(state.framing);
    if (preview && state.pendingTextReset) body.reset_text_layout = true;
    for (const field of ["message", "cta"]) {
      if (
        preview ||
        state.values[field] !== this.saved.values[field] ||
        JSON.stringify(state.scopes[field]) !==
          JSON.stringify(this.saved.scopes[field])
      ) {
        body.values[field] =
          field === "cta" ? state.values[field] || null : state.values[field];
        body.field_scopes[field] = state.scopes[field]?.kind || "product";
      }
    }
    if (
      state.asset &&
      (preview || state.asset.reference !== this.saved.asset?.reference)
    ) {
      body.replacement = state.asset.reference;
      body.provenance = state.asset.provenance;
    }
    if (!preview && (state.description !== this.saved.description ||
        state.confirmDescription !== this.saved.confirmDescription))
      body.description_edit = {
        description: state.description || null,
        expected_version:
          model.metadata?.creatives?.[this.target]?.version || 0,
      };
    return body;
  }
  // Only a pre-handler session refusal can trigger immediate renewal. A lost
  // save reply uses the queue's separate, receipt-backed recovery path.
  async requestScene(action, body, { signal, interrupted = false } = {}) {
    const url = `/api/campaigns/${this.owner.campaign}/scene/${action}`;
    const send = () => api(url, body, { signal });
    const expired = error => error.status === 403 && error.code === "session";
    if (!interrupted) {
      try { return await send(); }
      catch (error) { if (!expired(error)) throw error; }
    }
    const reconnect = () => Object.assign(new Error(
      "Motif couldn’t reconnect. Keep this tab open, check that Motif is running, and try again.",
    ), { code: "session" });
    const session = await readLocalSession().catch(() => null);
    if (!this.current() || signal?.aborted) throw new Error("The editing target changed.");
    if (!session) {
      if (interrupted) throw new TypeError("No local session");
      throw reconnect();
    }
    if (!session.sameWorkspace) {
      const original = $('meta[name="campaign-workspace-name"]')?.content;
      throw Object.assign(new Error(
        "The workspace changed. Keep this tab open. Restart Motif with the original data folder, then try again." +
        (original ? `\nOriginal folder: ${original}` : ""),
      ), { code: "workspace_changed" });
    }
    $('meta[name="campaign-token"]').content = session.token;
    try { return await send(); }
    catch (error) { throw expired(error) ? reconnect() : error; }
  }
  createSaveQueue() {
    const scene = this;
    this.queue = compositionSaveQueue({
      capture: () => copy(scene.state),
      prepare: async (automatic) => {
        if (scene.gesture || scene.uploading || scene.lengthIssue())
          return false;
        // A lost response still owns its original request. A newer layout
        // can only be prepared after that exact receipt has been checked.
        if (scene.queue.state().pending) return true;
        const needsLayout = () =>
          scene.state.pendingTextReset ||
          Object.keys(scene.pendingStyles).some((id) => scene.state.values[id].trim());
        if (needsLayout()) {
          // The edit already requested this layout. Leave its recovery
          // message in place until new input or an explicit retry.
          if (automatic && !scene.pending && scene.previewError &&
              scene.failedPreviewSequence === scene.sequence &&
              scene.failedPreviewVersion === (model.composition_version || model.version))
            return false;
          await scene.refresh();
          // The first packet may predate Reset or a newer style choice.
          if (!scene.previewError && needsLayout()) await scene.refresh();
          if (scene.queue.state().error?.status === 409) return false;
          if (needsLayout()) {
            if (["workspace_changed", "session"].includes(scene.previewError?.code))
              throw scene.previewError;
            const error = new Error(scene.previewFailure(scene.previewError, true));
            scene.status(error.message, true);
            throw error;
          }
        }
        return true;
      },
      changed: (state) => {
        // An interruption on localhost rarely triggers a browser online event.
        // Limit the fallback to one timer for the exact outstanding edit.
        clearTimeout(scene.resumeTimer);
        if (!scene.current()) return;
        if (state.error) {
          const progress = scene.owner.root.querySelector?.("[data-preview-wait]");
          if (progress) progress.textContent = "";
        }
        if (state.phase === "conflict" && !scene.ready && scene.stage)
          scene.stage.classList.add("is-outdated");
        if (state.error?.scheduleSceneRetry)
          scene.resumeTimer = setTimeout(() => scene.resumeLocalSave(), 3000);
        if (["session", "workspace_changed"].includes(state.error?.code) &&
            state.error.code === scene.previewError?.code)
          scene.status("");
        paintStudioSave(state);
      },
      send: async (attempt) => {
        if (!(await saveProject()))
          throw Object.assign(
            new Error(
              getSaveState()?.problem?.phase === "conflict"
                ? MotifSave.conflictMessage
                : "Campaign changes could not be saved.",
            ),
            { status: getSaveState()?.problem?.phase === "conflict" ? 409 : 0 },
          );
        if (!scene.current()) throw new Error("The editing target changed.");
        // A retried save can cancel its old preview before the receipt
        // arrives. Remember that the replacement still needs feedback.
        if (attempt.request && (scene.readController || scene.rasterDirty))
          scene.previewAfterRecovery = true;
        attempt.request ||= scene.body(attempt.captured);
        // A slow preview can still be on its way to the server when this
        // write advances the version. Cancel the read before sending the save.
        scene.supersedePreview();
        try {
          return await scene.requestScene("save", attempt.request, { interrupted: attempt.interrupted });
        } catch (error) {
          // Only the local scene endpoint records a receipt for this exact edit.
          if (error.name === "TypeError" && !error.status) {
            const scheduleSceneRetry = !attempt.interrupted;
            attempt.interrupted = true;
            throw Object.assign(new Error(
              "Lost connection to Motif. Keep this tab open and check that Motif is running.",
            ), { sceneDisconnected: true, scheduleSceneRetry });
          }
          throw error;
        }
      },
      accept: (response, submitted) => {
        if (!scene.current()) return;
        const data = mergeStudioAcknowledgement(model, response);
        scene.saved = copy(submitted);
        useData(data, { applied: true });
        scene.brand = copy(data.output_brief.brand);
        if (data.metadata?.creatives?.[scene.target]?.reset_reason !== "source_changed")
          scene.owner.root.querySelector?.("#description-review")?.remove();
        // A lost save response can leave a newer preview reading the old version.
        // Retry just that read once this scene's own write is acknowledged.
        if (scene.readController) {
          scene.supersedePreview();
          scene.showPreviewProgress();
        } else if (scene.previewAfterRecovery || scene.previewError?.name === "TypeError" ||
                 ["workspace_changed", "session"].includes(scene.previewError?.code)) {
          scene.showPreviewProgress();
          scene.schedulePreview();
        }
        scene.previewAfterRecovery = false;
        scene.recoverSupersededPreview();
        // The saved version changes, but the same local scene and any newer input remain.
        scene.publishThumbnail();
        refreshStudioTargets();
        paintWordingAvailability();
      },
    });
    studioSave = this.queue;
  }
  resumeLocalSave() {
    if (!this.current()) return;
    const state = this.queue.state();
    if (state.error?.sceneDisconnected && !state.busy && state.dirty)
      void this.queue.flush().catch(() => {});
  }
  lengthIssue() {
    return (
      MotifTextLimits.issue("mf-word-message", this.state.values.message) ||
      MotifTextLimits.issue("mf-word-cta", this.state.values.cta) ||
      MotifTextLimits.issue("image-description", this.state.description)
    );
  }
  refresh() {
    if (this.pending) return this.previewWork;
    this.previewWork = this.performRefresh();
    return this.previewWork;
  }
  supersedePreview() {
    if (!this.readController) return;
    this.queued = true;
    this.readController.abort();
  }
  showPreviewProgress() {
    const progress = this.owner.root.querySelector?.("[data-preview-wait]");
    if (progress && !progress.textContent) progress.textContent = "Updating preview…";
  }
  recoverSupersededPreview() {
    if (!this.rejectedPreviewVersion || this.rejectedPreviewVersion ===
        (model.composition_version || model.version)) return;
    this.rejectedPreviewVersion = null;
    if (this.owner.root.querySelector?.(".ws-control-footer.is-stale")) {
      // The confirmed save ends the warning. Use the same progress element
      // as a slow preview, even before its delay has elapsed.
      this.status("");
      this.showPreviewProgress();
    }
    this.schedulePreview();
  }
  acceptsProduction(result) {
    const queue = this.queue.state();
    if (queue.pending || queue.error?.status === 409) return false;
    // Finishing a different source may legitimately advance this document.
    // Reusing the open editor requires the same authored work, description,
    // and artwork. Never attach a new version to another tab's old controls.
    const same = model.project?.authored_hash === result.project?.authored_hash &&
      model.visual_sources?.[this.product] === result.visual_sources?.[this.product] &&
      model.visual_products?.[this.product] === result.visual_products?.[this.product] &&
      model.visual_logo === result.visual_logo &&
      model.metadata?.creatives?.[this.target]?.version ===
        result.metadata?.creatives?.[this.target]?.version;
    if (same) return true;
    clearTimeout(this.previewTimer);
    this.readController?.abort();
    this.queue.conflict(Object.assign(new Error("This campaign changed."), {
      status: 409, code: "composition_conflict",
    }));
    return false;
  }
  productionFinished() {
    if (!this.current() || this.queue?.state().error?.status === 409) return;
    // The same run's terminal poll and the rejected preview can arrive in
    // either order. Only retry a read, built from the current scene.
    if (this.pending) this.retryIfBusy = true;
    else if (this.previewError?.code === "busy") this.schedulePreview();
    else if (this.previewError?.code === "composition_conflict")
      this.recoverSupersededPreview();
  }
  async performRefresh() {
    if (!this.current() || this.gesture) return;
    if (this.pending) {
      this.queued = true;
      return;
    }
    if (this.lengthIssue()) {
      const progress = this.owner.root.querySelector?.("[data-preview-wait]");
      if (progress) progress.textContent = "";
      this.status(this.lengthIssue());
      return;
    }
    this.pending = true;
    // A retry keeps its button mounted and focused. Hold the previous
    // message height so a shorter progress label does not move the button.
    const foot = this.owner.root.querySelector?.('[data-ws-slot="commit"]');
    const retry = foot?.querySelector('[data-scene-action="retry"]');
    const message = retry && foot.querySelector('[data-ws-slot="status"]');
    const previous = message?.textContent, retrying = "Retrying preview…";
    if (retry) {
      retry.setAttribute("aria-busy", "true");
      retry.setAttribute("aria-disabled", "true");
      message.style.minHeight = message.getBoundingClientRect().height + "px";
      message.textContent = retrying;
    }
    const progress = this.owner.root.querySelector?.("[data-preview-wait]");
    const wait = !retry && progress && setTimeout(() => {
      if (this.current() && !this.queue?.state().error) this.showPreviewProgress();
    }, 650);
    this.retryIfBusy = false;
    const sequence = this.sequence;
    const revision = model.composition_version || model.version;
    this.rejectedPreviewVersion = null;
    const controller = this.readController = new AbortController();
    try {
      const result = await this.requestScene(
        "preview",
        this.body(this.state, { preview: true }),
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      this.readController = null;
      const [source, logo, blocks] = await Promise.all([
        this.resource(result.source.url, result.source.key),
        result.logo ? this.resource(result.logo.url, result.logo.key) : null,
        Promise.all(
          Object.entries(result.text_blocks).map(async ([id, block]) => [
            id,
            { ...block, image: await decodedImage(block.url) },
          ]),
        ),
      ]);
      if (!this.current() || sequence !== this.sequence || this.gesture) return;
      // A save may acknowledge the same scene while this read is running. Its pixels
      // are still valid if input did not change; version never authorizes a write here.
      this.layers = {
        source,
        logo,
        blocks: Object.fromEntries(blocks),
        prepared: result.source.prepared,
      };
      this.blocks = copy(result.text_blocks);
      this.logo = result.logo ? copy(result.logo) : null;
      this.ready = true;
      this.previewError = null;
      this.findings = result.findings;
      this.rasterDirty = false;
      this.previewAfterRecovery = false;
      if (this.state.pendingTextReset) {
        this.state.framing.copy_placement = result.framing.copy_placement;
        this.state.framing.text_placements = copy(result.framing.text_placements || {});
        delete this.state.pendingTextReset;
        this.queue.schedule();
      }
      let styled = false;
      for (const [id, style] of Object.entries(this.pendingStyles))
        if (this.blocks[id]) {
          this.state.framing.text_placements[id] = {
            ...this.blocks[id].placement,
            ...style,
          };
          delete this.pendingStyles[id];
          styled = true;
        }
      if (styled) this.changed({ raster: true });
      this.paint();
      this.paintControlsState();
      this.publishThumbnail();
      this.status("");
    } catch (error) {
      if (!this.current() || sequence !== this.sequence || controller.signal.aborted) return;
      const saveConflict = this.queue?.state().error?.status === 409;
      if (!saveConflict && (
        (this.retryIfBusy && error.code === "busy") ||
        (error.status === 409 && revision !== (model.composition_version || model.version))
      ))
        this.queued = true;
      else {
        this.previewError = error;
        this.failedPreviewSequence = sequence;
        this.failedPreviewVersion = revision;
        if (error.status === 409) this.rejectedPreviewVersion = revision;
        const sameSaveError = ["session", "workspace_changed"].includes(error.code) &&
          error.code === this.queue?.state().error?.code;
        if (!saveConflict && !sameSaveError) {
          const updating = error.code === "composition_conflict" &&
            typeof operation !== "undefined" && operation?.active && operation.run_id === model.run?.id;
          // Retrying a confirmed stale version cannot load newer artwork. A save
          // awaiting a receipt or a running production job can still supply it.
          const staleRead = error.status === 409 && error.code === "composition_conflict";
          if (staleRead && (this.queue.state().pending || this.queue.busy())) {
            // This tab may already have committed the edit. Save recovery
            // owns the next action until the server confirms its receipt.
            this.status("Preview out of date.");
          } else if (staleRead && !updating) {
            this.queue.conflict(error);
          } else {
            this.status(updating ? "Preview out of date. Checking production…" : this.previewFailure(error), true);
          }
        }
      }
    } finally {
      this.readController = null;
      clearTimeout(wait);
      if (retry) {
        retry.removeAttribute("aria-busy");
        retry.removeAttribute("aria-disabled");
        message.style.minHeight = "";
        if (message.textContent === retrying) message.textContent = previous;
      }
      this.pending = false;
      if (this.current() && (this.queued || sequence !== this.sequence)) {
        this.queued = false;
        // A newer read continues the same visible wait. Clearing the status
        // here flashes it off between the two responses.
        this.schedulePreview();
      } else if (progress && this.current()) progress.textContent = "";
    }
  }
  schedulePreview() {
    clearTimeout(this.previewTimer);
    const timer = this.previewTimer = setTimeout(async () => {
      // A save already on the wire may have advanced the stored version.
      // Only this debounced read waits. A new edit still owns its own timer.
      while (this.current() && timer === this.previewTimer) {
        const error = this.queue?.state().error;
        if (error?.status === 409) return;
        // A lost reply may hide a committed save. Let the receipt check
        // reconnect once and supply the correct version before reading.
        if (error?.sceneDisconnected || ["workspace_changed", "session"].includes(error?.code)) {
          this.previewAfterRecovery = true;
          return;
        }
        const saving = this.queue?.currentSave?.();
        if (!saving) {
          if (this.departure) {
            this.departure.preview = true;
            return;
          }
          // Both Leave and Stay prevent beforeunload. A trusted control click
          // or edit resumes the same queue as the gallery. Back resumes it too.
          const resume = typeof MotifVisuals !== "undefined" && MotifVisuals.pendingResume;
          if (!resume) return this.refresh();
          const button = this.owner.root.querySelector?.("[data-resume-preview]");
          if (button && !MotifVisuals.leaving) button.hidden = false;
          await resume;
          if (button && this.current()) {
            if (button === document.activeElement)
              this.owner.root.querySelector('[data-ws-mode][aria-pressed="true"]')?.focus();
            button.hidden = true;
          }
          continue;
        }
        try { await saving; } catch { /* The save queue owns the error. */ }
        // The queue can immediately start saving another captured edit.
        // Give its preparation a chance to install that request.
        await Promise.resolve();
      }
    }, 180);
  }
  changed({ raster = false, immediate = false, provisional = false } = {}) {
    this.sequence++;
    if (raster) this.rasterDirty = true;
    this.queue.schedule(immediate ? 0 : 1000);
    this.paint();
    this.paintControlsState();
    // A pending raster can be skipped or discarded while a pointer is held.
    // Resume it after the gesture, even when that gesture only moved a layer.
    if (raster || this.rasterDirty) this.schedulePreview();
    if (!this.gesture) this.publishThumbnail({ provisional });
  }
  previewFailure(error, needsLayout = this.state.pendingTextReset || Object.keys(this.pendingStyles).length) {
    if (["session", "workspace_changed"].includes(error?.code)) return error.message;
    if (error?.name === "TypeError" && !error.status)
      return "The preview could not update. Check that Motif is running. Retry the preview.";
    if (error?.message && (error.status ?? 0) < 500 && error.message !== "The action could not finish." &&
        (!needsLayout || error.status))
      return error.message;
    if (needsLayout)
      return "The text preview could not be prepared. Retry the preview to keep your layout and style choices.";
    return "The preview could not update. Retry the preview.";
  }
  status(message, retry = false) {
    if (!this.current()) return;
    const foot = $('[data-ws-slot="commit"]', this.owner.root);
    // The footer can grow again when a second preview attempt fails.
    // Keep a visible Reset in view without scrolling away from a field.
    const controls = this.owner.root.querySelector?.(".ws-control-body");
    const reset = controls?.querySelector('[data-scene-action="reset-text"]');
    // Keep the focused control through repeated failures. On success,
    // return keyboard users to the selected tool without stealing focus
    // from a field they moved to while the request was in flight.
    const retryButton = foot.querySelector?.('[data-scene-action="retry"]');
    const returnFocus = retryButton && retryButton === document.activeElement;
    // A viewport resize while Retry is busy can push Reset below the panel.
    const keepReset = message && reset && (
      (returnFocus && this.state.pendingTextReset) ||
      reset.getBoundingClientRect().bottom <= controls.getBoundingClientRect().bottom + 1
    );
    foot.classList?.toggle("is-stale", message === "Preview out of date.");
    foot.hidden = !message;
    if (retry && retryButton) {
      const text = foot.querySelector('[data-ws-slot="status"]');
      if (text.textContent !== message) text.textContent = message;
    } else {
      foot.innerHTML = `<p role="status" data-ws-slot="status">${esc(message)}</p>${retry ? '<button type="button" class="btn small" data-scene-action="retry">Retry preview</button>' : ""}`;
      if (returnFocus) {
        const active = this.owner.root.querySelector('[data-ws-mode][aria-pressed="true"]');
        const recovery = this.owner.root.querySelector("[data-studio-recovery] button");
        (recovery || active)?.focus();
      }
    }
    if (keepReset && (reset === document.activeElement || !controls.contains(document.activeElement)))
      controls.scrollTop = controls.scrollHeight;
  }
  setMode(mode, block) {
    if (this.gesture) return;
    const leaveMarking = this.marking && mode !== "framing";
    if (leaveMarking) this.marking = false;
    // Updating the controls in place keeps the focused text selector in
    // the tab order. A new tool still needs its own controls.
    const switchBlock = mode === "text" && this.owner.mode === mode && block &&
      this.owner.root.querySelector("[data-scene-block]");
    this.owner.mode = mode;
    modal = mode === "framing" ? "frame" : mode;
    // The product visit outlives each individual format's scene.
    if (block) this.owner.textBlock = this.selected = block;
    for (const button of $$("[data-ws-mode]", this.owner.root))
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.wsMode === mode),
      );
    $('[data-ws-slot="mode-title"]', this.owner.root).textContent = {
      inspect: "Inspect",
      framing: "Framing",
      logo: "Logo",
      text: "Text",
    }[mode];
    $('[data-ws-slot="target"]', this.owner.root).textContent =
      `${LANG[lang]} · ${this.size.name}`;
    if (switchBlock) this.textControls();
    else this.controls();
    this.paintSelection();
    if (leaveMarking) this.paint();
    else this.paintSafety();
    $(".ws-scene-missing", this.output).hidden =
      mode !== "logo" || !!this.brand.logo_path || !!this.state.asset;
    this.output.dataset.mode = mode;
    if (typeof retainStudioNavigation === "function") retainStudioNavigation();
  }
  controls() {
    const root = $('[data-ws-slot="controls"]', this.owner.root),
      frame = this.state.framing;
    if (this.owner.mode === "text") {
      root.innerHTML = `<div class="mf-editor-tools"><div class="mf-blocks ws-blocks" role="group" aria-label="Text block">${[
        ["message", "Headline"],
        ["cta", "Call to action"],
      ]
        .map(
          ([id, label]) =>
            `<button type="button" data-scene-block="${id}" aria-pressed="${id === this.selected}"><strong>${label}</strong></button>`,
        )
        .join(
          "",
        )}</div><div class="mf-combined-wording">${MotifEditorControls.wordingFields({ values: this.state.values })}</div><div id="scene-text-style"></div><div class="mf-instructions"><strong>Drag to move. Resize at corners.</strong><p>Arrows move; Shift moves ten pixels.</p><p>Tab to a corner; arrows resize.</p></div><button type="button" class="btn" data-scene-action="reset-text">Reset text style and layout</button></div>`;
      this.textControls();
    } else if (this.owner.mode === "logo") {
      root.innerHTML = `<div class="mf-logo-tools"><p>${this.brand.logo_path || this.state.asset ? "Drag to move. Pull a corner to resize." : "Attach your campaign logo to place it on this image."}</p><p class="small muted">Arrows move; Shift moves ten pixels. Tab to a corner to resize.</p><button type="button" class="btn" data-scene-action="upload">${this.brand.logo_path || this.state.asset ? "Replace logo" : "Attach a logo"}</button><input type="file" data-scene-upload accept="image/png,image/jpeg" hidden><button type="button" class="btn" data-scene-action="reset-logo" ${!this.logo ? "disabled" : ""}>Reset logo placement</button></div>`;
    } else if (this.owner.mode === "framing") {
      root.innerHTML = this.prepared
        ? "<p>This prepared product uses a separate background. Photo framing is unavailable for this source.</p>"
        : `<div class="framing-tools mf-editor-tools">${framingControl("Zoom", "scene-zoom", frame.zoom * 100, 100, 200, `${Math.round(frame.zoom * 100)}%`, "100% fills this format. Zoom in to reframe.")}${framingControl("Horizontal position", "scene-focal", frame.focal_x * 100, 0, 100, framePositionLabel(frame.focal_x * 100, "horizontal"))}${framingControl("Vertical position", "scene-vertical", frame.focal_y * 100, 0, 100, framePositionLabel(frame.focal_y * 100, "vertical"))}<div class="field"><label for="scene-copy-placement">Copy placement</label><select id="scene-copy-placement"><option value="custom" disabled hidden>Positioned in Text</option><option value="top">Top left</option><option value="bottom">Bottom left</option></select></div><section class="framing-protection"><strong>Product area</strong><label><input type="checkbox" id="scene-show-safety" ${this.showSafety ? "checked" : ""}> Show safety area</label><p class="small muted">Mark the product area to protect it when cropping.</p><button type="button" class="btn small" data-scene-action="mark">${this.marking ? "Finish marking" : "Mark area"}</button><button type="button" class="btn small" data-scene-action="clear-area">Clear</button></section><button type="button" class="btn" data-scene-action="reset-frame">Reset framing</button></div>`;
    } else {
      const template = document.createElement("template");
      template.innerHTML = inspectorModal();
      root.innerHTML = template.content.querySelector(
        ".large-inspector > div:last-child",
      ).innerHTML;
      const description = $("#image-description", root);
      if (description) description.value = this.state.description;
    }
    this.paintControlsState();
    if (this.queue?.state().error)
      paintStudioSave({
        phase: this.queue.state().error.status === 409 ? "conflict" : "error",
        error: this.queue.state().error,
      });
  }
  textControls() {
    const root = $('[data-ws-slot="controls"]', this.owner.root);
    const placement = {
      color: null,
      ...this.state.framing.text_placements[this.selected],
      ...this.pendingStyles[this.selected],
    };
    const style = $("#scene-text-style", root);
    if (style) {
      // The set of controls is fixed for this palette. Preserve keyboard
      // focus through the replacement without moving the panel.
      const index = style.contains(document.activeElement)
        ? Array.from(style.querySelectorAll("select,button")).indexOf(document.activeElement) : -1;
      style.innerHTML = MotifEditorControls.textStyleControls({
        fontId: placement.font_id || "noto_sans",
        color: placement.color,
        campaignColor: this.brand.text_color,
        palette: this.brand.palette,
      });
      if (index >= 0) style.querySelectorAll("select,button")[index]?.focus({ preventScroll: true });
    }
    for (const field of $$("[data-mf-field]", root))
      field.hidden = field.dataset.mfField !== this.selected;
    for (const button of $$("[data-scene-block]", root))
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.sceneBlock === this.selected),
      );
  }
  paintControlsState() {
    if (!this.current()) return;
    const resetLogo = $('[data-scene-action="reset-logo"]', this.owner.root);
    if (resetLogo) resetLogo.disabled = !this.logo;
    const anchor = $("#scene-copy-placement", this.owner.root);
    if (anchor) {
      const custom = Object.keys(this.state.framing.text_placements).length > 0;
      anchor.value = custom ? "custom" : this.state.framing.copy_placement;
      anchor.disabled = !!this.state.pendingTextReset || custom;
    }
    const framingTools = $(".framing-tools", this.owner.root);
    if (framingTools && this.layers && !this.prepared) {
      const f = this.state.framing,
        source = this.layers.source;
      const crop = frameCrop(
        source.naturalWidth,
        source.naturalHeight,
        this.size,
        { zoom: f.zoom, focal: f.focal_x * 100, vertical: f.focal_y * 100 },
      );
      for (const [id, value, available, axis] of [
        ["scene-zoom", f.zoom * 100, true, null],
        ["scene-focal", crop.focal, crop.rangeX > 0.5, "horizontal"],
        ["scene-vertical", crop.vertical, crop.rangeY > 0.5, "vertical"],
      ]) {
        const input = $(`#${id}`, framingTools);
        input.value = value;
        input.disabled = !available;
        $(`#${id}-value`, framingTools).textContent = axis
          ? available
            ? framePositionLabel(value, axis)
            : "At fit"
          : `${Math.round(value)}%`;
      }
      const box =
        f.subject_box || (f.inherit_subject ? this.sourceSubject : null);
      const safe = frameSubjectFits(
        crop,
        box && {
          x: box.left,
          y: box.top,
          w: box.right - box.left,
          h: box.bottom - box.top,
        },
        source.naturalWidth,
        source.naturalHeight,
      );
      let warning = $("[data-scene-crop-warning]", framingTools);
      if (!warning) {
        warning = document.createElement("p");
        warning.dataset.sceneCropWarning = "";
        warning.className = "mw-field-error";
        warning.setAttribute("role", "status");
        framingTools.append(warning);
      }
      warning.hidden = safe || this.marking;
      warning.textContent = safe
        ? ""
        : "Crop cuts the marked product area. Zoom out or reposition before downloading.";
    }
    const rules = (model.output_brief || draft).markets[this.market]
      ?.phrase_rules;
    for (const field of ["message", "cta"]) {
      const input = $(`#mf-word-${field}`, this.owner.root);
      if (!input) continue;
      const terms = MotifWording.matchingTerms(this.state.values[field], rules);
      let note = $(`#scene-${field}-error`, this.owner.root);
      const message =
        MotifTextLimits.issue(`mf-word-${field}`, this.state.values[field]) ||
        (terms.length
          ? `Remove ${terms.map((t) => `“${t}”`).join(", ")} or edit the prohibited words.`
          : "");
      if (message && !note) {
        note = document.createElement("p");
        note.id = `scene-${field}-error`;
        note.className = "mw-field-error";
        input.after(note);
      }
      if (note) {
        note.textContent = message;
        note.hidden = !message;
      }
      if (message) {
        input.setAttribute("aria-invalid", "true");
        input.setAttribute("aria-describedby", note.id);
      } else {
        input.removeAttribute("aria-invalid");
        input.removeAttribute("aria-describedby");
      }
    }
  }
  paintBase(ctx) {
    const { w, h } = this.size, f = this.state.framing;
    if (this.marking) ctx.drawImage(this.layers.source, 0, 0, w, h);
    else if (this.layers.prepared)
      ctx.drawImage(this.layers.source, 0, 0, w, h);
    else {
      const crop = frameCrop(
        this.layers.source.naturalWidth,
        this.layers.source.naturalHeight,
        this.size,
        { zoom: f.zoom, focal: f.focal_x * 100, vertical: f.focal_y * 100 },
      );
      ctx.drawImage(
        this.layers.source,
        crop.sx,
        crop.sy,
        crop.sw,
        crop.sh,
        0,
        0,
        w,
        h,
      );
    }
    if (!this.marking) {
      const bounds = this.logoBounds();
      if (this.layers.logo && bounds)
        ctx.drawImage(
          this.layers.logo,
          bounds[0],
          bounds[1],
          bounds[2] - bounds[0],
          bounds[3] - bounds[1],
        );
    }
  }
  // Keep pixel reads off the live canvas and out of the drag/typing path.
  scheduleContrast() {
    clearTimeout(this.contrastTimer);
    const note = this.owner.root.querySelector?.(".ws-contrast");
    if (!note) return;
    if (this.marking || this.rasterDirty) {
      note.hidden = true;
      return;
    }
    if (this.gesture) return;
    this.contrastTimer = setTimeout(() => {
      if (!this.current() || this.gesture || this.rasterDirty || !this.layers) return;
      const { w, h } = this.size;
      const scale = Math.min(1, 720 / Math.max(w, h));
      const context = () => {
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(w * scale);
        canvas.height = Math.ceil(h * scale);
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        ctx.scale(scale, scale);
        return ctx;
      };
      const base = context(), mask = context();
      this.paintBase(base);
      const low = [];
      let headline, overlap = false;
      for (const id of ["message", "cta"]) {
        const bounds = this.textBounds(id);
        if (!bounds || !this.state.values[id]?.trim()) continue;
        const [left, top, right, bottom] = bounds.map(v => Math.round(v * scale));
        if (left >= right || top >= bottom) continue;
        const sample = ctx => ctx.getImageData(left, top, right - left, bottom - top).data;
        // The previous mask still holds only headline ink. Read it only
        // when the two measured rectangles could share painted pixels.
        const under = headline && left < headline.right && right > headline.left &&
          top < headline.bottom && bottom > headline.top ? sample(mask) : null;
        mask.clearRect(0, 0, w, h);
        this.paintText(mask, id);
        const ink = sample(mask);
        if (id === "message") headline = { left, top, right, bottom };
        if (under) overlap = MotifSceneGeometry.inkOverlaps(under, ink);
        if (MotifSceneGeometry.lowContrast(sample(base), ink)) low.push(id);
        base.drawImage(mask.canvas, 0, 0, w, h);
      }
      const subject = low.length > 1 ? "Headline and call to action blend"
        : low[0] === "cta" ? "Call to action blends" : "Headline blends";
      const message = overlap ? "Headline and call to action overlap. Move or resize either one."
        : low.length ? subject + " into the photo. Move the text or choose another color." : "";
      if (note.textContent !== message) note.textContent = message;
      note.hidden = !message;
    }, 220);
  }
  paintText(ctx, id) {
    const { w, h } = this.size;
    const layer = this.layers.blocks[id],
      block = this.blocks[id];
    if (!layer || !block) return;
    const p = this.state.framing.text_placements[id] || block.placement;
    const scale = p.font_size / layer.placement.font_size;
    const color = p.color || this.brand.text_color;
    let image = layer.image;
    if (color !== layer.color) {
      if (layer.tintColor !== color) {
        const tint = document.createElement("canvas");
        tint.width = w;
        tint.height = h;
        const mask = tint.getContext("2d");
        mask.drawImage(image, 0, 0);
        mask.globalCompositeOperation = "source-in";
        mask.fillStyle = color;
        mask.fillRect(0, 0, w, h);
        layer.tint = tint;
        layer.tintColor = color;
      }
      image = layer.tint;
    }
    const x = p.left * w - layer.placement.left * w * scale,
      y = p.top * h - layer.placement.top * h * scale;
    ctx.drawImage(image, x, y, w * scale, h * scale);
  }
  paint() {
    if (!this.layers) return;
    const ctx = this.canvas.getContext("2d"),
      { w, h } = this.size;
    ctx.clearRect(0, 0, w, h);
    this.paintBase(ctx);
    if (!this.marking) {
      this.paintText(ctx, "message");
      this.paintText(ctx, "cta");
    }
    this.scheduleContrast();
    this.paintSelection();
    this.paintSafety();
    if (this.owner.mode === "framing") this.paintControlsState();
  }
  logoBounds() {
    if (!this.logo) return null;
    const p = this.state.framing.logo_placement;
    if (!p) return this.logo.default_bounds;
    const width = p.width * this.size.w,
      height = (width * this.logo.size[1]) / this.logo.size[0];
    return [
      p.left * this.size.w,
      p.top * this.size.h,
      p.left * this.size.w + width,
      p.top * this.size.h + height,
    ];
  }
  textBounds(id) {
    if (this.state.pendingTextReset) return null;
    const layer = this.layers?.blocks[id],
      block = this.blocks[id];
    if (!layer || !block) return null;
    const p = this.state.framing.text_placements[id] || block.placement,
      scale = p.font_size / layer.placement.font_size;
    const x = p.left * this.size.w - layer.placement.left * this.size.w * scale,
      y = p.top * this.size.h - layer.placement.top * this.size.h * scale;
    return layer.bounds.map(
      (value, index) => value * scale + (index % 2 ? y : x),
    );
  }
  // The painted layers' bounds take precedence over extra grab space. Keep
  // their paint order for real overlaps, including transparent logo pixels.
  layerHit(point) {
    return MotifSceneGeometry.hitTest(
      point,
      {
        message: { bounds: this.textBounds("message") },
        cta: { bounds: this.textBounds("cta") },
      },
      this.logoBounds(),
    );
  }
  hit(point) {
    const layer = this.layerHit(point);
    if (layer !== "framing") return layer;
    const rect = this.output.getBoundingClientRect();
    const bounds = (id) => {
      const frame = this.selectionFrame(id, false);
      return (
        frame && [
          frame.left,
          frame.top,
          frame.left + frame.width,
          frame.top + frame.height,
        ]
      );
    };
    return MotifSceneGeometry.hitTest(
      {
        x: (point.x * rect.width) / this.size.w,
        y: (point.y * rect.height) / this.size.h,
      },
      Object.fromEntries(
        ["message", "cta"].map((id) => [id, { bounds: bounds(id) }]),
      ),
      bounds("logo"),
    );
  }
  selectionFrame(id, visual = true) {
    const bounds = id === "logo" ? this.logoBounds() : this.textBounds(id);
    if (!bounds) return null;
    const rect = this.output.getBoundingClientRect();
    const sx = rect.width / this.size.w, sy = rect.height / this.size.h;
    // Keep the painted corner clear of the selected glyphs, even when the
    // frame shifts toward its text to make room for a neighboring line.
    const inset = id === "logo" ? 0 : 8;
    const frame = MotifManipulation.selectionFrame(
      {
        left: bounds[0] * sx - inset,
        top: bounds[1] * sy - inset,
        width: (bounds[2] - bounds[0]) * sx + 2 * inset,
        height: (bounds[3] - bounds[1]) * sy + 2 * inset,
      },
      rect,
    );
    if (!frame.expanded) return frame;
    // Keep the usual 64px grab space where it fits. Between close layers,
    // trim spare padding before a painted corner can cover either neighbor.
    // The invisible part of a 26px handle yields to the actual artwork.
    let top = 0, bottom = rect.height;
    for (const other of ["logo", "message", "cta"]) {
      if (other === id) continue;
      const box = other === "logo" ? this.logoBounds() : this.textBounds(other);
      if (!box || box[2] * sx < frame.left - 6 ||
          box[0] * sx > frame.left + frame.width + 6) continue;
      // A visible handle occupies 6px. The larger pointer target already
      // yields to real ink in the neighboring block.
      const cornerOverInk = [frame.left, frame.left + frame.width].some(
        x => x + 6 > box[0] * sx && x - 6 < box[2] * sx,
      );
      const halfHeight = (box[3] - box[1]) * sy / 2;
      const clearance = !visual ? 13 :
        Math.max(cornerOverInk || id === "logo" ? 7 : 4, 13.5 - halfHeight);
      if (box[3] <= bounds[1]) top = Math.max(top, box[3] * sy + clearance);
      if (box[1] >= bounds[3]) bottom = Math.min(bottom, box[1] * sy - clearance);
    }
    // Keep handles separate and the selected bounds inside the outline.
    // Very tight manual arrangements may leave no clear gap on one side.
    const y = bounds[1] * sy, end = bounds[3] * sy;
    const pad = id === "logo" ? 0 : 2;
    top = Math.max(0, Math.min(top, y - pad));
    bottom = Math.min(rect.height, Math.max(bottom, end + pad));
    // Center the visual frame where a taller target would push the text
    // against one edge. Preserve the full hit area separately below.
    const room = Math.min(y - top, bottom - end);
    // On short lines, keep the painted handles on the visual corners.
    // The invisible targets extend away from each other in a compact frame.
    const centered = Math.max(18, end - y + 2 * Math.max(pad, room));
    frame.height = Math.min(frame.height, Math.max(27, bottom - top),
      id === "logo" || !visual ? Infinity : centered);
    const low = Math.max(0, end + pad - frame.height);
    const high = Math.min(y - pad, rect.height - frame.height);
    const middle = (y + end - frame.height) / 2;
    const ideal = visual && id !== "logo" ? middle : frame.top;
    const desired = bottom - top < frame.height
      ? middle : Math.max(top, Math.min(bottom - frame.height, ideal));
    frame.top = Math.max(0, Math.min(rect.height - frame.height,
      Math.max(low, Math.min(high, desired))));
    return frame;
  }
  paintSelection() {
    if (!this.selection) return;
    const id =
      this.owner.mode === "logo"
        ? "logo"
        : this.owner.mode === "text"
          ? this.selected
          : null;
    const frame = id ? this.selectionFrame(id) : null;
    this.selection.hidden = !this.ready || !frame || this.marking;
    if (this.selection.hidden) return;
    for (const key of ["left", "top", "width", "height"])
      this.selection.style[key] = `${frame[key]}px`;
    this.selection.classList.toggle("is-top-edge", frame.top < 24);
    this.selection.style.setProperty("--handle-outset", Math.max(0, (27 - frame.height) / 2) + "px");
    const label =
      id === "logo" ? "Logo" : id === "message" ? "Headline" : "Call to action";
    const badge = $(".mf-direct-label", this.selection);
    if (badge.textContent !== label) badge.textContent = label;
    const position = MotifSceneGeometry.labelPosition(
      frame, badge.getBoundingClientRect(), this.output.getBoundingClientRect(),
      ["message", "cta", "logo"].filter(other => other !== id).map(other => this.selectionFrame(other)),
    );
    badge.style.visibility = position ? "" : "hidden";
    if (position) {
      badge.style.bottom = "auto";
      badge.style.left = `${position.left}px`;
      badge.style.top = `${position.top}px`;
    }
    this.selection.setAttribute(
      "aria-label",
      `${label}. Arrow keys move; Shift moves ten pixels.`,
    );
    const corners = {
      nw: "top left",
      ne: "top right",
      sw: "bottom left",
      se: "bottom right",
    };
    for (const button of $$("[data-mf-corner]", this.selection))
      button.setAttribute(
        "aria-label",
        `Resize ${label} from ${corners[button.dataset.mfCorner]}. Arrow keys resize. Shift uses ten pixels.`,
      );
  }
  point(event) {
    const r = this.output.getBoundingClientRect();
    return {
      x: ((event.clientX - r.left) * this.size.w) / r.width,
      y: ((event.clientY - r.top) * this.size.h) / r.height,
    };
  }
  readGesture(id) {
    const bounds = id === "logo" ? this.logoBounds() : this.textBounds(id);
    const placement =
      id === "logo"
        ? this.state.framing.logo_placement || {
            left: bounds[0] / this.size.w,
            top: bounds[1] / this.size.h,
            width: (bounds[2] - bounds[0]) / this.size.w,
          }
        : this.state.framing.text_placements[id] || this.blocks[id]?.placement;
    return {
      id,
      bounds: bounds && [...bounds],
      placement: copy(placement),
      framing: copy(this.state.framing),
    };
  }
  pointerDown(event) {
    if (
      event.button !== 0 ||
      event.isPrimary === false ||
      event.target.closest("button:not([data-mf-corner])") ||
      !this.ready ||
      // Until the reset preview arrives, the visible lettering has no reliable
      // hit bounds. A drag must never fall through to the photograph.
      this.state.pendingTextReset ||
      this.uploading
    )
      return;
    const point = this.point(event);
    const handle = event.target.closest("[data-mf-corner]");
    let corner = handle?.dataset.mfCorner;
    const active = this.owner.mode === "logo" ? "logo" : this.selected;
    let id = this.marking ? "area" : corner ? active : this.hit(point);
    if (corner && !this.marking) {
      // The handle has a 10px square inside a 26px target. Its transparent
      // padding must not resize this layer when the user grabs another layer.
      const r = handle.getBoundingClientRect();
      const outset = parseFloat(this.selection.style?.getPropertyValue("--handle-outset")) || 0;
      const center = r.top + r.height / 2 + (corner.startsWith("n") ? outset : -outset);
      const onSquare = Math.abs(event.clientX - r.left - r.width / 2) <= 5 &&
        Math.abs(event.clientY - center) <= 5;
      if (!onSquare) {
        const layer = this.layerHit(point);
        if (layer !== "framing" && layer !== active) {
          id = layer;
          corner = null;
        }
      }
    }
    if (id !== "area")
      this.setMode(
        id === "logo" ? "logo" : id === "framing" ? "framing" : "text",
        ["message", "cta"].includes(id) ? id : null,
      );
    if (id === "framing" && this.prepared) return;
    event.preventDefault();
    event.stopPropagation();
    this.output.setPointerCapture(event.pointerId);
    (corner
      ? event.target
      : this.selection.hidden
        ? this.output
        : this.selection
    ).focus({ preventScroll: true });
    this.gesture = {
      id,
      pointer: event.pointerId,
      point,
      corner,
      start: ["framing", "area"].includes(id)
        ? { framing: copy(this.state.framing) }
        : this.readGesture(id),
    };
  }
  pointerMove(event) {
    const g = this.gesture;
    if (!g || g.pointer !== event.pointerId) return;
    // A mouse release outside the window can arrive as a move without
    // buttons and with unrelated coordinates. Keep the last held position.
    if (event.pointerType === "mouse" && event.buttons === 0) {
      this.pointerEnd(event);
      return;
    }
    const point = this.point(event),
      dx = point.x - g.point.x,
      dy = point.y - g.point.y;
    if (g.id === "area") {
      const clamp = (v) => Math.max(0, Math.min(1, v));
      this.state.framing.subject_box = {
        left: clamp(Math.min(point.x, g.point.x) / this.size.w),
        top: clamp(Math.min(point.y, g.point.y) / this.size.h),
        right: clamp(Math.max(point.x, g.point.x) / this.size.w),
        bottom: clamp(Math.max(point.y, g.point.y) / this.size.h),
      };
      this.state.framing.inherit_subject = false;
    } else if (g.id === "framing") {
      const f = g.start.framing,
        source = this.layers.source,
        crop = frameCrop(source.naturalWidth, source.naturalHeight, this.size, {
          zoom: f.zoom,
          focal: f.focal_x * 100,
          vertical: f.focal_y * 100,
        });
      this.state.framing.focal_x = crop.rangeX
        ? Math.max(
            0,
            Math.min(1, f.focal_x - (dx * crop.sw) / this.size.w / crop.rangeX),
          )
        : 0.5;
      this.state.framing.focal_y = crop.rangeY
        ? Math.max(
            0,
            Math.min(1, f.focal_y - (dy * crop.sh) / this.size.h / crop.rangeY),
          )
        : 0.5;
    } else
      this.writeGesture(
        g.corner
          ? MotifSceneGeometry.resize(g.start, g.corner, dx, dy, {
              width: this.size.w,
              height: this.size.h,
            })
          : MotifSceneGeometry.move(g.start, dx, dy, {
              width: this.size.w,
              height: this.size.h,
            }),
      );
    this.sequence++;
    this.paint();
  }
  writeGesture(value) {
    const note = this.owner.root.querySelector?.("[data-edge-hint]");
    if (note) {
      clearTimeout(this.edgeTimer);
      const message = value.limited ? "Reached the image edge." : "";
      if (note.textContent !== message) note.textContent = message;
      if (message) this.edgeTimer = setTimeout(() => { note.textContent = ""; }, 1250);
    }
    if (value.id === "logo")
      this.state.framing.logo_placement = copy(value.placement);
    else this.state.framing.text_placements[value.id] = copy(value.placement);
  }
  pointerEnd(event, cancel = false) {
    const g = this.gesture;
    if (!g || g.pointer !== event.pointerId) return;
    this.gesture = null;
    if (this.output.hasPointerCapture(event.pointerId))
      this.output.releasePointerCapture(event.pointerId);
    const area = this.state.framing.subject_box;
    if (
      cancel ||
      (g.id === "area" &&
        (!area || area.right <= area.left || area.bottom <= area.top))
    )
      this.state.framing = copy(g.start.framing);
    this.changed({
      raster: !!g.corner && g.id !== "logo",
      provisional: !!g.corner,
      immediate: true,
    });
    if (this.owner.mode === "framing") this.controls();
  }
  keyDown(event) {
    if (event.key === "Escape" && this.gesture) {
      // Consume the drag cancellation before Escape can also exit the tool.
      event.preventDefault();
      event.stopPropagation();
      this.pointerEnd({ pointerId: this.gesture.pointer }, true);
      return;
    }
    if (
      !this.ready ||
      this.state.pendingTextReset ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)
    )
      return;
    if (this.owner.mode === "framing" && !this.prepared) {
      event.preventDefault();
      event.stopPropagation();
      const f = this.state.framing,
        horizontal = ["ArrowLeft", "ArrowRight"].includes(event.key),
        direction = ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 1;
      if (event.target.closest(".ws-scene-safety")) {
        const source =
          f.subject_box || (f.inherit_subject ? this.sourceSubject : null);
        if (!source) return;
        const box = copy(source),
          start = horizontal ? "left" : "top",
          end = horizontal ? "right" : "bottom",
          delta = direction * 0.01;
        if (event.shiftKey)
          box[end] = Math.max(box[start] + 0.01, Math.min(1, box[end] + delta));
        else {
          const shift = Math.max(-box[start], Math.min(1 - box[end], delta));
          box[start] += shift;
          box[end] += shift;
        }
        f.subject_box = box;
        f.inherit_subject = false;
      } else {
        const source = this.layers.source,
          crop = frameCrop(
            source.naturalWidth,
            source.naturalHeight,
            this.size,
            { zoom: f.zoom, focal: f.focal_x * 100, vertical: f.focal_y * 100 },
          );
        const range = horizontal ? crop.rangeX : crop.rangeY,
          span = horizontal ? crop.sw : crop.sh,
          dimension = horizontal ? this.size.w : this.size.h,
          key = horizontal ? "focal_x" : "focal_y";
        f[key] = range
          ? Math.max(
              0,
              Math.min(
                1,
                f[key] -
                  (direction * (event.shiftKey ? 10 : 1) * span) /
                    dimension /
                    range,
              ),
            )
          : 0.5;
      }
      this.changed({ immediate: true });
      return;
    }
    const id =
      this.owner.mode === "logo"
        ? "logo"
        : this.owner.mode === "text"
          ? this.selected
          : null;
    if (!id) return;
    const start = this.readGesture(id);
    if (!start.bounds) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? 10 : 1,
      dx =
        event.key === "ArrowLeft"
          ? -step
          : event.key === "ArrowRight"
            ? step
            : 0,
      dy =
        event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
    const corner = event.target.closest("[data-mf-corner]")?.dataset.mfCorner;
    this.writeGesture(
      corner
        ? MotifSceneGeometry.resize(
            start,
            corner,
            dx,
            dy,
            { width: this.size.w, height: this.size.h },
            true,
          )
        : MotifSceneGeometry.move(start, dx, dy, {
            width: this.size.w,
            height: this.size.h,
          }),
    );
    this.changed({
      raster: !!corner && id !== "logo",
      provisional: !!corner,
      immediate: true,
    });
  }
  paintSafety() {
    const node = $(".ws-scene-safety", this.output),
      box =
        this.state.framing.subject_box ||
        (this.state.framing.inherit_subject ? this.sourceSubject : null);
    node.hidden =
      !box ||
      (!this.showSafety && !this.marking) ||
      this.owner.mode !== "framing";
    if (node.hidden) return;
    let bounds = [box.left, box.top, box.right, box.bottom];
    if (!this.marking && this.layers) {
      const source = this.layers.source,
        f = this.state.framing,
        crop = frameCrop(source.naturalWidth, source.naturalHeight, this.size, {
          zoom: f.zoom,
          focal: f.focal_x * 100,
          vertical: f.focal_y * 100,
        });
      bounds = [
        (box.left * source.naturalWidth - crop.sx) / crop.sw,
        (box.top * source.naturalHeight - crop.sy) / crop.sh,
        (box.right * source.naturalWidth - crop.sx) / crop.sw,
        (box.bottom * source.naturalHeight - crop.sy) / crop.sh,
      ];
    }
    Object.assign(node.style, {
      left: `${bounds[0] * 100}%`,
      top: `${bounds[1] * 100}%`,
      width: `${(bounds[2] - bounds[0]) * 100}%`,
      height: `${(bounds[3] - bounds[1]) * 100}%`,
    });
  }
  async click(event) {
    // WebKit leaves focus on the main area after a pointer click. Focus the
    // action before it disappears so the selected tool receives focus too.
    const resume = event.target.closest("[data-resume-preview]");
    if (resume) {
      resume.focus({ preventScroll: true });
      return;
    }
    // After scrolling to Reset on a short screen, show the warning with
    // the text field again. Wait for click so the caret has already landed.
    if (["mf-word-message", "mf-word-cta"].includes(event.target.id)) {
      const controls = event.target.closest(".ws-control-body");
      if (controls?.scrollTop && controls.querySelector("[data-studio-recovery]")) {
        const bottom = event.target.getBoundingClientRect().bottom - controls.getBoundingClientRect().top;
        if (bottom + controls.scrollTop + 6 <= controls.clientHeight) controls.scrollTop = 0;
      }
    }
    const block = event.target.closest("[data-scene-block]"),
      all = event.target.closest("[data-mf-apply-all]"),
      action = event.target.closest("[data-scene-action]"),
      color = event.target.closest("[data-mf-color],[data-mf-color-default]");
    if (!block && !all && !action && !color) return;
    event.preventDefault();
    event.stopPropagation();
    if (block) {
      this.setMode("text", block.dataset.sceneBlock);
      return;
    }
    if (all) {
      const field = all.dataset.mfApplyAll;
      this.state.scopes[field] = {
        kind: "all_products",
        sequence: ++this.scopeSequence,
      };
      this.changed();
      await flushStudioSave();
      return;
    }
    if (color) {
      this.style({
        color: color.hasAttribute("data-mf-color-default")
          ? null
          : color.dataset.mfColor,
      });
      return;
    }
    switch (action.dataset.sceneAction) {
      case "confirm-description":
        this.state.confirmDescription = true;
        if (await flushStudioSave() && this.current()) {
          $("#image-description", this.owner.root)?.focus();
          toast("Description confirmed.");
        }
        break;
      case "retry":
        // WebKit can drop keyboard focus on a pointer click, even mid-retry.
        action.focus({ preventScroll: true });
        if (!this.pending) this.refresh();
        break;
      case "upload":
        if (this.owner.mode !== "logo") this.setMode("logo");
        $("[data-scene-upload]", this.owner.root)?.click();
        break;
      case "reset-text":
        this.state.framing.text_placements = {};
        this.state.pendingStyles = {};
        this.state.pendingTextReset = true;
        this.textControls();
        this.changed({ raster: true });
        break;
      case "reset-logo":
        this.state.framing.logo_placement = null;
        this.changed();
        break;
      case "reset-frame":
        Object.assign(this.state.framing, {
          zoom: 1,
          focal_x: 0.5,
          focal_y: 0.5,
        });
        this.changed();
        this.controls();
        break;
      case "mark":
        this.marking = !this.marking;
        this.showSafety = true;
        this.paint();
        this.controls();
        break;
      case "clear-area":
        this.state.framing.subject_box = null;
        this.state.framing.inherit_subject = false;
        this.changed();
        break;
    }
  }
  input(event) {
    const el = event.target;
    if (el.matches("[data-scene-upload]")) {
      if (event.type === "change" && el.files[0]) this.upload(el.files[0]);
      return;
    }
    const field = el.dataset.mfValue;
    if (field) {
      event.stopPropagation();
      if (this.state.values[field] === el.value) return;
      this.state.values[field] = el.value;
      this.state.scopes[field] = {
        kind: "product",
        sequence: ++this.scopeSequence,
      };
      this.changed({ raster: true });
      return;
    }
    if (el.matches("[data-mf-font]")) {
      event.stopPropagation();
      this.style({ font_id: el.value });
      return;
    }
    if (el.id === "image-description") {
      event.stopPropagation();
      if (this.state.description === el.value) return;
      this.state.description = el.value;
      this.changed();
      return;
    }
    const key = {
      "scene-zoom": "zoom",
      "scene-focal": "focal_x",
      "scene-vertical": "focal_y",
    }[el.id];
    if (key) {
      event.stopPropagation();
      if (this.state.framing[key] === Number(el.value) / 100) return;
      this.state.framing[key] = Number(el.value) / 100;
      this.changed();
      const output = $(`#${el.id}-value`, this.owner.root);
      if (output)
        output.textContent =
          key === "zoom"
            ? `${Math.round(Number(el.value))}%`
            : framePositionLabel(
                Number(el.value),
                key === "focal_x" ? "horizontal" : "vertical",
              );
      return;
    }
    if (el.id === "scene-copy-placement") {
      this.state.framing.copy_placement = el.value;
      this.changed({ raster: true });
    }
    if (el.id === "scene-show-safety") {
      this.showSafety = el.checked;
      this.paintSafety();
    }
  }
  style(patch) {
    const p =
      this.state.framing.text_placements[this.selected] ||
      (this.state.pendingTextReset ? null : this.blocks[this.selected]?.placement);
    const current = { ...p, ...this.pendingStyles[this.selected] };
    if (Object.entries(patch).every(([key, value]) => current[key] === value))
      return;
    if (!p) {
      this.pendingStyles[this.selected] = {
        ...this.pendingStyles[this.selected],
        ...patch,
      };
      this.changed({ raster: true });
      this.textControls();
      return;
    }
    this.state.framing.text_placements[this.selected] = { ...p, ...patch };
    this.changed({ raster: "font_id" in patch });
    this.textControls();
  }
  async upload(file) {
    if (this.uploading) return;
    this.uploading = true;
    this.status("Attaching logo…");
    try {
      const response = await fetch("/api/uploads", {
        method: "POST",
        headers: {
          "Content-Type": file.type || "application/octet-stream",
          "X-Campaign-Token": $('meta[name="campaign-token"]').content,
          "X-Campaign-ID": this.owner.campaign,
          "X-Image-Role": "logo",
          "X-Original-Filename": encodeURIComponent(file.name),
          "X-Asset-Name": encodeURIComponent(
            (draft.brand?.name || "Brand") + " logo",
          ),
        },
        body: file,
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.message || "The logo could not be uploaded.");
      if (!this.current()) return;
      this.state.asset = {
        reference: result.reference,
        provenance: result.provenance,
      };
      // The server fits all saved format placements to the replacement dimensions.
      this.state.framing.logo_placement = null;
      this.uploading = false;
      this.changed({ raster: true });
      await this.refresh();
      if (this.current()) {
        this.setMode(this.owner.mode);
        await this.queue.flush();
      }
    } catch (error) {
      if (this.current()) this.status(error.message, true);
    } finally {
      this.uploading = false;
    }
  }
  publishThumbnail({ provisional = false } = {}) {
    if (
      !this.ready ||
      (this.rasterDirty && !provisional) ||
      this.marking ||
      !this.current()
    )
      return;
    const button = $(`[data-ws-format="${this.size.ratio}"]`, this.owner.root),
      slot = $(".ws-thumb", button);
    if (!slot) return;
    button.removeAttribute("title");
    button.removeAttribute("aria-description");
    let canvas = slot.querySelector("canvas");
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.setAttribute("aria-hidden", "true");
      slot.replaceChildren(canvas);
    }
    canvas.width = 96;
    canvas.height = Math.round((96 * this.size.h) / this.size.w);
    canvas
      .getContext("2d")
      .drawImage(this.canvas, 0, 0, canvas.width, canvas.height);
    this.owner.localThumbnail = {
      format: this.format,
      signature: this.rasterDirty
        ? null
        : studioThumbnailSignature(
            outputFor(currentProduct, lang, this.format),
            this.format,
          ),
      target: studioVisualTarget(),
      canvas,
    };
    const state = this.owner.thumbnails?.get(button);
    if (state) {
      state.sequence++;
      state.pending = null;
      state.signature = this.owner.localThumbnail.signature;
    }
  }
  dispose() {
    if (this.layers && !this.rasterDirty && !this.queue.dirty()) {
      this.owner.scenes ||= new Map();
      this.owner.scenes.set(this.sceneKey(), {
        layers: this.layers,
        blocks: copy(this.blocks),
        logo: copy(this.logo),
      });
      while (this.owner.scenes.size > 6)
        this.owner.scenes.delete(this.owner.scenes.keys().next().value);
    }
    clearTimeout(this.resumeTimer);
    clearTimeout(this.owner.savedTimer);
    const resume = this.owner.root.querySelector?.("[data-resume-preview]");
    if (resume) resume.hidden = true;
    clearTimeout(this.contrastTimer);
    clearTimeout(this.edgeTimer);
    this.readController?.abort();
    for (const selector of ["[data-save-wait]", "[data-preview-wait]", "[data-edge-hint]", ".ws-contrast"]) {
      const note = this.owner.root.querySelector?.(selector);
      if (note) {
        note.textContent = "";
        if (selector === ".ws-contrast") note.hidden = true;
      }
    }
    this.closed = true;
    this.sequence++;
    clearTimeout(this.previewTimer);
    this.events.abort();
    this.resizeObserver.disconnect();
    if (this.resizeFrame != null) cancelAnimationFrame(this.resizeFrame);
    this.queue.stop();
    this.layers = null;
  }
}
