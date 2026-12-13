# How Motif works

This document describes Motif 0.4.2. Motif runs on the producer’s computer and opens in a browser. The browser displays the campaign and editing controls. A Python application on the same computer saves changes, reads photographs and logos, and creates image previews and downloads.

There are two different kinds of image creation. **OpenAI can create a missing product photograph after the producer confirms a paid request. Pillow combines an existing photograph with text and a logo to make the finished ads locally.** Editing a headline, moving a logo, and downloading a campaign do not ask OpenAI for another photograph.

```mermaid
flowchart TD
    subgraph Computer["Your computer – files and printed campaign copy stay local"]
        Browser["Browser<br/>Campaign forms, persistent Studio scene,<br/>and decoded thumbnail reuse"]
        App["Motif – Python and FastAPI<br/>Checks requests and coordinates the work"]
        DB[("SQLite database<br/>Current edits, campaign file references,<br/>and image request records")]
        Files["Campaign folders<br/>Imported briefs, photos, and logos"]
        Pillow["Pillow image processing<br/>Editing previews and finished PNGs"]
    end
    OpenAI["Optional OpenAI API – internet<br/>Creates or replaces a concept image"]
    Pad[" "]
    Browser <-->|"Send edits; receive saved settings, previews, and downloads"| App
    App <-->|"Read and save"| DB
    App <-->|"Read and save"| Files
    App <-->|"Draw previews and PNGs"| Pillow
    App <-.->|"Confirm, send description, receive image"| OpenAI
    OpenAI ~~~ Pad
    linkStyle 0,1,2,3,4 stroke:#526253,stroke-width:1.5px
    classDef local fill:#fffefa,stroke:#263b30,color:#242a25
    classDef app fill:#263b30,stroke:#263b30,color:#fffefa
    classDef store fill:#e6ebdc,stroke:#263b30,color:#242a25
    classDef external fill:#fffefa,stroke:#ce3825,stroke-width:2px,stroke-dasharray:6 4,color:#242a25
    class Browser local
    class App app
    class DB,Files,Pillow store
    class OpenAI external
    style Computer fill:#f4f2ec,stroke:#cbd2c2,color:#242a25
    style Pad fill:none,stroke:none,color:transparent
```

The shaded boundary contains the local application. The dashed connection is the optional paid API request. Pillow creates temporary previews while editing and finished files on download; Motif checks and packages those files before returning them to the browser.

## Follow one edit from the browser to the download

Suppose the logo is too close to the edge of the lantern’s English Story image. The producer opens that image in Studio and drags the logo inward. JavaScript, the code running in the browser, moves it immediately. When the producer releases the mouse, the browser sends the new position to the local Python application.

Python checks the submitted values and saves the new position in SQLite. SQLite is the software that reads and updates Motif’s local database file. The saved information is an instruction about where to place the logo; the original logo artwork and lantern photograph remain separate files. Motif does not permanently paint the logo into the photograph during editing.

When the producer returns to that image, Motif reads the photograph, logo, and saved instructions and shows them together again. There is no need to separate elements from a finished image. The original elements were never discarded.

When the producer chooses **Download ZIP**, Pillow makes the finished PNGs. Each PNG combines the photograph, supplied words, and logo into a single image that can be used without Motif. The logo move affects the next download. It cannot change a PNG that the producer already downloaded or sent to someone else.

## What is saved, and where

One `Workspace` folder holds the saved work for this installation. It contains one database for all campaigns and a separate folder for each campaign’s files.

| Location | What it contains and why |
| --- | --- |
| `Workspace/private/state.sqlite3` | The local SQLite database. Motif reads it to reopen campaigns, display current settings, locate each campaign’s files, and check image-generation requests. |
| `Workspace/Campaigns/<name-and-id>/Brief/Imports/` | A copy of an imported brief, if one was supplied. This preserves the original input. Later edits are saved in SQLite rather than written back into this file. |
| `Assets/Products/` inside the campaign | Uploaded product photographs. |
| `Assets/Brand/` inside the campaign | Uploaded logos. |
| `Runs/<id>/` inside the campaign | Files used for source-image production, including saved request information and a returned image or response. A run is an operation that prepares product photographs; it is not a logo move or an ordinary autosave. |

