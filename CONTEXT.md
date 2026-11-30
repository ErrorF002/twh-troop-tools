# Troop Tools - Project Context

This document provides context for AI coding assistants (Claude Code, etc.) working on this project. Read this before making any changes.

---

## What This Is

A Node.js application for BSA Scoutmasters that automates report generation from TroopWebHost (TWH) CSV exports and my.scouting.org data.

Two ways it runs:
- **From source** (developers): `npm install && npm start`, opens at `http://localhost:3001` (auto-increments if busy).
- **As a standalone installer** (end users): a Windows `.exe` (Inno Setup) or macOS `.app`/`.dmg`, built by `scripts/build.js` and distributed via GitHub Releases. No Node.js or npm required on the user's machine.

The user opens it in a browser, either signs into TroopWebHost (the app drives a hidden Playwright browser to fetch CSVs automatically) or uploads CSVs manually, and generates reports with one click. Files are delivered through the browser's normal download mechanism.

The repo is public: `github.com/ErrorF002/twh-troop-tools`. It is **not affiliated with or endorsed by the Boy Scouts of America** - avoid language, branding, or identifiers (app publisher, bundle ID, etc.) that imply otherwise. "BSA" only belongs in places describing actual BSA terminology (rank names, the "BSA ID" field, etc.), never as this project's own branding.

---

## Tech Stack

- **Runtime:** Node.js 18+, Windows primary (Mac supported, less tested)
- **Server:** Express 4
- **File uploads:** Multer
- **Browser automation:** Playwright (Chromium) - TroopWebHost login/download automation and PDF generation
- **PPTX generation:** pptxgenjs
- **PDF slide-deck generation:** pdfkit (used only by `shared/slide-deck.js` - see below)
- **PDF input parsing:** pdfjs-dist (used only by `shared/pdf-text.js` - see "Vehicle Occupant List" below)
- **Excel (.xls) input parsing:** xlsx (SheetJS), installed from `cdn.sheetjs.com` rather than npm (used only by `reports/treasurer.js` - see "Treasurer Report" below)
- **Frontend:** Vanilla HTML/CSS/JS - no framework
- **Packaging:** `@yao-pkg/pkg` (compiles to a single binary) + Inno Setup 6 (Windows installer) / `hdiutil` (macOS dmg)
- **Unique IDs:** uuid

---

## Project Structure

```
troop-tools/
├── server.js                  Express server - routes, auth, file serving, pkg-aware path resolution
├── settings.js                Persisted settings: troop name, subdomain. Project dir in dev,
│                               OS user-data dir (%APPDATA%/TroopTools, ~/Library/Application Support/TroopTools)
│                               when packaged.
├── package.json                Dependencies, pkg config, build scripts
├── LICENSE                    MIT
├── assets/
│   ├── icon.svg                Source icon (OD green/tan, "TT" monogram)
│   ├── icon.ico                Generated multi-res Windows icon
│   └── icon.icns                Generated macOS icon
├── scripts/
│   ├── install-browser.js     Resilient Chromium installer (doesn't fail npm install)
│   ├── build.js                Builds the standalone installer (pkg + Inno Setup / hdiutil) - see below
│   └── dev/
│       └── fetch_badges.js    One-off maintainer tool, scrapes scouting.org for the official badge list
├── public/
│   ├── index.html             Login view, first-run setup wizard, Settings modal, dashboard
│   ├── style.css              Scout-themed: OD green / tan / cub blue
│   └── app.js                 Frontend: login, setup wizard, settings, session state, card rendering
├── reports/                   One file per report - drop a new file here to add a report
│   ├── advancement.js         Patrol advancement slide deck (PPTX or landscape PDF)
│   ├── health.js              Quarterly committee health slide deck (PPTX or landscape PDF)
│   ├── merit-badges.js        Merit badge analytics (HTML + optional PDF/CSV)
│   ├── patrol-balance.js      Patrol composition + rebalancing suggestions (HTML)
│   ├── oa-eligible.js         Active Scouts First Class+ not yet an OA member (HTML + optional PDF/CSV)
│   ├── audit.js                Roster data-quality audit (HTML), manifest id "roster-audit"
│   ├── contacts.js            Leader contacts export (Google CSV or VCF)
│   ├── reconciliation.js      my.scouting vs TroopWebHost comparison (HTML + optional PDF/CSV)
│   ├── vehicle-occupants.js   Texas Parks vehicle occupant list from a Calendar event PDF (HTML + optional PDF)
│   └── treasurer.js           Money-flow Sankey diagrams + dashboard from a transactions export (HTML + optional PDF/CSV)
├── shared/
│   ├── csv-parser.js          Handles quoted fields, BOM, CRLF
│   ├── name-normalize.js      normalizeName(), formatDisplayName()
│   ├── dates.js               parseDate() handles both 2-digit and 4-digit years
│   ├── slide-deck.js          Shared slide-deck abstraction (see below) - write a slide once,
│   │                           render as PPTX (pptxgenjs) or landscape PDF (pdfkit)
│   ├── pdf-fonts.js           Resolves Arial/Calibri TTFs from the OS's own installed fonts for
│   │                           slide-deck.js's PDF backend (never bundled - proprietary fonts)
│   └── pdf-text.js            Extracts text + glyph positions from an uploaded PDF (pdfjs-dist) -
│                               used to parse borderless tables in vehicle-occupants.js's input
└── twh/
    ├── session.js             Singleton Playwright browser, 30-min inactivity timeout
    ├── login.js               TWH login - handles frameset redirect + popup modal
    └── downloads.js           Direct URL navigation to download CSVs; Menu_Item_IDs are hardcoded in RECIPES
```

---

## TroopWebHost Architecture (Hard-Won Knowledge)

TWH is an ASP.NET site with unusual structure. Key facts:

- **Frameset:** The root URL loads a `<frameset>` containing `Redirect.htm`, which runs JavaScript to detect screen width, then loads the real page. Playwright must wait for this redirect chain to complete.
- **Login:** A "Log On" link in the top-right opens a popup modal with fields `name="User_Login"` and `name="User_Password"`. The submit button is `type="button"` (not `type="submit"`) with `name="login"`.
- **Menu:** Behind a hamburger button (`href="javascript:togglemenu();"`). Categories use `toggleLower('mNN')` to expand - they don't navigate.
- **Downloads:** Reports are downloaded by navigating directly to URLs of the form `https://www.troopwebhost.org/FormReport.aspx?Menu_Item_ID=XXXXX&Stack=1&ReportFormat=XLS`.

Menu_Item_IDs for TroopWebHost's built-in reports turned out to be **the same across every org**, not troop-specific as originally assumed (confirmed 2026-08-12) - so they're hardcoded directly in `twh/downloads.js`'s `RECIPES` object (`roster: 53747`, `requirements: 46047`, `meritBadges: 52388`, `rankRequirementsStatus: 55384`, `transactions: 56896`, `accountBalances: 46058`), not read from settings. `settings.js` only holds `troopName` and `subdomain` now. If you add a new TroopWebHost recipe, find its ID the same way (run the report manually, read `Menu_Item_ID=` from the URL) and hardcode it in `RECIPES` too.

**Download trigger:** `page.goto(url)` throws "Download is starting" - this is expected and must be caught silently. The download event listener must be set up before the navigation.

---

## Report Architecture

Each report module exports:

