"use strict";

// History stores navigation context only. All edits still pass the existing save guards.
let navigationIndex = Number.isInteger(history.state?.motifIndex) ? history.state.motifIndex : 0;
let navigationBusy = false, navigationWaiter = null;
function navigationPath() {
  return page === "library" ? "/" : `/campaigns/${draft.campaign_id}/${page === "review" ? "studio" : page}`;
}
function navigationView() {
  return { page, campaign: draft?.campaign_id, tab, lang, reviewTab: reviewTab === "product" ? "products" : reviewTab,
    selected: [...selected], formats: [...formats], imageMarket, pageNum, filter,
    gallery: page === "review" && typeof currentStudioGallery === "function" ? currentStudioGallery() : null };
}
function retainHandoffView() {
  if (navigationBusy || history.state?.motifIndex !== navigationIndex || exportSelectionFrozen) return;
  const handoff = automaticSelection ? null : {
    campaign: draft.campaign_id, ids: [...handoffSelection],
    workspace: $('meta[name="campaign-workspace"]')?.content,
  };
  history.replaceState({ ...history.state, handoff }, "", location.href);
}
function restoreHandoffView(id, saved = history.state?.handoff) {
  if (saved?.campaign === id && saved.workspace === $('meta[name="campaign-workspace"]')?.content &&
      Array.isArray(saved.ids) && saved.ids.every(value => typeof value === "string"))
    setCustomSelection(saved.ids);
}
function enterStudioEditor() {
  if (navigationBusy || history.state?.studio || history.state?.view?.page !== "review") return;
  const view = history.state.view;
  if (view.campaign !== draft.campaign_id || !view.gallery) return;
  history.pushState({ motifIndex: ++navigationIndex, view, fromGallery: true }, "", location.href);
}
function retainNavigationView() {
  if (!navigationBusy && history.state?.motifIndex === navigationIndex)
    history.replaceState({ ...history.state, view: navigationView() }, "", location.href);
}
function recordNavigation() {
  if (navigationBusy) return;
  const path = navigationPath(), state = { motifIndex: navigationIndex, view: navigationView() };
  if (location.pathname === path) history.replaceState(state, "", path);
  else history.pushState({ ...state, motifIndex: ++navigationIndex }, "", path);
}
function traverseNavigation(index) {
  return new Promise(resolve => {
    navigationWaiter = { index, resolve };
    history.go(index - history.state.motifIndex);
  });
}
async function restoreNavigation(view, handoff) {
  if (!view || !["library", "campaign", "production", "review", "handoff"].includes(view.page)) return false;
  if (draft?.campaign_id !== view.campaign && view.page !== "library") {
    if (studioWorkspace && !await resolveStudioChanges()) return false;
    if (draft && !await flushCurrentWork()) return false;
    if (typeof guardBrandNavigation === "function" && guardBrandNavigation({ kind: "history" })) return false;
    // During save checks history.state is still the departing entry.
    // Supply the destination explicitly before the new campaign renders.
    await openCampaign(view.campaign, view.page, null, handoff);
  } else if (!await navigate(view.page, handoff)) {
    // Editor and gallery share a route. A failed save must keep the editor
    // history entry even though its page and campaign match the destination.
    return false;
  }
  if (page !== view.page || (page !== "library" && draft?.campaign_id !== view.campaign)) return false;
  tab = view.tab; lang = view.lang;
  reviewTab = view.reviewTab; selected = [...view.selected]; formats = [...view.formats];
  imageMarket = view.imageMarket; pageNum = view.pageNum; filter = view.filter;
  if (page === "review" && view.gallery) restoreStudioGallery(validatedStudioGallery(view.gallery));
  render();
  return true;
}
async function browserNavigation(event) {
  const index = event.state?.motifIndex;
  if (!Number.isInteger(index)) return;
  if (navigationWaiter) {
    if (index !== navigationWaiter.index) { history.go(navigationWaiter.index - index); return; }
    const done = navigationWaiter.resolve; navigationWaiter = null; done(); return;
  }
  if (index === navigationIndex) return;
  const target = event.state;
  // Restore the old URL before awaiting a save or confirmation. A refusal leaves
  // the producer on the original entry with its controls and pending work intact.
  if (navigationBusy) { history.go(navigationIndex - index); return; }
  navigationBusy = true;
  try {
    await traverseNavigation(navigationIndex);
    history.replaceState({ ...history.state, view: navigationView() }, "", location.href);
    if (await restoreNavigation(target.view, target.handoff)) {
      const restored = target.studio && await restoreStudioNavigation(target.studio);
      await traverseNavigation(target.motifIndex);
      navigationIndex = target.motifIndex;
      if (target.studio && !restored) {
        const { studio, fromGallery, ...state } = target;
        history.replaceState(state, "", location.href);
      }
      if (page === "handoff") {
        navigationBusy = false;
        retainHandoffView();
      }
    }
  } catch (error) { toast(error.message, error.campaignOpen); }
  finally { navigationBusy = false; }
}
window.addEventListener("popstate", browserNavigation);