Folders are created when needed. A campaign created from scratch has no imported brief to preserve, so Motif does not invent an `original.json` file for it. Current editing creates no permanent `Outputs/`, `Exports/`, or ZIP archive. It also creates no separate working `draft.json`, `plan.json`, or `manifest.json` files beside the images.

The optional `uploads.display_name` column stores the basename of a newly attached product photo or brand logo for display. Existing records keep a null value. When a production plan copies a photo into its run folder, the campaign document keeps the corresponding display label outside the creative brief and export. Motif uses the owned reference for every file read, write, and export.

When an estimate changes, Motif checks the bytes of its campaign-owned input files and reuses existing snapshots. A restored photo can still point to a previous run’s input folder. A changed plan receives a new confirmation ID. SQLite records the new estimate, updates the campaign, and retires the superseded unused estimate in one transaction. Input files, confirmed requests, attempts, and regeneration receipts are preserved. Reopening the same estimate does not create another run.

When a campaign has a production run, the browser checks that the campaign and its status refer to the same run before showing either. If an estimate changes between reads, the run disappears, or the server reports a composition conflict, the browser reads the pair once more. A second failure stops the open. This recovery never resubmits a save or an image request. A switch from Studio keeps the current editor mounted until the destination loads. It checks for new edits again before releasing the editor.

Uploaded files have readable names followed by unique identifiers, such as `leaflight-lantern-<identifier>.png`. The name helps a person recognize the file; the identifier distinguishes separate uploads with the same name. Moving text or changing the crop does not rename the photograph.

Each campaign also has a permanent ID. Two campaigns can share a display name without sharing files or settings. Renaming a campaign does not change its ID, folder, or browser address.

### How the database is organized

A database table is a collection of rows. Each row has named columns. Motif uses several tables because campaign identity, editable settings, and external image requests have different purposes.

| Table or column | What Motif uses it for |
| --- | --- |
| `campaigns` | The campaign’s permanent ID and the folder containing its files. |
| `campaign_drafts.document_json` | Current products, markets, wording, branding, crop and layout choices, image descriptions, file references, and a save-version marker. Campaign, Studio, Handoff, and downloads read this information. |
| `runs` | The operation that prepares product photographs, its status, and the requests the producer authorized. |
| `attempts` | Each request actually sent to OpenAI, whether it succeeded, its reported usage, and where returned files were saved. |
| `file_owners` and upload records | Which campaign a file belongs to. This prevents a request for one campaign from accessing or deleting another campaign’s file. It does not represent different people or user accounts. |
| Cleanup and upgrade records | Information needed to finish an interrupted campaign deletion or supported workspace upgrade safely. |

The `campaign_drafts` table has two columns: `campaign_id` and `document_json`. The second contains JSON text inside SQLite, not a filename. JSON organizes information as named values and lists. A headline field contains the headline’s words; a logo-position field contains its coordinates. Together, these values describe the current campaign.

An autosave replaces this current document. It does not add a new row for every adjustment. Records of actual OpenAI requests are separate because Motif must remember that a potentially paid request was sent even if its response was lost. Those records are not an image-edit history.

Tables such as `revisions` and `package_exports` support workspaces from earlier releases. The current editing and download workflow does not accumulate new revision or export records after every action.

## Creating a campaign

Each New campaign dialog gets a random identifier. For manual entry and JSON import, the server derives a stable campaign ID from that identifier, the route, and a hash of the submitted bytes. Under the existing creation lock, it checks for a saved draft before creating anything. If a reply is lost, the dialog keeps retry instructions beside the submission button. The producer can submit the same details or file again in that dialog. After a server restart, the old session token is rejected before the write. For creation and import, the browser checks the new session against the original workspace and retries once with the new token and the same input. The same workspace path and database file identity must match. A network failure never triggers an automatic creation or import resubmission. A fresh dialog or different input produces a new ID. This requires no separate receipt table.

