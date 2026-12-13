# Motif v0.4.2 – Studio and campaign refinements

- Studio fits the artwork to the window as you resize it. At 800 × 620, the Reset button in Text and Logo and all three formats fit without scrolling. Pressing Escape during a drag restores the previous position and size while keeping the tool open. A second Escape returns to Inspect. In the fallback editor, Firefox can now finish opening Logo and start autosave when a loaded preview reports an interrupted first display. If a campaign takes a moment to open, Studio shows its name. A failed switch leaves the current canvas usable and keeps the error clear of the format buttons. Retrying clears the error immediately. Switching formats keeps Headline or Call to action selected.
- If Production updates an estimate while you reopen a campaign, Motif checks the campaign and its status again. If a reload requests the same estimate twice, both requests can use the same result. A later edit still requires a fresh estimate. If a direct link still fails, focus moves to **Reload**. You can also open the Workbench.
- Opening a product and closing it without edits preserves its description and separate image instructions in Campaign and Production. Editing the credit keeps both intact.
- When you open the product editor with the mouse and switch to the keyboard, you can see which button has focus. Switching image sources keeps focus on the selected option. When you close the editor, focus returns to the product button you used to open it and stays there if a replacement photo loads.
- Studio keeps Reset and its focus outline visible during a long save warning. On shorter screens, returning to the text or tabbing back to **Try again** brings the warning into view when it fits. When a retry confirms a save, Studio shows progress right away if it still needs a new preview.
- If another tab has changed the campaign and Studio cannot load the image, **Refresh** opens the latest version. If you open a missing attachment in its own tab, Motif links you back to Brand for a logo or the affected product in Production for a photo. The keyboard focus stays in view, and the product buttons in Campaign and Production identify the product for screen readers.
- While Studio waits for confirmation of a save, it flags an outdated preview. A disabled thumbnail no longer suggests clicking it to retry.
- When Production finishes, Studio checks for changes from other tabs before updating the canvas. A delayed save reply can no longer pair an older edit with a newer version. Studio marks a thumbnail with an exclamation point if it cannot update the image. After **Retry preview** succeeds, pressing Enter again leaves the text layout intact.
- When you reload just after saving, Studio stops the old page from starting a queued preview. If you cancel a reload during a save, keep editing or choose **Resume preview** to see any pending change. Refresh Studio to return to the same gallery page, filters, and comparison. All Products and All Images share previews across all three formats. Visible previews load in reading order.
- Selection labels move clear of adjacent text and logos when space allows. Editing handles remain available even when a label cannot fit. In the fallback Text tool, labels use the margin outside the artwork. If the photo is still loading, Studio keeps the loading message until it can display a matching thumbnail or the full image. After a resize, reloading returns to the same text and saved placement.
- **Reset text style and layout** updates the font and color controls immediately. When the text would cover the logo, Motif tries the other left corner. It can also place the text just below the logo for better contrast without changing your brand color. A drag while the layout is resetting can no longer move the photo by mistake. On short screens, the retry message leaves the Reset button in view.
- In a small Story preview, you can grab either line next to a resize handle without resizing the other line. You can also drag a nearby logo without moving the headline. The handles sit farther from the lettering.
- In Studio, you can click a thumbnail while it loads. The editor opens even if the image appears just as you release the mouse. Gallery cards and controls wrap to fit narrower windows. When thumbnails fail to load, Motif tells you how to retry. If another tab changed the campaign, Studio asks you to reload, even on gallery pages where all the previews came from memory. If Studio can’t check for changes, it keeps the previews in place and tells you how to check again.
- When you reopen a product while a new estimate is loading, **Edit product** stays highlighted until Motif opens the editor with your saved changes. Switching between a photo and generation reuses verified image files and replaces the unused estimate.
- A slow rename shows **Saving campaign name…**. If another tab saves a different change first, use **Refresh** to load it. The button responds on the first click even when you leave a color field.
- Campaign names show a 25-character limit as you type past it. Reloading during a rename can recover the proposed name in the same tab. Closing keeps the proposal, canceling discards it, and confirming updates the name in the Brief too.
- New campaign warns about a matching name. Import explains malformed JSON, and you can start editing while the Workbench list refreshes.
- On narrow screens, Campaign keeps the Market selector and format buttons inside Product Preview. Switching formats keeps the preview steady in both Brand and Copy & Rules, with a full keyboard outline on the selected control. Save warnings stay in view while you edit. Connection failures give recovery steps. After a successful retry, focus returns to the selected color when available. The warning clears even if you moved to another control during the save. A new default color outside the palette offers **Add to palette** beside the field. If you try to remove the default color, Motif brings the explanation into view and keeps it visible as you move between swatches. A click outside the palette clears it. Leaving a color unfinished no longer hides the campaign logo or supplied photos.
- A blank palette swatch shows a diagonal line until you choose a color. You can then make it the default. Handoff focuses the unfinished color in Brand. An overlong brand name shows the limit beside the field and in Product Preview. If you cancel a reload, previews resume when the save finishes, even if you need to retry the save.
- Brand keeps the uploaded logo’s filename. Attaching or removing a logo starts a save immediately when no wording decision is pending. Replacing a sample placeholder preserves credits you entered.
- Campaign and Studio flag text that blends into the photo. A failed campaign switch names the destination in the page heading. Studio shows text advice below the editing tools so Reset stays in place. Studio warns when the headline and call to action overlap and keeps keyboard focus on the text block you select. The Campaign preview stays in place when you change the default color or a hint appears. It also catches up after overlapping color edits or matching saves in two tabs. Compact Story outlines keep the resize controls apart. A hint appears when a drag reaches the image edge.
- Studio cancels outdated previews while saving and shows the latest edit after consecutive saves. It keeps keyboard focus through save and preview retries, shows slow saves and previews, explains connection failures, and checks the original workspace before retrying an interrupted local edit. If you restart Motif with the editor open, your next edit can reconnect to the same workspace. If the workspace changed, Studio names the original folder and keeps the edit available. The browser’s Back and Forward buttons move between the gallery and its editor. If a save fails, you stay on the same edit until you resolve it.
- Refreshing Handoff or returning to it with Back or Forward after switching campaigns keeps your selection, even if you cleared it. A different workspace stops a download and explains how to reopen the original. Partial reports show file dimensions only for available images, and single-image reports use singular labels.
- Newly attached product photos show their original filenames in the editor. Production shows the new photo as soon as you replace it, even when preparing a generation plan for another product.
- You can restore a previous photo after switching to generation, reviewing an estimate, and reloading. If you leave Production while an estimate is loading, Motif highlights the waiting action and continues to your last destination when the check ends. A notice tells you if the estimate failed.
- When generation fails just as you press Stop, the recovery dialog explains the outcome once.
- If a ZIP transfer is interrupted, you can retry from Handoff even after restarting Motif on the same workspace. The image count comes from the active export. While a partial download or retry is running, Escape follows the Close button.