```js
module.exports = {
  manifest: {
    id: "string",
    name: "string",
    description: "string",
    icon: "emoji",
    outputType: "html" | undefined,   // undefined = file download, "html" = open in new tab
    inputs: [
      {
        key: "string",
        label: "string",
        hint: "string",
        required: true|false,
        twhReport: "roster"|"requirements"|"meritBadges"|"rankRequirementsStatus"|null, // a RECIPES key
                                                                  // in twh/downloads.js - Refresh Data
                                                                  // pulls it automatically. null/omitted
                                                                  // = not TWH-fetchable.
        cacheKey: "string",   // optional - shares a cache slot without a twhReport recipe (e.g. a
                               // my.scouting export); gets its own upload slot at the top of the
                               // dashboard instead of a per-report one. See "Data Refresh & Caching" below.
        accept: ".csv"|".pdf", // optional file-picker accept filter (only forwarded fields reach the
                                // browser - see the /api/reports whitelist note below)
      }
    ],
    options: [   // optional - non-file inputs rendered above generate button
      {
        key: "string",
        label: "string",
        type: "text"|"select"|"radio"|"checkbox"|"daterange",
        placeholder: "string",     // for text
        choices: [{value, label}], // for select/radio
        default: value,            // not used by daterange - it has no default, blank = all time
        required: true|false,
      }
    ]
  },
  generate: async (inputs, outputDir, options) => ({
    // For file output:
    filePath: "/absolute/path/to/file",
    fileName: "filename.ext",
    stats: { key: value },   // shown in UI after generation
    // For outputType: "html":
    htmlPath, htmlFileName,
    pdfPath, pdfFileName,    // optional
    csvPath, csvFileName,    // optional
    oalmPath, oalmFileName,  // optional - OA Eligible Scouts' OALM Import; server.js labels
                              // it "Download OALM Import (.xlsx)" specifically, unlike the
                              // generic "Download PDF"/"Download CSV" labels for the other two
  })
};
```

`options.troopName` is auto-injected by `server.js` from settings before `generate()` is called, unless already provided. Reports should fall back to a generic label (e.g. "BSA Troop") if it's empty, never a specific real troop name.

The server auto-discovers all `.js` files in `reports/`. Adding a new report = drop a file there and restart.

---

## Data Refresh & Caching Architecture

Per-report live-fetch ("Fetch & Generate" / "Partial fetch") was removed in favor of a single dashboard-level refresh, so every report reflects the same moment in time instead of whichever CSV happened to get pulled most recently:

- **Refresh Data** button (top of dashboard) hits `POST /api/cache/pull-all`, which loops every recipe in `twh/downloads.js`'s `RECIPES` and calls `cache.recordPull()` for each. A failure on one recipe doesn't stop the others - the response reports per-recipe success/failure.
- **`cache.recordPull(cacheKey, path)`** (in `cache.js`) does what `cache.store()` always did (update the "latest copy" used by reports) *plus* archives a dated copy under `history/<YYYY-MM-DD>/<cacheKey>.csv` and bumps a single global last-pull timestamp (`pull-manifest.json`). This is deliberately **not** what manual uploads call - `store()` alone still handles those, so an ad-hoc upload doesn't masquerade as a troop-wide snapshot-in-time or pollute the history archive. The history archive isn't consumed by any report yet - it's laid down now so a future "progress over time" report has data to work with.
- **Each report card's "Generate from Cache" button** (`POST /api/reports/:id/generate-from-cache`) builds every input straight from the cache, no TroopWebHost traffic at all. It 400s if any required input's cache entry is missing or stale (`cache.isFresh()`), telling the user to Refresh Data.
- **Manual upload** (`POST /api/reports/:id/generate`) still exists as the fallback with no TWH session needed at all. As of this refactor it also falls back per-input to whatever's cached if a given slot wasn't re-uploaded this time - overriding one input (e.g. a fresher roster) no longer forces re-uploading every other required file too.
- **Non-TWH sources** (e.g. my.scouting.org exports, which TroopWebHost can't provide) set `cacheKey` on their manifest input *without* a `twhReport`. `collectManualSources()` in `server.js` scans every report's manifest, dedupes by `cacheKey`, and the dashboard renders one upload slot per source at the top of the page (`/api/manual-sources`, `POST /api/cache/manual-upload`) instead of burying it in whichever report card happens to use it - see `reconciliation.js`'s my.scouting input for the pattern.
- **The `/api/reports` endpoint whitelists which manifest input/option fields reach the browser** (`server.js`'s `inputs:`/`options:` mapping blocks) - adding a new per-input property (like `accept`) does nothing until it's added there too, since the frontend never sees fields the server doesn't forward.

---

## Slide-Deck Reports (PPTX or PDF)

`advancement.js` and `health.js` are built as slide decks via `shared/slide-deck.js`, which lets each report describe its slides **once** and render either format from the identical layout:

```js
const { SlideDeck } = require("../shared/slide-deck");
const deck = new SlideDeck();          // mirrors pptxgenjs's own API - addSlide/addShape/addText,
deck.title = "...";                    // shapes via deck.shapes.RECTANGLE / ROUNDED_RECTANGLE,
const slide = deck.addSlide();         // all coordinates in inches, same as pptxgenjs
slide.background = { color: "2A3A1F" };
slide.addShape(deck.shapes.RECTANGLE, { x, y, w, h, fill: { color }, line: { type: "none" } });
slide.addText("...", { x, y, w, h, fontSize, bold, color, fontFace, align, valign, margin: 0 });

await deck.writePptx(filePath);        // -> pptxgenjs
await deck.writePdf(filePath);         // -> pdfkit, landscape, same 10in x 5.625in page as the slide
```

This is why existing slide-builder functions barely changed when this was introduced: they already called `pres.addSlide()` / `pres.shapes.X` / `slide.addShape()` / `slide.addText()`, and `SlideDeck` mirrors that surface exactly, so only the construction site (`new SlideDeck()` instead of `new pptxgen()`) and the final write step needed to change.

Both reports expose an `outputFormat` manifest option (`radio`, choices `"pptx"`/`"pdf"`, default `"pdf"`) and branch in `generate()`:
```js
const outputFormat = options.outputFormat === "pptx" ? "pptx" : "pdf";
if (outputFormat === "pdf") await deck.writePdf(filePath); else await deck.writePptx(filePath);
```

**Why the PDF looks exactly like the PPTX:** the PDF page is created at the *same physical size* as the pptxgenjs `LAYOUT_16x9` slide (10in x 5.625in), so every x/y/w/h/fontSize position carries over as a direct inches-to-points multiplication with no scaling factor - both formats are driven by the literal same layout calls, not two independently-maintained renderers.

**Known gotcha already hit and fixed:** pdfkit treats `.text()` as flowing document content by default - if no explicit `height` option is given, it silently calls its own `addPage()` once its internal y-cursor crosses the page's bottom margin, corrupting a fixed-canvas slide layout (this showed up as extra near-blank pages breaking the patrol-progress grids in `advancement.js`, one per slide whose content ran close to the bottom). `slide-deck.js`'s `drawText()` always passes a large explicit `height` to sidestep this - if you touch that function, don't drop it.

**Fonts:** "Arial Black"/"Calibri" (used throughout both reports) aren't PDF-standard fonts. `shared/pdf-fonts.js` resolves real TTFs directly from the OS's own installed fonts (`C:\Windows\Fonts` on Windows) at render time and embeds them - these are never bundled/committed, since Arial and Calibri are proprietary and the repo is public. "Arial Black" specifically maps to bold Arial (`arialbd.ttf`), since Arial Black itself isn't reliably present outside a full Office install. Falls back to pdfkit's built-in core Helvetica family (always present, never fails) if a font file isn't found - relevant mainly on Mac, where Calibri usually isn't installed by default (Mac PDF output will look close but not exact).

**Packaging gotchas found and fixed when this shipped in a real build (v0.9.4):**
- pkg's bundled Node 18 ships "small-icu" (no legacy 8-bit codecs). fontkit (a pdfkit dependency) does `new TextDecoder('ascii')` at module load time - and per the WHATWG Encoding Standard, the `"ascii"` label decodes via the **windows-1252** codec, which throws `ERR_ENCODING_NOT_SUPPORTED` under small-icu. Since `reports/health.js`/`reports/advancement.js` (and therefore pdfkit) are loaded eagerly by `server.js`'s report auto-discovery, this crashed the *entire packaged app* at startup, not just PDF generation. Fixed the same way as the `crypto` shim below: `shared/pkg-polyfills.js`'s `installTextDecoderPolyfill()`, wired in from `server.js`'s `process.pkg` block, patches in a hand-written windows-1252 decoder for exactly the legacy label set that aliases to it, before fontkit ever loads.
- pdfkit's own bundled standard-font metrics (`node_modules/pdfkit/js/data/*.afm`, used whenever `PDFDocument` inits its default Helvetica font) aren't picked up by pkg's static analysis - same category of gotcha as `playwright-core/browsers.json` below. Fixed by adding `"node_modules/pdfkit/js/data/**/*"` to `pkg.assets` in `package.json` (the semantically-correct field for non-JS data files, vs. `pkg.scripts` for JS).

Both were caught and fixed via the documented Phase-0-style verification process below (silent-installed the real `.exe` and generated both a PPTX and a PDF through the actual packaged dashboard) - don't skip that step after touching anything font- or pdfkit-related.

---

## Vehicle Occupant List: Parsing a PDF as Input (Hard-Won Knowledge)

`reports/vehicle-occupants.js` is the only report that takes a PDF as input rather than a CSV (a TroopWebHost "Calendar" event export: page 1 is a driver/vehicle table, the following pages are the full attendee roster grouped Scout/Adult). `shared/pdf-text.js` wraps `pdfjs-dist` directly (ESM-only, loaded via dynamic `import()` from CJS - no CJS build exists) rather than a higher-level text-extraction wrapper, because of this:

- **The driver table has no ruling lines**, so there's nothing marking where one column ends and the next begins once the PDF is flattened to linear text - `Total Seats`, `Vehicle`, and `Comment` run together with no delimiter (e.g. a blank Vehicle cell means the Comment text starts where Vehicle would have). The only reliable way to parse it is per-glyph x/y position (`getPageItems`), bucketing items into columns by x-range and into rows by clustering around each `"Lastname,"` anchor in the Driver column.
- **Column boundaries are calibrated from real x-coordinates in actual exports**, not from the header labels' own x-position - body text is left-anchored well left of where its column header sits (e.g. the Vehicle column's header is at x≈471 but its body text starts at x≈427). The constants live in `DRIVER_COLS` in `reports/vehicle-occupants.js`. If TroopWebHost ever changes this export's layout, these will need recalibrating the same way `twh/downloads.js`'s Menu_Item_IDs did - verified against two independent real exports before shipping, not just one.
- **The attendee roster (pages 2+) doesn't need position-based parsing** - it's simpler, so linear text + a regex per name row is enough (`Lastname, Firstname [M.] Age? (Yes|No)`). One thing that did bite: when a row's Additional Guests/Telephone cell is blank, the next cell's text glues directly onto "Yes"/"No" with no space (e.g. `"NoDiet:"`), so the regex boundary after Yes/No can't be a strict `\b` word break - it has to be "not immediately followed by a lowercase letter" instead.
- **Seat-assignment rules** (confirmed with the user, not inferred): distribute attendees into open seats in plain roster order, no patrol/family grouping. Only vehicles whose direction is `"To"` or `"Both"` receive passengers (a `"From"`-only vehicle still gets its own occupant block, just with zero assigned riders, since it isn't the one driving anyone to the park). The state park's "Adults(13+)" bracket is an age cutoff, not a BSA membership category - Scouts 13+ count as adults for occupancy purposes; only the roster's own "Adult" section is exempted from needing an actual age (some adult rows have none). Driver free-text comments (e.g. "5 total seats...matt and i will be taking 2") are deliberately never parsed - too unreliable to safely auto-interpret - so seat math always uses the vehicle's full `Total Seats` minus one for the driver. Any attendee who doesn't fit is surfaced in a "Needs a Ride" section rather than silently dropped.
- This report's `accept: ".pdf"` manifest field is why it needed adding to the `/api/reports` whitelist in the first place - see "Data Refresh & Caching Architecture" above.

---

## OA Eligible Scouts: OALM Import Template (Hard-Won Knowledge)

`reports/oa-eligible.js`'s **OALM Import** output is a filled-in copy of the user's own **OA_Election_Eligible_Youth_Import_Template.xlsx** (the official BSA/lodge OALMS import file), not something built from scratch - the user's requirement was "do not alter the template, all headers must remain," so `buildOALMWorkbook()` opens the *actual uploaded template* with `xlsx` (the same SheetJS dependency added for the Treasurer Report's Account Balances export - see that section for why it's installed from `cdn.sheetjs.com` rather than npm), reads its real header row off the "Data" sheet, wipes only the data rows (row 1's headers, the "Field Descriptions" reference sheet, column widths - everything else - pass through completely untouched), and writes Scout data back into cells addressed by matching each of *its own* header strings against `scoutTemplateFields()`. Verified against one real template: column widths, the second sheet, and the header row all come back byte-identical to the original after round-tripping a real roster through it, and the data range (`!ref`) is recomputed to the new row count.

- **The template's "Data" sheet is found by name** (`workbook.SheetNames.includes("Data")`), and its per-field header row read dynamically rather than hardcoded to a column position - `TEMPLATE_HEADERS` in `oa-eligible.js` is the same 20-name list observed in the one real template this was built against, used only as a *fallback* (for the PDF, when no template was uploaded) and for `scoutTemplateFields()`'s mapping keys, never as the thing actually written into the .xlsx - the real file's own header row governs that. If a lodge/council template ever adds a column, it comes through blank rather than breaking; if one gets renamed, `TEMPLATE_HEADERS`/`scoutTemplateFields()` need updating to match, same caveat as `DRIVER_COLS` above.
- **The template file is never bundled with the app** - same reasoning as `pdf-fonts.js` resolving Arial/Calibri from the OS instead of shipping TTFs: this repo is public, and rather than resolve the licensing/staleness question, the user provides their own copy from their council's OALMS. It still has `cacheKey: "oalmTemplate"` (no `twhReport`) so it's cached and doesn't need re-uploading on every generation - a plain manual upload with no cacheKey was the very first version and caused real friction, forcing a fresh upload every single time. But unlike `reconciliation.js`'s my.scouting input (which shares the same "no TWH auto-download" pattern), this one is **not** in the dashboard-wide manual-sources panel - it's scoped to `oa-eligible.js`'s own card via `globalUpload: false` on the input (checked in `collectManualSources()`), since only this one report uses it and the user didn't want it cluttering the top of the dashboard. Upload it once through the report's own manual-upload section and `cache.store()` (called from the same generic per-input caching logic every manual upload already goes through) remembers it from then on, including through **Generate from Cache** - it's `required: false` so the report still works without it at all (HTML view and PDF both have fallback columns), and `generate()` throws a clear error only if `downloadOalm` is checked and nothing's cached yet.
- **`globalUpload: false` is a new, narrowly-scoped manifest flag** - only `collectManualSources()` checks it, and only this one input sets it. It exists specifically to decouple "this input should be cached across generations" from "this input needs its own slot at the top of every dashboard" - a report-specific cacheable input shouldn't have to choose between re-upload friction and appearing somewhere unrelated reports' users would see it.
- **Found and fixed a real bug in that global upload slot while wiring this up**: `public/app.js`'s `renderManualSources()` hardcoded `accept=".csv"` on the file input *and* a `file.name.endsWith(".csv")` check in `uploadFile()` - inherited from when my.scouting.org's roster was the only thing that ever used this panel. An `.xlsx` (or the Treasurer Report's `.xls` Account Balances) upload there would silently do nothing at all, no error shown, which is exactly the symptom that surfaced when a user tried to upload the OALM template through it. Fixed by having `collectManualSources()` forward each source's own `accept` field (it already existed on `resolveCacheKey`-eligible inputs, it just wasn't being read here) and `renderManualSources()` use it instead of a hardcoded extension - a wrong-type upload now shows "Please select a .xlsx file" instead of silently doing nothing.
- **"Scouting Member ID" and "Date Of Birth" need real Excel cell types**, not strings - `TEMPLATE_NUMBER_FIELDS`/`TEMPLATE_DATE_FIELDS` gate `buildOALMWorkbook()` into writing `{t:"n", v:...}` and `{t:"d", v:..., z:"m/d/yy"}` respectively (matching the template's own example row's cell types exactly), everything else as plain strings. Writing a Date as a plain string would still *look* right when opened in Excel but silently fail OALMS's own date-format validation on import.
- **Both the on-screen HTML view and the mimic-PDF now render all ~20 template columns** (`buildHTML()` and `buildTemplatePDF()` both take a `headers` array computed once in `generate()` - the real uploaded template's own header row when available, else the `TEMPLATE_HEADERS` fallback), rather than the HTML keeping its own separate simplified summary. The HTML table is wrapped in a `.table-scroll { overflow-x: auto }` div with `white-space: nowrap` cells - a browser can just scroll sideways, unlike the PDF, which has no such affordance and instead renders on a landscape **Tabloid-size** page (17in × 11in, wider than Letter) with `table-layout:fixed` + `text-overflow:ellipsis` to keep long values from blowing out the columns; verified with a real 36-Scout roster that the PDF still fits on a single page.
- **"Scout Email Address" is deliberately always left blank**, and "Parent Email Address" reads from the same `Email`/`Email #2` roster fields this report already used for `parentEmail` before the template existed (see the "no dedicated parent field" note in `loadEligibleScouts()`) - TWH's roster export has no field that reliably distinguishes a Scout's own email from a parent's, and guessing wrong on an official OA import is worse than leaving one field blank. "Scout Mobile Phone Number" and "Home Phone Number" map directly from the roster's own `Cell Phone`/`Home Phone` columns (a more literal reading, since those are per-Scout-row fields rather than shared parent-contact fields like Emergency Contact). Revisit this mapping if a troop's real-world data entry convention turns out to differ.
- **Phone numbers get normalized** (`normalizePhone()`: strip non-digits, drop a leading "1" if the result is 11 digits) since the template only accepts 10-digit or dashed-10-digit format and TWH data isn't consistently formatted - but this is deliberately conservative: an 11-digit number that *doesn't* start with "1" is left as-is rather than guessed at, since that pattern usually means a genuine data-entry typo in the source roster (found one for real: `"2110-243-5108"`, almost certainly meant `"210-243-5108"` given the family's other numbers share the `210` area code) rather than something this code should try to silently "fix."
- **Palm ranks map to plain "Eagle"** for the template's "Rank / Award" field (`templateRank()`) - the template's accepted value list is fixed (`First Class, Star, Life, Eagle`, plus Venturing/Sea Scout awards this Scouts-BSA-troop-scoped tool never produces), and "Eagle Palm" etc. aren't among them.
- **`server.js`'s `generateAndStream()` needed a third labeled-download slot** to support this cleanly - it previously only recognized `result.pdfFileName` ("Download PDF") and `result.csvFileName` (hardcoded "Download CSV" label) for `outputType: "html"` reports. Added `result.oalmFileName` → "Download OALM Import (.xlsx)" rather than reusing the generic `csvFileName` slot, which would have mislabeled the download. `public/app.js`'s result rendering was already generic over the `downloads` array, so no frontend change was needed beyond that.

---

## Advancement Report: Scout Activity & Scouts Needing Attention

`advancement.js` carries two optional/always-on sections beyond its core patrol-by-patrol requirements breakdown, both appended at the end of the deck after the patrol slides:

- **Scout Activity** (optional - needs the `rankStatus` input, a Rank Requirements Status CSV, `twhReport: "rankRequirementsStatus"`). Skipped entirely if not provided, so manual-upload users and a failed auto-fetch both degrade gracefully. Where the core report tracks *uncompleted* requirements, this tracks the most recent `Date Earned` across *every* requirement row per Scout (`readLastActivityDates`) - a signal for "has this Scout done anything toward advancement lately," independent of whether they've completed a whole rank. Flags Scouts (Scout through First Class, plus not-yet-ranked) with no sign-off in 90/180/365 days (`CONFIG.activityThresholds`), cumulative (a 365+ day Scout also counts in the 180+ and 90+ buckets). `"1/1/1900"` is TroopWebHost's null-date sentinel for a blank field in this export, not a real signoff - skipped in `readLastActivityDates` same as a blank date.
- **Scouts Needing Attention** (always available - only needs the roster CSV, already required). Ported from the Troop Health Report (`reports/health.js` has the same slide, kept there too since Health can run standalone). A coarser, whole-rank-only signal than Scout Activity above: flags by roster `Rank Date` (or `Date Joined Unit` for not-yet-ranked Scouts) crossing `CONFIG.recentLowerRankDays` (90, for Unranked through First Class) or `CONFIG.recentUpperRankDays` (180, for Star/Life) with no rank change. Eagle and Palms are excluded (nothing to advance to). Each Scout is judged once, against the cutoff for their own rank tier, so the summary slide's total-flagged badge always agrees with the detail slide's row count - don't let the two drift when editing either.

Both PPTX/PDF slide-deck reports (`advancement.js`, `health.js`) now default their `outputFormat` option to `"pdf"` (previously `"pptx"`) - PDF opens without PowerPoint/Keynote installed, which is the more common case for the target audience.

---

## Treasurer Report: Double-Entry Ledger and the Sankey Diagram

`reports/treasurer.js` reads a TroopWebHost "Export All Transactions to Excel" export - a double-entry ledger, not a simple list of line items. Every row debits one side and credits another, across three kinds of "account": real **Troop Accounts** (Chase Checking/Paypal/Cash - actual bank money), **Persons** (per-family/member sub-account balances, e.g. "(Main)", "(Summer Camp)", "(Seabase)"), and **Funds** (budget categories like Campouts or Summer Camp), often tied to an **Event**. This was reverse-engineered field-by-field from a real export (see `reports/treasurer.js`'s `REAL_CASH_IN`/`REAL_CASH_OUT`/`MEMBER_CHARGES`/`MEMBER_PAID_EXPENSES` groupings) - most transaction types never touch a Troop Account at all, they just move balances between Persons and Funds, so "how is money flowing" is really two separate questions, each with its own Sankey diagram and dashboard section:

- **Real Cash Flow** - money that actually entered/left the bank. Only two transaction types debit/credit a Troop Account (`Deposit To Member Account`/`PayPal Deposit to Member Account` for money in, `Troop Expense Paid From Troop Account[ For Event]` for money out). The Sankey's third column deliberately includes a "Held / Not Yet Spent" node (deposits minus real expenses, per account) rather than only showing spending - most of a troop's bank balance at any moment is money already earmarked to specific families (e.g. summer camp deposits), not the troop's own money to spend, and hiding that would make the diagram misleading.
- **Money Charged to Families** - `Charge Member Account`, `Charge Troop Member Account For Event`, and `Transfer from Member Account to Fund` all debit a Person and credit a Fund/Event. This is committed/earmarked money, not necessarily money the troop has spent yet (e.g. a campout registration fee collected weeks before the campout's own expenses are paid).
- **Outstanding Reimbursements** (a table, not a diagram) - `Troop Expense Paid By Troop Member[ For Event]` debits a Fund but credits a *Person*, not a Troop Account, since the member paid out of pocket and is owed back. The export gives no way to tell which of these have already been reimbursed in cash (a reimbursement wouldn't necessarily reference the original expense row), so this total is a ceiling, not a live balance - noted in the report's own footnote rather than silently presented as exact.
- **Negative Account Balances** (top 10, most negative first) is the mirror image of Outstanding Reimbursements above: money a family still owes the troop rather than money the troop owes them. This replaced an earlier "Member-to-Member Transfers" top-10 table (dropped rather than kept alongside it - a Person-to-Person flow diagram was ruled out for the same too-many-nodes reason a Sankey wasn't used here: 100+ distinct Persons in a real export).
  - **This section is deliberately not computed from the transactions ledger**, unlike everything else in this report. A first version summed `creditPerson`/`debitPerson` across the transactions export the same way the rest of the report works, and it was wrong: an account whose positive balance came from deposits *before* the export's own date window (money from a prior fiscal year, say) showed as falsely negative the moment a later transaction merely drew it down - caught via a real case where a Scout's account showed -$3,122.54 from a single `Transfer from Member Account to Fund` "forfeited monies" row, when his true balance was $0. That transaction type is TWH's own mechanism for zeroing out a departing member's account, so it should never itself create the appearance of a negative balance - the negative was purely an artifact of the export not containing that account's earlier history.
  - The fix: a second TroopWebHost export, **"Account Balances"** (`twhReport: "accountBalances"`, Menu_Item_ID `46058`, manifest input key `balances`, optional/`accept: ".xls"`) - a genuine point-in-time snapshot of TWH's own already-computed current balances, not something derived from a partial transaction history. `loadAccountBalances()` in `reports/treasurer.js` reads it and `computeNegativeBalances()` just filters/sorts/slices - no ledger math involved at all. If this input isn't provided, the section shows an upload prompt rather than silently falling back to the ledger method that's known to be wrong.
  - **This snapshot is always "as of right now" - it has no way to answer "as of a past date."** So it's only shown when the Time Period filter's end date actually reaches today (open-ended, or an explicit end of today or later) - `generate()`'s `filterEndsInPast` check. If the user scopes the report to a bygone window (e.g. last fiscal year), the section is skipped with an explanation rather than silently pairing today's live balances with transaction data from that past window, which would look like one coherent as-of-date but wouldn't be. This check is independent of whether a balances file was even uploaded - `data.balancesOutOfScope` is checked before `data.negativeBalances === null` in `buildHTML`, so the two empty states ("wrong time period" vs "no file yet") never get confused with each other.
  - **This export is a genuine multi-tab legacy `.xls` (BIFF8 binary, confirmed via `file`)** - unlike the transactions export (also named "...to Excel" by TWH but actually a plain CSV), this one needed a real parser: the `xlsx` (SheetJS) package, installed from `https://cdn.sheetjs.com/xlsx-<version>/xlsx-<version>.tgz` rather than the npm registry - the npm-published `xlsx` package is frozen at 0.18.5 with known unpatched vulnerabilities (SheetJS moved distribution off the npm registry after that version); the CDN tarball URL is pinned to an exact version in `package.json`, not a floating `-latest` alias, the same "always pin exact version" reasoning as everything else in this section. Untested under `pkg` packaging (unlike pdfkit/playwright, `xlsx` hasn't been through a packaged-build verification pass yet) - if a packaged build ever throws a module-resolution error touching `xlsx`, start there.
  - **The per-member balance sheet is found by header content** (columns named `Primary Subaccounts`/`Reserve Subaccounts`), not by hardcoding a sheet name/position - the real export has 4 tabs generically named "Sheet 1"..."Sheet 4" by TWH, and tab name/order isn't a contract TWH promises to keep any more than column x-coordinates were in the vehicle-occupants PDF. Only verified against one real export so far (unlike `DRIVER_COLS`'s two) - recalibrate the header-content check if TWH ever changes this report's layout. That sheet is one row per Person's *combined* balance across every subaccount (a "(Main)" + "(Summer Camp)" pair collapses into one row), unlike the transactions export's per-subaccount Person field - so this section's "Account" names don't carry a `"(Main)"`-style suffix the way other sections' Person names do.

**Sankey diagrams are hand-rolled inline SVG** (`sankeySVG()`) - no charting library elsewhere in this app, and adding one for a single report didn't seem worth it. Two gotchas hit and fixed while building it, worth knowing before touching this function again:
- **Composite grouping keys must not be built by string-joining two values with a space and splitting on it later** - several of the values being joined (`"Chase Checking"`) contain spaces of their own, which silently corrupts the split. Fixed by `groupSum2()`/`flowsFromGroupSum2()`, which keep the two grouping levels as real nested object keys instead of a delimited string.
- **The vertical gap between stacked nodes must be reserved *before* computing the $-per-pixel scale**, not added on top of it - otherwise a column with many nodes (more cumulative gap height) silently overflows the SVG's declared height and its later nodes/labels get clipped by the viewport with no visible error. `sankeySVG()` computes `reservedGapHeight` from the column with the most nodes and subtracts it from the available height before dividing by the grand total. A `minNodeH` (3px) floor keeps even tiny slices (a $40 line item in an $11k diagram) visible rather than vanishing to sub-pixel height; labels are still elided below an 8px threshold to avoid overlapping text, truncated with an ellipsis if they'd overflow their column's margin, and carry a `<title>` tooltip with the untruncated text.

Both diagrams are constructed so every column sums to the same grand total (real money/value conservation, not three independently-scaled bar charts wearing a Sankey costume) - if you add a new flow category, make sure whatever you add to one column's total, you also account for on every other column, or the diagram will silently stop balancing.

**Real Cash Flow (Excluding Camping)** is a second copy of the Real Cash Flow section, right after it, with spending tagged to `CAMPING_FUNDS` (`["Campouts", "Summer Camp", "High Adventure"]`, exact Fund-name match - deliberately not a `"camp"` substring match, since that would also catch "Camping Equipment," which the user didn't ask to exclude) filtered out before the same analysis runs. Both sections are driven by one shared `buildCashFlowAnalysis(cashIn, cashOut)` function so they can't drift apart in layout - the only difference between the two calls is which rows are in `cashOut`. **Deposits are deliberately left unfiltered in both** - this export has no way to tell whether a given deposit was "for" camping (deposits only ever credit a Person, never a Fund), so the excluded-camping section's "Held / Not Yet Spent" bucket is honestly larger than a true "non-camping-only" balance would be: it also contains money already spent on camping. This is called out directly in the section's own footnote rather than presented as a clean number - don't remove that caveat if you touch this section.

It started manual-upload-only, then got a `twhReport: "transactions"` recipe (Menu_Item_ID `56896`) once the user found it, so it now pulls automatically via Refresh Data / `generate-from-cache` like every other report - the manual-upload card stays as the fallback path, same as always. Both the "real cash flow" and "full ledger" views were kept side by side rather than picking one, to see which turns out more useful in practice.

**Time Period filter:** a `dateRange` manifest option (`type: "daterange"`) lets the user scope the report to a `{start, end}` window (either half optional; both blank = all time, the original behavior). The frontend defaults the picker to "most recent August 1st through today" (`public/app.js`'s `previousAugustFirst()`) rather than leaving it blank - an approximation of the troop's fiscal year to date (TroopWebHost's own exports label fiscal years this way, e.g. "FY 25-26"), computed client-side off the browser's own clock each time the card renders, not a static manifest `default`. This is the first report to need an option value that isn't a plain string/bool, which exposed a real bug in the shared manual-upload plumbing: `public/app.js`'s manual-upload handler serializes every option into `FormData` with a flat `formData.append(key, value)`, which silently stringifies an object to the literal text `"[object Object]"`. Fixed by JSON-encoding object-valued options on the way out and decoding them back in `server.js`'s `/api/reports/:id/generate` route, gated on `opt.type === "daterange"` specifically - not a generic "try to JSON.parse every option" fix, since that would risk changing behavior for every other report's plain string/checkbox options that happen to look JSON-parseable (e.g. `"true"`). The `generate-from-cache` route didn't need this fix - it already sends the whole options object as one JSON body. Native `<input type="date">` always emits ISO `YYYY-MM-DD` regardless of locale, which is why `treasurer.js` has its own `parseISODate()` separate from `shared/dates.js`'s `parseDate()` (that one expects TWH's `MM/DD/YYYY` export format) - both construct `Date` objects the same way (local-time midnight) so they compare cleanly against each other.

---

## Campout Packet (Standalone Feature, Not a Report)

The parent info sheet + packing list for a campout. Like the workbook generator it lives outside the report manifest system (its inputs are a form, not CSVs): page `public/campouts.html` (+ `.css`/`.js`), API `routes/campouts.js` mounted at `/api/campouts`, logic in `lib/campout/`. Dashboard card is a `links` entry under "Activities". Run its tests with `npm run test:campout`.

**Flow:** pick one of the next 3 events of type "Campout" from TroopWebHost (or type one in by hand) -> the form prefills -> the leader adds campsites/drive time -> Word doc download (`render-docx.js`) and a "Copy for TroopWebHost" block (`render-html.js`, everything except the packing list, as rich HTML - TWH's description field is HTML/CKEditor). The leader edits in Word/Docs and exports the PDF themselves; the tool makes no PDF.

**Saving to Google Drive = saving into a synced folder (`save.js`).** "Save to folder" writes the .docx into `settings.campout.saveFolder`, which the leader points at their Google Drive for desktop folder; Drive syncs it. This is deliberate: a signed-in browser is NOT enough for an app to upload to Drive (the Drive API needs a Google Cloud project, an OAuth client and a consent flow, and the narrow `drive.file` scope can't write into a folder the app didn't create without the Google Picker). If direct upload is ever wanted, that setup is what it would take. **An existing file is never overwritten** (the leader often edits the doc in Drive afterward); a clash gets ` (2)`, ` (3)`. File names are sanitized so a crafted name can't leave the folder. `findDriveFolders()` suggests likely Drive locations on Windows (`X:\My Drive`, home dirs) and macOS (`~/Library/CloudStorage/GoogleDrive-*/My Drive`). "Download Word doc" is still there.

**One model, two renderers.** `packet.js`'s `buildPacket()` is pure (no network, no clock - pass `now`) and returns `{meta, summary, cancellation, details, schedule, packing, warnings}`. Both renderers read that, so they can't disagree. Missing info is flagged (`warnings`, "TBD") and never invented.

**Activities, not templates.** `activities.js` is a catalog (water sports, backpacking, cycling, ...) where each activity contributes gear, a Saturday-schedule bullet, and Details sentences, all worded from the troop's own past packing lists. `guessActivities(eventName, library)` pre-ticks them from keywords; the user ticks/unticks. Events that fit nothing get the generic base list. `packing.js` de-duplicates every item by normalized key across the whole list, and adds cold/hot-weather items from the typical temperatures.

**The packing list is data the leader edits (`library.js`, page `public/packing.html` at `/campouts/packing`).** `activities.js` and `packing.js` hold only the DEFAULTS (base list, activities, weather rules). The leader's edits live in `campout-packing.json` (gitignored, next to `settings.json`) and `resolveLibrary(overrides)` merges them over the defaults into the `library` that `buildPacket`/`buildPacking` receive; the routes read the file fresh per request so an edit applies to the very next packet. The editor covers three things: the base sections (incl. the "every campout" sun/bug list), every activity (name, extra event-name keywords, Saturday bullets, Details sentences, outing bullets, default food, own section title, gear, extra clothing/equipment/optional, base items to leave out, swaps `old => new`, footer) plus brand-new custom activities (`custom-<slug>` ids), and the weather rules (thresholds and item lists). Editing convention: one item per line, a line starting with `-` is a sub-bullet. **Saving a list REPLACES that list's default wholesale** (simple, predictable; "Reset" drops the override) - so a customized list does not pick up later improvements to the built-in one; the page says so. Limits: 300 lines per list, 600 chars per line.

**Clothing scales with the number of nights.** Item text may use `{n}` (nights, never less than 2) and `{nights}` (actual nights). The base list uses `Socks x{n}`, `T-shirt x{n}`, `Underwear ({n} pair)`, so a Thu-Sun campout says x3; a normal weekend is unchanged (x2). Works in the leader's own items too. `buildPacket` computes nights from the dates and records it in `meta.nights`. `schedule.js` does Fri-Sat-Sun, longer events (middle-day pattern repeated), and single-day trips; the Sunday worship line only appears if the last day really is a Sunday.

**TroopWebHost reading (`lib/campout/twh.js`) - hard-won facts:**
- Three pages, all reachable by direct URL with the login session: list `FormList.aspx?Menu_Item_ID=45931&Stack=0` (table `#sortablegrid412`; columns Event Type / Event / Location / Departing From / Start / End; event link's onclick carries `ID=`), event detail `FormDetail.aspx?...&Form_ID=259&ID=<id>&Stack=2`, location detail `...&Form_ID=180&ID=<locationId>&Stack=3` (the Map field is a `"lat, lon"` string - that's where coordinates come from; no geocoding needed). Dates look like `09/25/26 7:30 PM`. The "Departing From" column is empty for every event, so the meeting place is a setting, not TWH data.
- Extractors run in the browser via `page.evaluate` and are self-contained functions; everything else is plain Node. Rows are matched by header/label text, not position.
- **PRIVACY: the event detail page also lists every attendee with balances, medical status and comments.** The extractor only reads labelled rows that appear BEFORE the first `table.sortable` grid, so attendee data is excluded by construction (a test with fake attendees asserts nothing leaks). Never save page HTML from event pages: `twh/downloads.js`'s `captureDiagnostics` writes the whole page to a temp dir and must not be used here. Nothing from these pages is cached to disk.
- All TWH navigation goes through a lock (`withLock`) because the session has one shared browser page (also used by Refresh Data).
- Fixtures in `test/fixtures/campout/` copy the real pages' structure with invented data.

**Weather (`weather.js`):** packets go out weeks ahead, so this reports typical highs/lows and rain frequency for the event dates over the last 10 years from Open-Meteo's free archive (no key; CC BY 4.0, hence the attribution in the text), plus a live-forecast link from the coordinates (`forecast.weather.gov/MapClick.php?lat=&lon=`). The "As of" date is stamped at generation time. A failed lookup still returns the forecast link.

**Places are Google Maps links, not latitude/longitude.** The meeting place (in settings) and the campsite are pasted as Google Maps links (Share -> Copy link); plain "lat, lon" also works. `maps.js` reads coordinates out of long links (preferring the `!3d..!4d..` place pin over the `@` view center) and follows short `maps.app.goo.gl` links server-side via `POST /api/campouts/resolve-link`. SECURITY: only Google hosts are ever fetched, and a redirect to a non-Google host is refused, so a pasted link can't make the server request arbitrary sites. Settings save the pasted link (`musterMapUrl`) plus the coordinates derived from it (`musterLat`/`musterLon`); TWH's map pin is shown in the campsite box as a Google link. Preview shows the whole packet including the packing list; "Copy for TroopWebHost" copies only the non-packing part.

**Drive time / ETA:** filled in automatically, overridable. `routing.js` asks the free OSRM public routing service (OpenStreetMap data, no key) for the driving time from the meeting place to the campsite (only those two public coordinates are sent), rounded up to 5 min. Google's own route times are NOT an option: they need a paid keyed API, and scraping Maps breaks Google's terms and the page's structure. It is a free-flow estimate with no live traffic. Checked against the ETAs in the troop's past packets (depart 6:30 PM): within ~15 min for six of eight parks, and a little long (safe side) on the 3+ hour coastal trips. The page never overwrites a number the leader typed or one remembered for that park - only an empty box or an earlier automatic estimate (`state.driveAuto`) - and the Estimate button forces a recalculation. The Google directions link (meeting place -> campsite, from the resolved coordinates) stays next to the box so the leader can sanity-check it. ETA = depart time + drive time, rounded up to 15 min, overridable. Drive time and park warnings are remembered per park in `campout-venues.json` (keyed by TWH location id, else a slug of the name) next to `settings.json`.

**Tests never touch real local data.** `test/campout.test.js` sets `TROOP_TOOLS_DATA_DIR` to a temp dir before loading anything; `settings.getDataDir()` honors it, so settings, park notes and the leader's packing edits go to the temp dir. Any script or test that exercises the routes must do the same - the routes write to the real data dir otherwise.

**Troop-specific values live in settings, not the repo:** `settings.campout` (meeting place text/short name/Google Maps link, muster/depart/quiet times, group-chat name, dress code, cancellation wording). Defaults in `settings.js` are generic. `settings.json` and `campout-venues.json` are gitignored.

**Not built (deliberately):** PDF output and campsite-image upload (the leader exports the PDF after editing), and any AI drafting. If AI assist is ever added it should be an optional, off-by-default step for events that fit no activity, never part of the core path - the doc's value is that it is deterministic.

---

## Key Data Notes

### TroopWebHost Roster CSV

- Field `FIrst Name` has a typo (capital I) - this is how TWH exports it
- Dates are in `MM/DD/YY` format (2-digit year) - `parseDate()` handles this
- Adults: `Adult === "Y"`, Youth: `Adult === "N"`
- Inactive scouts are in patrols starting with `zinactive` - filter these out
- Alumni have empty `Patrol` field - filter these out
- `BSA ID` field matches `..memberid` in my.scouting exports

### my.scouting Roster CSV

- Has a 10-line header block before the actual data (district, council, org name, etc.)
- Troop name can be extracted from line matching `Organization Name: Troop 0123...`
- Field `..memberid` has leading dots due to the comment marker format
- `firstname` field contains legal first name + middle name combined (e.g. "Jiann Molly") - strip after first word for name comparison
- Youth are `positionname === "Youth Member"`, adults have various role names
- Rank names differ from TWH: "Eagle Scout" vs "Eagle", "Star Scout" vs "Star", etc.
- Palm ranks (Gold/Silver/Bronze Palm) should be treated as equivalent to Eagle

### Name Normalization

`normalizeName()` in `shared/name-normalize.js` strips middle initials and suffixes because the roster CSV has them but the requirements CSV doesn't. This was critical - without it, 17% of scouts were silently dropped from the advancement report.

---

## Color Palette (All Reports and UI Use These)

```
--od-green:       #3A4F2A   (primary green)
--od-green-dark:  #2A3A1F   (dark headers)
--od-green-light: #5C7A47   (hover states)
--tan:            #C7A975   (accent / stripe)
--tan-light:      #E8DCC0   (subtitle text)
--cub-blue:       #003F87   (secondary action)
--bg-page:        #FAF7F0   (warm cream background)
--text-dark:      #1C2340
--text-mid:       #4A5568
--text-light:     #FFFFFF
--border:         #D7CDB5
--row-alt:        #F0EBDC   (alternating table rows)
```

Rank colors (used in both PPTX and HTML):
- Scout: `#2E7D32`
- Tenderfoot: `#E65100`
- Second Class: `#1565C0`
- First Class: `#6A1B9A`
- Star: `#C0392B`
- Life: `#B8860B`
- Eagle: `#0B3D6B`

The app icon (`assets/icon.svg`) uses the same OD green/tan palette.

---

## UI Behavior

- **First-run setup wizard** (`setupComplete: false` in settings) walks new users through troop name and TWH subdomain before showing the dashboard. Menu_Item_IDs are no longer collected - they're hardcoded (see TroopWebHost Architecture above).
- **Settings modal** lets users revisit all of the above anytime.
- **Cards are collapsed by default** - click header to expand; accordion behavior (one open at a time)
- **Login persists the subdomain** in `localStorage` - shown read-only with a "Change" link
- **Remember Me** stores username + password in `localStorage` (user-opted-in, with warning)
- **Refresh Data** (top of dashboard) pulls every TroopWebHost recipe at once into the shared cache; each report card's **Generate from Cache** button then streams the result to the browser's download dialog with no further TWH traffic. Non-TWH sources (my.scouting) get their own upload slot next to Refresh Data. See "Data Refresh & Caching Architecture" above.
- **HTML output type** (merit-badges, patrol-balance, audit, reconciliation): server returns JSON with a `/view/` URL; frontend opens it in a new tab
- **Session timeout**: 30 minutes of inactivity closes the Playwright browser; user must log in again

---

## Things to Never Do

- **No em dashes** anywhere in user-facing text (UI, report output, README, release notes). Use plain hyphens instead.
- **No tar.gz** for packaging - always use `.zip` (npm distribution) or the Inno Setup `.exe` / `.dmg` (installer distribution)
- **No generated files** (PPTX, PDF, CSV, VCF, HTML) in the project directory or committed to git. `dist/` is gitignored; installer binaries are distributed via GitHub Releases only, never committed to the repo tree.
- **Credentials never written to disk** - TWH login credentials live in memory only
- **Don't break the manual upload fallback** - every report must work without TWH auto-fetch
- **No real troop-identifying data in source or docs** - no real troop numbers/names or subdomains as "defaults" or example values. The repo is public; use generic placeholders like "Troop 123 Anytown". (Menu_Item_IDs are the exception - they're stock TroopWebHost identifiers shared across every org, not troop-identifying, so they're fine to hardcode - see TroopWebHost Architecture above.)
- **No implied BSA affiliation** - this is an independent tool, not published or endorsed by BSA. Keep BSA references limited to actual domain terminology.

---

## Reports Summary

| Report | Manifest id | Output | TWH Recipe(s) | Manual Input |
|---|---|---|---|---|
| Advancement Report | `advancement` | PPTX or landscape PDF (choice, default PDF) | Roster + Requirements (+ optional Rank Requirements Status) | Roster + Requirements CSVs required, Rank Requirements Status CSV optional |
| Troop Health Report | `health` | PPTX or landscape PDF (choice, default PDF) | Roster | Roster CSV |
| Merit Badge Analysis | `merit-badges` | HTML (+ optional PDF/CSV) | Merit Badge History | CSV |
| Merit Badge Search | `merit-badge-search` | HTML (+ optional PDF/CSV) | Roster + Merit Badge History | Both CSVs |
| Patrol Visualizer | `patrol-balance` | HTML (+ optional PDF/CSV) | Roster | Roster CSV |
| OA Eligible Scouts | `oa-eligible` | HTML (+ optional PDF/OALM Import .xlsx) | Roster | Roster CSV required; OALM template optional, own global cached upload slot (required only for OALM Import) |
| Roster Audit | `roster-audit` | HTML | Roster | Roster CSV |
| Roster Reconciliation | `reconciliation` | HTML (+ optional PDF/CSV) | Roster | my.scouting CSV (own upload slot, no TWH recipe) |
| Troop Contacts Export | `contacts` | CSV or VCF | Roster | Roster CSV |
| Texas Parks Vehicle Occupant List | `vehicle-occupants` | HTML (+ optional PDF) | None | Calendar event PDF |
| Treasurer Report | `treasurer` | HTML (+ optional PDF/CSV) | All Transactions (+ optional Account Balances) | All Transactions CSV required, Account Balances XLS optional |

---

## Packaging & Distribution (Hard-Won Knowledge)

`npm run build:win` / `build:mac` run `scripts/build.js`, which compiles with `@yao-pkg/pkg`, copies `public/` next to the binary, downloads a Playwright Chromium into a `browsers/` folder next to the binary, then wraps it with Inno Setup (Windows) or `hdiutil` (Mac). All of this was built, broken, and fixed for real - these gotchas will bite again if touched carelessly:

- **`pkg` needs `.` + a `"bin"` field, not a direct file path.** `pkg server.js` compiles fine but **silently ignores the entire `"pkg"` config block** in package.json (no `scripts`/`assets` bundling at all, no warning). Only `pkg .` (which requires `"bin"` in package.json) reads that config. package.json has `"bin": "server.js"` for exactly this reason - don't remove it.
- **`playwright-core`'s `browsers.json` doesn't get auto-bundled.** It's required via a path pkg's static analysis can't follow. It's explicitly listed in `pkg.scripts` in package.json. If Playwright ever throws `Cannot find module '...browsers.json'` from a packaged build, this is why.
- **pkg's V8 snapshot breaks Node's lazy `globalThis.crypto` getter** on Node 18, throwing `TypeError: Invalid host defined options` the moment `playwright-core` loads. `server.js` shims it with `Object.defineProperty(globalThis, "crypto", ...)` before any playwright-touching code runs, gated on `process.pkg`. Don't remove this without re-testing a packaged build.
- **pkg's Node 18 has no full ICU, so `new TextDecoder('ascii')` throws** the moment fontkit (a pdfkit dependency) loads - crashing the whole app at startup, since reports are loaded eagerly. Fixed via `shared/pkg-polyfills.js`'s `installTextDecoderPolyfill()`, wired in next to the crypto shim above. See "Slide-Deck Reports" above for the full story.
- **pdfkit's own bundled font-metrics data (`node_modules/pdfkit/js/data/*.afm`) isn't auto-bundled either** - same shape of bug as the `browsers.json` one above. Listed in `pkg.assets` in package.json.
- **Inno Setup's `PrivilegesRequired`** is `lowest` (not `admin`) - this app installs per-user to avoid a UAC prompt, matching where `settings.js` writes (`%APPDATA%`/`~/Library/Application Support`, not a machine-wide location). The desktop shortcut uses `{autodesktop}` (not `{commondesktop}`) so it adapts correctly.
- **App icon**: `assets/icon.ico`/`icon.icns` are generated from `assets/icon.svg` (ImageMagick: `magick -background none icon.svg -resize 1024x1024 icon-1024.png`, then `-define icon:auto-resize=...` for the `.ico` and a direct `magick icon-1024.png icon.icns` for the `.icns`). Wired in via `SetupIconFile=` in the generated `.iss` and `CFBundleIconFile` in `Info.plist`.
- **On Windows, run silent installers via PowerShell `Start-Process`, not Git Bash.** Git Bash's MSYS path conversion mangles leading-slash flags like `/VERYSILENT` into `C:/Program Files/Git/VERYSILENT`, which makes Inno Setup launch in full interactive mode instead of silently.
- **Distribution is via GitHub Releases, not the git tree.** The installer binary (~230 MB) is uploaded as a release asset (`gh release create`/`gh release upload --clobber`), tagged to match the version in `package.json`. `dist/` stays gitignored. When re-releasing under the same version tag after a fix, move the tag (`git tag -f vX.Y.Z <commit> && git push origin vX.Y.Z --force`) and re-upload with `--clobber` so the release stays consistent with what it's tagged at.
- **Verifying a build actually works** means: build it, install it silently on this machine (`Start-Process installer.exe -ArgumentList "/VERYSILENT","/SUPPRESSMSGBOXES" -Wait`), launch the *installed* binary (not the `dist/` output directly), and confirm it serves the dashboard, reads settings from the real OS user-data path (not the dev project dir), and that Playwright's bundled Chromium actually launches. All of these have broken independently before.

---

## Known Issues / Future Work

- **TWH automation fragility** - if TWH changes their HTML structure, `twh/login.js` selectors may need updating. Diagnostic capture (screenshot + form-elements.json) is built in and triggers automatically on failure.
- **macOS build is unverified** - the pipeline exists (`build:mac`) but has never actually been run/tested on a Mac. Treat it as best-effort until someone does.
- **No code signing** - both the Windows installer and macOS app are unsigned (cost isn't justified for a small hobby project yet). Windows shows a SmartScreen warning; Mac requires right-click → Open. Documented in the README.
- **No CI, and tests only for the newer standalone features** - `npm run test:workbook` and `npm run test:campout` (node:test, no extra dependency; the campout browser tests skip themselves if Playwright's Chromium isn't installed). The reports themselves are untested - deliberate for now, given the small scope and single maintainer. Revisit if regressions start recurring.