## Autosave and two browser windows

Campaign text fields save after a short pause in typing. A preview can show an unsaved draft. Before requesting a preview, the browser waits for any save already in progress, including a second save that starts as the first finishes. It rechecks the version and skips requests for edits that have since changed. The browser pauses new preview reads when the page is closing. Studio saves after a typing pause or a completed gesture, such as releasing a dragged logo. A Studio save cancels an outstanding preview request for the older version. The next preview waits for consecutive saves to finish and uses the latest version acknowledged in this tab. Existing product fields also autosave. **Done** finishes pending saves and closes the product editor. A new product is added only after **Add product** validates the form. Canceling that unfinished form does not add a product or store its selected image.

Normal page navigation and export wait for pending saves. A Studio save or preview that lasts over 650 ms gets a status in the tool panel. A failed save displays an error and an appropriate retry or refresh action. An interrupted scene save gets one retry after three seconds, even when the browser stays online. A canceled preview waits for that recovery before asking for the current image. A conflict clears the progress message and leaves the refresh warning in place. A browser online event or manual retry can resume the same queue. Before resending, Motif checks the workspace identity and uses the current local session token with the original versioned request. Its existing receipt check recognizes an acknowledged edit even if the response never arrived. When a restart invalidates the tab’s token before a scene preview or save, the server rejects the request before it starts. Studio verifies the workspace and resends that exact request once with the new token. A different workspace leaves the draft in the editor. A stale version still stops the save. Other refusals, exports, and paid generation stay outside this handler.

Motif gives the current saved document a version marker to prevent one window from overwriting newer work from another. This is a randomly generated 32-character value inside the JSON document, separate from the permanent campaign ID.

For example, two windows open the same campaign. Window B moves a logo and saves it. Window A then tries to save based on the older settings it loaded. The server compares Window A’s marker with the current marker, sees that they differ, and refuses the outdated save. Refresh loads the latest saved campaign and discards that window’s unsaved edits.

The check covers the whole campaign. Two windows editing different products can therefore still conflict. Neither a successful save nor a conflict changes the campaign’s folder name.

Studio tracks the saved version used by a rejected preview. A Studio save response can only confirm the version created by that save. The server builds the editing view and its version from the same document. If another writer gets there first, the browser keeps the local edit and offers a refresh. When the same editor receives its own delayed save acknowledgment with a newer version, it requests the latest preview again. When generation finishes while the editor is open, Studio keeps the current tool, gallery return point, and unsaved input. A preview can be blocked while generation runs or rejected just after the new image changes the saved version. The rejected read and the final status check can finish in either order. After confirming completion of the same run, Studio checks the saved brief, current artwork, and description against the open editor. If they still match, Studio requests the preview again from the current scene if it was blocked or its rejected version is now outdated. This repeats only a local preview read. A conflicting write in a second window still requires a refresh.

## How previews stay editable

Motif builds a preview from the current settings, original photograph, and logo. Pillow supplies exact text raster layers, font measurements, and placement geometry. One browser scene draws the source photograph, logo, headline, and CTA in that order. Tool selection changes the controls and selection outline without replacing the canvas or requesting another preview. Clicking tests bounding boxes in reverse drawing order; empty photograph space activates Framing. Inspect is selected explicitly.

Dragging, framing, and color changes redraw locally. Wording and font changes obtain updated Pillow text layers; resizing provides immediate scaled feedback before adopting the exact raster at its new font size. After a first logo attachment, the existing composition remains visible while the new artwork and layer packet load. **Retry preview** recovers failed layer requests without discarding proposed edits. Late responses cannot replace a newer target or input sequence. Temporary previews do not create permanent finished PNGs.