# Motif v0.4.1 – Reliable saves, previews, and downloads

- Handoff includes newly available images after a wording correction or photo upload. A custom selection, including an empty one, stays fixed until you change it.
- Partial ZIP confirmations and receipts use the campaign’s full image count and agree about how many images are missing.
- Report counts and retry messages use singular wording for one image, product, market, or request.
- Production record separates the latest run’s allowance from total campaign attempts and removes the placeholder revision number.
- If you lose a reply while creating a campaign or importing JSON, the retry instructions stay beside the button. Retry in the same dialog with unchanged details or the same file to reopen a saved campaign, even after restarting the server on the same workspace. Import distinguishes storage failures from invalid briefs and identifies the supported JSON version.
- Studio refreshes a stale preview after a delayed save acknowledgment. If generation finishes between a save and the next preview, the canvas catches up automatically without blaming another tab. The current editor and gallery choices stay in place. A conflicting edit in another window presents one recovery action.
- After replacing a photo, you can review its existing description in Inspect or Handoff. The old text stays out of reports and downloads until edited or confirmed.
- Resume clears the previous product name. Stop works as soon as the button appears, and the prompt closes when its run finishes. Production shows whether the current photo or its replacement was kept.
- Darker workflow labels, Campaign tabs on hover, and missing-image instructions improve contrast on cream, sage, and striped backgrounds.
- After an editor refresh, Back to Studio restores the originating gallery page, filter, and comparison choices. Reloading pauses queued thumbnails. Scrolling or pressing an arrow key while the old page closes keeps them paused.
- Different image subsets receive distinct ZIP and extracted folder names for the same saved campaign.
- The JSON brief guide identifies the input schema version independently of the application release.
- Both installation paths use OpenTelemetry API 1.45.2, which includes the [upstream security fix](https://github.com/advisories/GHSA-mf5v-w3w3-f6cg).

# Motif v0.4.0 – Direct editing and flexible delivery

Motif 0.4.0 keeps its local Python and plain JavaScript architecture while making editing more immediate, campaign creation easier, and delivery more flexible.

- A newly created campaign remains recoverable if opening it or refreshing the Workbench fails. Retry opens the saved campaign without creating another one.
- **New campaign** combines manual entry and JSON import in one dialog. Switching routes preserves unfinished entries, and **Download example JSON** supplies a valid, adaptable brief.
- Handoff starts with all available output images selected. One **Download ZIP** action exports the checked images across pages, markets, and formats. Clearing selection disables it. Subset ZIPs contain only the selected PNGs and a matching offline report; campaign-wide export checks and failed-image retry remain in force.
- Studio uses one persistent editing scene and save queue across tools. Click a logo or text block to select it, click the photograph outside those bounds for Framing, and choose Inspect explicitly. Overlapping elements follow their visible layer order.
- Reset logo placement becomes available as soon as the logo loads after refresh or a first visit to a format, without requiring another tool switch or edit.
- Refreshing a Studio editor restores the same product, market, format, tool, and selected text block in that browser tab. Navigation does not create an authored save.
- Completed layout gestures update the selected format thumbnail directly from the browser canvas. Other formats retain their images unless shared wording or campaign artwork changes.
- Live format thumbnails remain contained within their cards, including tall Story images.
- Pending text previews resume after a drag, including a response that arrived while the pointer was held. Resize handles identify the currently selected logo, headline, or call to action for assistive technology.
- Production and Studio galleries use sized previews and retain decoded images across view changes. Source, wording, layout, market, and branding changes invalidate the affected visual entries.
- Canceling a rename or prohibited-word dialog leaves the applied campaign values unchanged.
- Campaign copy confirmation waits until the field loses focus or the producer explicitly saves or navigates, preserving custom wording until confirmation.
- Studio remains usable after resetting text placement, opening source details while a description saves, or styling an empty call to action.
- Clearing a headline keeps the product visible and editable. Export remains blocked until required wording is restored.
- Preview planning and gallery images use bounded, content-checked caches to avoid repeating image decoding and layout work. Temporary editor PNGs use faster lossless compression.
- Image generation honors its configured overall response deadline without an earlier 60-second read-inactivity cutoff. Automatic paid retries remain disabled, and uncertain outcomes remain recorded.
- Production offers **Regenerate image** for a verified app-generated source, with a one-request estimate and explicit confirmation. The current image remains usable while generation runs and is retained after failure, an accepted Stop, or a conflicting edit. Request and cost accounting remain cumulative.
- Browser Back and Forward respect pending saves and confirmations. Returning from an image restores the selected Studio gallery view.
- Accessible descriptions entered in Handoff persist for the selected image and appear in its downloaded report. Individual PNG names include the market code, and reports distinguish verified app-generated sources from supplied imagery.
- The README and Motif website present the application as an independent product. A new engineering case study explains architecture, preview recovery, and measured performance.

See the [verification notes](verification.md) for release checks and measured performance.

---

# Motif v0.3.2 – Reliable installation and Studio editing

- Fixed a white-canvas flicker when attaching the first campaign logo in Studio and then moving or resizing it. The photograph and wording stay visible while the logo is arranged.
- Fixed a macOS startup error that could prevent a fresh installation from finding the `campaign_studio` package.
- After starting the server, you can click the workbench or health-check address in the README on GitHub. Both links open on the computer running Motif.
- Inside a Studio product, you can open the campaign menu and dismiss it with Escape or the close button, then keep editing. You can also switch campaigns or return to the workbench. Motif saves pending edits before opening the menu.

---

# Motif v0.3.1 – Consistent wording, clearer corrections, and retained assets

This update keeps Campaign and Studio wording in sync, makes corrections easier to follow, and preserves uploaded photos and logos when they are removed from a campaign.

- **Keep shared wording consistent.** Editing a Campaign headline or call to action updates every product in that language, with confirmation before replacing customized wording. Studio’s **Apply to all products** button updates only the selected text field and the matching Campaign field. It is a one-time action; later Studio typing again changes only that product’s wording across its three formats.
- **Show the current wording while correcting it.** Campaign previews and Studio display the saved headline and call to action even when they contain prohibited words. Removing one of several prohibited words updates the preview and leaves warnings only for the words that remain. Export stays blocked until prohibited wording is resolved.
- **Restore unfinished wording from an earlier build.** Reopening a campaign brings those fields into the current save flow, with confirmation before replacing customized product wording.
- **Show which text needs attention.** One consolidated warning lets the producer move through affected products and fields. Each correction opens its Campaign or Studio text field, and Handoff also marks the affected image cards. Warnings disappear as the corrections save.
- **Keep editing when text runs outside an image.** Studio keeps the photograph, logo, and text visible so the producer can move or resize the text. Download remains blocked until the layout is corrected.
- **Keep source preparation focused.** Production handles existing and generated product photos. Wording and logo choices do not block source preparation or access to Studio.
- **Make logos optional and easy to attach.** Images can be edited and exported without a logo. Handoff reminds the producer when none is attached. The Studio Logo tool immediately offers attachment, and both the canvas and sidebar upload buttons work for first attachment and replacement.
- **Keep removed assets available.** Removing a product or logo, or replacing an attachment, keeps the uploaded files in the campaign’s Assets folder for reuse. Deleting the campaign still removes its registered files, including retained attachments.
- **Keep images visible when switching formats.** Studio holds the displayed image until its replacement is ready and keeps the three format thumbnails visible.
- **Open new campaigns without configured rules.** A campaign created from scratch opens and remains editable before prohibited words are added.
- **Simplify page headings.** The four main pages keep their titles without repeating the numbered navigation labels.

Autosave, deliberate AI source-image generation, and creation of finished PNGs during download continue as in v0.3.0. See the [verification record](verification.md) for the checks performed and their scope.

---

# Motif v0.3.0 – Autosave and simpler delivery

Campaign and Studio now save changes as you work, and Motif creates the finished campaign images when you download them.

- **Save as you work.** Campaign and Studio autosave into the same current editing instructions. Text, logo, color, and crop changes no longer require Apply or Update Images.
- **Create finished files at download.** Handoff previews the saved campaign. Download ZIP creates its finished PNGs once, checks them, and sends the package to the browser with progress messages.
- **Keep one current campaign.** Edits do not create campaign-version folders, retained finished PNG sets, or edit-history rows. Source imagery stays available for further editing.
- **Clearer image preparation.** Missing images have direct choices to select a photo or generate one. Production keeps progress and the next action together, including resuming after a key update. Uploaded scene guidance explains the background requirement.
- **Simpler local storage.** SQLite holds the current campaign and editing settings. Original imports, photos, logos, and provider source files stay in their campaign folder. New attachments use readable product or brand names with hyphens and unique identifiers. Working JSON mirrors and retained export archives are no longer created.

The supported upgrade preserves sources, editing choices, original imports, producer-added files, and existing exported packages. It retires verified obsolete working PNGs after the new current instructions are committed. Back up the complete Workspace with Motif stopped before upgrading. See [verification](verification.md) for the checked workflows and installation methods.

The following v0.2.0 notes are preserved as the historical release description.

# Motif v0.2.0 – Windows support and workflow refinements

This release brings Motif to Windows and makes the local workspace easier to navigate, with a single installation folder and refinements across campaign setup, editing, and handoff.

- **Added native Windows support.** Run Motif locally on Windows or macOS, with setup instructions for PowerShell and Terminal.
- **One installation folder.** The application, its Python environment, and the default Workspace live together inside **Motif**. Each campaign keeps its brief, images, and exports in its own named folder under **Workspace/Campaigns**.
- **More direct editing.** Drag images to reframe them in Studio. Use **Update Images** in Brand to apply campaign logo and default-color changes to existing images without another AI request. Colors customized in Studio remain under the producer’s control.
- **Clearer campaign setup and handoff.** Import briefs and attach images as you work, manage campaigns directly from the Workbench, and choose whether a campaign requires a logo. Field guidance and export notices make the next action clearer.
- **Updated documentation.** The included README and supporting guides describe installation, the campaign folder structure, and the current editing workflow.

To get started, extract the download, open the **Motif** folder, and follow the included **README.md**.