The scene owns one save queue across all tools. Its request combines changed wording, layout, artwork, and description under the existing campaign version check. Acknowledgements update the saved baseline without replacing newer local input. An uncertain retry retains the exact original request. Changing format, market, or page waits for pending saves; merely selecting another tool does not. If a requested text layout preview fails, the autosave timer leaves the draft and its recovery message in place. New input or an explicit retry can request a fresh layout.

Campaign checks contrast behind the solid strokes of rendered text. After an edit settles, Studio checks a smaller, offscreen drawing of the same layers without reading pixels during a drag. Both flag text when more than half the sampled strokes are within 40 grayscale levels of the background. This visual hint leaves the selected color and exported pixels unchanged.

The Studio gallery records the tab, language, market, availability filter, page number, comparison product IDs, and formats in browser history. An editor opened from that gallery occupies a separate history entry. Tool and format changes update the entry in place. On reload, Studio checks them against the current campaign and clamps the page to the available results. Product cards and All Images reuse the same decoded preview for each product, market, and format. Mounted previews take priority over idle prefetch work in the three-request queue.

On page exit, the browser can hold one pending rename in session storage for a reload. Recovery checks the workspace, campaign, page, and saved version before reopening the field. Only an explicit save applies the name.

The browser history entry also retains the active product ID, language, format, tool, and text block. Refresh loads the campaign from the server, validates that this navigation target still exists and is editable, and restores the editor. This tab-specific location contains no draft edits or version marker and causes no campaign write. Leaving the editor clears it.

The selected thumbnail is copied from the local canvas after a gesture, excluding selection handles. It is not marked current while updated text rasters are still pending. Unchanged format thumbnails remain in place. Product wording changes invalidate that product's other formats in the selected language, while campaign-logo replacement invalidates all affected outputs.

Preview and download share Pillow text layout and the packaged fonts, Noto Sans Regular and Barlow Condensed Semibold. The browser transforms layers during interaction; the final PNG is composed and checked by Pillow at export resolution. Selection boxes and editing handles are not included in downloaded images.

The shared headline and default color come from the campaign settings. Typing in Studio changes the selected product's wording across its three formats in the selected language. The **Apply to all products** button copies that field's wording to every product in the language and updates the matching Campaign field. Editing the Campaign headline or call to action also replaces that field's wording for all products, including earlier individual wording changes. Neither action changes the other text field or any visual styling. Shared color changes preserve deliberately customized colors. Position, size, font, color, crop, and logo placement can differ by product, language, and format.

Campaign text editing asks for confirmation before replacing custom wording. The confirmation waits until the producer leaves the field or explicitly saves or navigates, so a pause while typing cannot move keyboard focus into a dialog. Until the producer confirms, the existing individual wording stays saved. Cancelling restores the previous Campaign field. The Studio button already states that it applies the wording to all products, so it performs that one-time action directly.

Campaign and Studio both save wording that contains a prohibited word. Their previews show that current wording, and the warning identifies what must be corrected before export. Removing one of several prohibited words updates the preview and leaves only the remaining warnings. These checks do not prevent Production from preparing source photographs.

Internally, `Workspace.current_composition()` turns the saved campaign into a temporary `Plan` object in memory. Five products, two markets, and three formats become 30 sets of image instructions. This is a calculation used for previewing and downloading, not another independently saved copy of the campaign.

Preview planning reuses at most 16 plans for up to 60 seconds. Before reuse, it checks the current campaign instructions, registered file ownership, asset contents, and selected font contents. Identical simultaneous planning requests share the completed calculation. The server also retains at most 32 encoded previews, bounded to 64 MiB and 60 seconds, after current-version and resource checks. These in-memory caches create no workspace files. Export performs its own admission and source verification. Temporary editor layers use faster lossless PNG compression.

Campaign can show the attached logo and supplied product photos while a color or another field is unfinished. Each attachment must still belong to that campaign, be selected in its saved brief, and decode as an image. A missing logo or product photo returns a short JSON 404 to an image request. Opening that address as a page identifies the campaign and links to Brand or the affected product in Production. When the original product is gone, the link opens Production. Motif reads the current logo bytes each time. The short-lived preview cache remembers only the image type for an identical, previously checked logo. Campaign keeps decoded artwork on screen across updates to the same preview, so replacing the form does not request an expired image again. This fallback excludes generated images and prepared products. Export checks the complete saved composition.

Editor format thumbnails have a maximum edge of 160 pixels. Gallery previews and versioned source thumbnails use 640. Production also uses a 480-pixel photo preview at a stable URL. Its browser cache checks the source contents and treatment before reusing it. Successful versioned visual responses allow private storage but require server revalidation before HTTP reuse, because an owned file can change without a campaign save. Mutable state, errors, and credentials remain uncached. The browser reuses decoded image nodes by campaign, source content, wording, format layout, branding, and font contents, so an unrelated save does not reload the gallery. Detached visual entries are evicted above 96 entries or a 48 MiB budget that includes decoded pixels; currently displayed images and pending installations stay retained until released. Each editor visit also keeps at most six decoded scenes and eight source/artwork resources. These caches affect presentation only and never authorize a save or export.

When the Studio gallery opens or regains focus, it checks the saved version in the background. This read returns only the campaign version and runs independently of image loading. A different version or a thumbnail conflict keeps the reload advice visible across cached pages for that campaign and version. A late reply for a previous campaign or version cannot change the current warning. Studio combines repeated checks during the same render. If the version check fails, it keeps the previews visible, explains that it couldn’t check for changes, and checks again when the gallery regains focus or the browser reconnects.

The browser pauses the thumbnail queue and queued Studio previews as navigation starts. Both choices in the browser’s leave prompt mark the navigation event as prevented. An arrow key or a scroll can still reach the outgoing page, so neither restarts the queue. After choosing to stay, editing a field or activating a control resumes previews. If Studio still needs a preview after a save, the tool header marks it out of date. **Resume preview** updates it and returns keyboard focus to the selected tool. The pause only applies to queued preview reads. Saves keep their ordinary version checks. A page restored by the browser resumes its queue on display.

A product with a temporarily blank required headline stays visible and editable. Its preview shows the photograph, logo, and other wording without the removed headline. This display projection preserves the actual draft and its validation errors. It cannot authorize source production or export; the headline must be completed first. Styling an empty optional call to action does not stop other edits from saving. That style proposal applies if wording is added during the same format visit; leaving the format with the field still empty discards the unused proposal.

## When Motif calls OpenAI

Production shows which product photographs are available and which still need to be supplied or generated. Selecting generation prepares the proposed request and estimated cost. It does not send the request by itself.

After confirmation, Motif records the request before contacting OpenAI. The request includes the product description, audience, scene direction, and generation settings. It remains fixed while OpenAI works. Later campaign edits cannot silently change a request already sent.

Motif saves the returned response before trying to decode its image. A usable photograph becomes available for Studio and later downloads. If local processing fails after the response was saved, Motif can try to use that saved response again without asking OpenAI to generate another image.

A lost connection does not tell Motif whether OpenAI completed or charged for a request. Motif therefore does not automatically repeat paid requests. **Stop** prevents requests that have not been sent; it cannot recall one already accepted by OpenAI. Product photographs are generated one request at a time.

A successful request does not create every final ad. The photograph stays separate from the wording and logo. Pillow combines them locally when the producer downloads.

**Regenerate image** adds a deliberate replacement request for one verified app-generated source. Its confirmation is bound to the reviewed campaign version, current source hash, and an operation ID. The current source remains accepted during the network wait. Only a successful, still-current replacement can take its place; failure, an accepted Stop, or a conflicting change retains the existing image. Old source files and dispatched-attempt records remain available. The same underlying production and accounting services handle first generation and regeneration.

## What happens during Download ZIP

Handoff shows previews based on the current saved settings. A campaign-scoped browser selection stores stable product/market/format output IDs, initially selecting every available image. While automatic selection is active, newly eligible images join the set. Changing a checkbox, clearing the set, or removing unavailable images switches to a fixed selection. **Select all available** restores automatic selection. An intentionally empty selection disables ZIP delivery. Pagination, filters, and Studio round trips retain the selection. A fixed selection, including an empty one, also survives a reload and a return to the Handoff history entry after a campaign switch. Motif checks the workspace and campaign before applying the selection. Changing campaigns starts a fresh selection. Removed or unavailable selected IDs remain visible in the count until explicitly removed.

Download ZIP freezes the selected IDs before waiting for saves. A nonempty selection matching all available outputs resolves to campaign scope, retaining partial-campaign confirmation for missing imagery. A smaller selection sends `output_ids` to the existing delivery service. Empty, duplicate, unknown, or unavailable selections are refused. The selection changes the output inventory, never campaign-wide validation. Download ZIP then performs these steps:

1. **Finish saving edits.** The browser waits for its pending autosaves. The server checks that the requested campaign version is still current.
2. **Keep consistent inputs for this download.** Motif takes the current instructions and temporary copies of the required photographs and logos. It checks that each file belongs to the campaign and has not changed while being copied. An edit in another window cannot alter only some images halfway through the download.
3. **Create and check each PNG.** Pillow combines each photograph, text, and any attached logo. Motif checks dimensions, the color profile, text placement, and the rendered artwork. Prohibited wording stops the download. A logo is optional; Handoff reminds the producer when none is attached, but the images can still be downloaded.
4. **Package the files.** The ZIP contains the selected PNGs, an `index.html` report, and a `manifest.json` listing the delivered files. A subset records `export_scope` with its selected IDs and campaign image count; its report identifies the selection and keeps campaign-wide spend separate. Motif checks the archive before sending it to the browser.
5. **Release temporary files.** When the response finishes or closes, Motif removes its temporary working files. The browser saves the downloaded ZIP wherever the producer chooses.

A checksum is a value calculated from a file’s contents. Motif uses it to notice when a file has changed or been damaged. The downloaded manifest lists the PNGs with their products, markets, formats, dimensions, wording, and checksums. It describes the delivery; it is not the editable campaign document that Studio reads.

### If one or more images fail

Each PNG is created separately. If images 3, 10, and 12 fail, Motif continues with the others and then tries those failed images once more. The counter reports the number successfully created and checked, for example **Creating images: 14 of 30**.

Before requesting progress or canceling a ZIP job, the browser checks the active session with a small HEAD request. It sends no campaign or job identifiers during this check. The server returns only a status code. A rejected ZIP request stops progress updates. After a server restart, Motif checks the workspace again and can renew the session once for the same request. A different workspace stops the download. If the connection drops without a response, the producer chooses whether to retry.

If problems remain, **Retry failed images** works only on the failures. Successful PNGs stay temporarily available. A retry keeps the same selection, composition version, and partial-delivery choice; reusing a job ID with a different selection is refused. A problem packaging the ZIP also keeps the completed PNGs available, so they do not need to be created again.

Motif keeps at most one temporary export job. Its files may use operating-system temporary storage outside the campaign folder. They are released after delivery, cancellation, application exit, or ten minutes without activity while waiting for a retry. Starting another export replaces an idle failed job. On Windows, temporary files may be visible in the system temporary directory until they close; they are not permanent campaign files.

If the campaign changed before a retry, Motif discards the old temporary work and asks for a refresh and a new download. It does not combine PNGs made from different settings.

An explicitly selected partial download can omit product photographs already known to be missing and list those omissions. It does not silently omit an image that failed during rendering. Downloading one PNG creates only that selected image. Neither kind of download calls OpenAI.

## The browser report and the downloaded report

A changed source marks existing descriptions for review. Both reports and the delivery manifest omit that text until the producer edits or confirms it. The draft stays available in Inspect. A subset ZIP and its top-level folder include the same short hash of the sorted output IDs, so selection order has no effect on the name.

**Preview campaign report** opens a preview of the whole current campaign, independently of the Handoff selection. Motif is still serving temporary preview images, so the application must remain running. If the campaign changes, the producer needs to reopen the report to see the latest work.

The report inside the ZIP uses only the full-size PNGs included in that ZIP. Intentionally unselected outputs are not omissions. PNGs are not retained for reuse across separate successful exports; the temporary cache serves recovery within one failed export. After extraction, a recipient can open `index.html` without Motif, an API key, or an internet connection. The image links keep working when the extracted folder is moved as a whole.

## Why these technologies

**Python, FastAPI, and Jinja2.** Python provides image-processing and file-handling tools. FastAPI receives browser requests and calls the relevant Python functions. Jinja2 serves the page shell and startup settings. Plain JavaScript fetches the saved campaign and handles controls, dragging, and preview updates. Developers do not need a separate process to compile and bundle a React or TypeScript interface before running Motif.

That choice fits the local installation and initially simpler interface. The richer Studio editor requires careful handling of requests that finish at different times. A larger editor maintained by a team would give React and TypeScript more value through reusable interface components and checks on the values passed between them.

**SQLite with JSON editing instructions.** SQLite provides transactions: related database changes either finish together or leave the previous saved data intact. It also keeps the campaign-to-file relationships and request records in one place. JSON lets Motif load the small campaign’s editing settings together without creating a table for every kind of layout control.

The trade-off is that a small edit rewrites the campaign’s JSON text, and the conflict check covers the whole campaign. Separate records for individual images would become useful if several people needed to edit different products simultaneously. A JSON-file-only implementation could work locally, but would need its own coordination for simultaneous saves, interrupted writes, file relationships, and paid requests.

**Pillow for previews and final files.** The application controls exact wording, fonts, and placement instead of asking a model to draw advertising text. One photograph can support many formats. Saving instructions avoids repeatedly creating all the finished ads during editing. Rendering at download time adds a short wait at the end, making matching preview and download behavior especially important.

**A local application rather than a hosted service.** SQLite needs no separate database server, and photographs remain ordinary local files. A shared hosted version would add sign-in, permissions, a shared database such as PostgreSQL, cloud file storage, and workers for longer image jobs. SQLite helps this prototype save reliably; it does not automatically supply those hosted features.

## File safety, upgrades, and local security

The application checks which campaign a file belongs to before reading or deleting it. A path written in an imported brief is only text; the producer must attach the actual file. Imported text cannot authorize access to another campaign’s files.

Removing a product or logo disconnects it from the current campaign settings. Its uploaded file stays in the campaign's Assets folder so the producer can select it again. Replacing an attachment also keeps the previous file. SQLite retains the file's campaign association so campaign deletion can still find it.

Delete campaign removes registered files, including retained attachments, and related database records, then removes empty directories. Files added outside Motif are left alone. If deletion is interrupted, Motif uses its recorded file list to continue after restart. The supported v0.2.0 upgrade transfers current editing settings into the new document and removes recognized obsolete working files only after checking their replacements. Original imports, useful photographs, earlier exported packages, and unrecognized user files are preserved.

Back up the whole Workspace with Motif stopped. A campaign folder alone does not include its current database settings.

Motif listens only on the computer’s local address. Saving requests must come from an allowed origin and include the token supplied by the running application. Input checks reject invalid paths and unsafe file links. HTML escaping displays entered markup as text, and text-only browser updates prevent ordinary form content from becoming executable JavaScript.

The API key stays outside campaign folders and downloads. On macOS and Linux, the key dialog saves it in a user-owned `.env` file; on Windows, Windows encrypts it for the current user. An environment-supplied key takes precedence. Removing a key in Motif removes the locally saved credential, not the key in the OpenAI account.

Motif assumes a trusted local computer. It has no individual accounts or team permissions. Public hosting would require authentication, authorization, and operational design in addition to these local checks.
