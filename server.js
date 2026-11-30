/**
 * Troop Tools - Local Web Server
 *
 * Serves the dashboard and provides endpoints for each report.
 * Reports are auto-discovered from the ./reports/ folder.
 *
 * Generated PPTX files are streamed back to the browser as downloads
 * rather than saved silently to disk — the browser handles the save
 * dialog just like any other file download.
 */

// Must run before playwright loads
if (process.pkg) {
  const path = require("path");
  const resourceDir = process.platform === "darwin"
    ? path.join(path.dirname(process.execPath), "..", "Resources")
    : path.dirname(process.execPath);
  process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(resourceDir, "browsers");

  // pkg's V8 snapshot breaks the lazy globalThis.crypto getter Node installs at
  // bootstrap ("TypeError: Invalid host defined options") — playwright-core touches
  // it as soon as it loads, so replace it with a plain reference before that happens.
  Object.defineProperty(globalThis, "crypto", {
    value: require("node:crypto").webcrypto,
    configurable: true,
    writable: true,
  });

  // pkg's bundled Node 18 ships "small-icu" (no legacy 8-bit codecs). fontkit
  // (a pdfkit dependency, loaded eagerly via reports/health.js and
  // reports/advancement.js) does `new TextDecoder('ascii')` at module load -
  // and per the WHATWG Encoding Standard, the "ascii" label decodes via the
  // windows-1252 codec, which throws ERR_ENCODING_NOT_SUPPORTED under
  // small-icu and crashes the whole app at startup, not just PDF generation.
  // Patch in a minimal windows-1252 decoder for exactly the legacy labels
  // that alias to it, before fontkit ever loads.
  require("./shared/pkg-polyfills").installTextDecoderPolyfill();
}

const express = require("express");
const multer  = require("multer");
const fs      = require("fs");
const path    = require("path");
const os      = require("os");
const net     = require("net");
const readline = require("readline");
const { exec } = require("child_process");

const twhSession = require("./twh/session");
const { login: twhLogin } = require("./twh/login");
const { downloadReport: twhDownload, RECIPES: twhRecipes } = require("./twh/downloads");
const settings   = require("./settings");
const cache      = require("./cache");
const workbooksRouter = require("./routes/workbooks");
const campoutsRouter  = require("./routes/campouts");
const { version: APP_VERSION } = require("./package.json");

// A manifest input's cache slot: the TWH report id for TWH-backed inputs,
// or an explicit cacheKey for other cacheable sources (e.g. my.scouting).
// Inputs with neither aren't cached.
function resolveCacheKey(inputSpec) {
  return inputSpec.twhReport || inputSpec.cacheKey || null;
}

// Packaged installs stay on 3000 so a source-run dev/test build (3001) can
// run alongside an installed release at the same time.
const PORT = process.pkg ? 3000 : 3001; // starting port — auto-increments if in use
const app = express();

// ═══════════════════════════════ AUTO-DISCOVERY ════════════════════════
const REPORTS_DIR = path.join(__dirname, "reports");
const reports = {};

fs.readdirSync(REPORTS_DIR)
  .filter(f => f.endsWith(".js"))
  .forEach(f => {
    const mod = require(path.join(REPORTS_DIR, f));
    if (!mod.manifest || !mod.generate) {
      console.warn(`⚠ Skipping ${f} - missing manifest or generate()`);
      return;
    }
    reports[mod.manifest.id] = mod;
    console.log(`✓ Loaded report: ${mod.manifest.id} (${mod.manifest.name})`);
  });

// Data sources that are cacheable but have no TroopWebHost auto-download
// (e.g. my.scouting.org exports) - manual upload is their only refresh
// path. Surfaced once at the top of the dashboard instead of buried in
// whichever report card happens to use them, and deduped by cacheKey in
// case more than one report ever references the same source.
function collectManualSources() {
  const seen = new Map();
  Object.values(reports).forEach(r => {
    r.manifest.inputs.forEach(i => {
      if (i.twhReport || !i.cacheKey || i.globalUpload === false) return;
      if (!seen.has(i.cacheKey)) seen.set(i.cacheKey, { cacheKey: i.cacheKey, label: i.label, hint: i.hint, accept: i.accept });
    });
  });
  return Array.from(seen.values());
}

// ═══════════════════════════════ FILE LOCATIONS ════════════════════════
const TEMP_DIR   = path.join(os.tmpdir(), "troop-tools-uploads");
const OUTPUT_DIR = path.join(os.tmpdir(), "troop-tools-output");
[TEMP_DIR, OUTPUT_DIR].forEach(d => {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
});

const upload = multer({
  dest: TEMP_DIR,
  limits: { fileSize: 20 * 1024 * 1024 },
});

// ═══════════════════════════════ MIDDLEWARE ════════════════════════════
const PUBLIC_DIR = process.pkg
  ? path.join(
      process.platform === "darwin"
        ? path.join(path.dirname(process.execPath), "..", "Resources")
        : path.dirname(process.execPath),
      "public"
    )
  : path.join(__dirname, "public");
app.use(express.static(PUBLIC_DIR));
app.use(express.json());

// ─── Serve generated HTML reports in new tab ─────────────────────────
// Files are served from OUTPUT_DIR under /view/:filename
app.get("/view/:filename", (req, res) => {
  const filePath = path.join(OUTPUT_DIR, req.params.filename);
  if (!fs.existsSync(filePath)) return res.status(404).send("Report not found.");
  res.sendFile(filePath);
});

// ─── Download a generated file by name (PDF, CSV) ────────────────────
app.get("/download/:filename", (req, res) => {
  const filePath = path.join(OUTPUT_DIR, req.params.filename);
  if (!fs.existsSync(filePath)) return res.status(404).send("File not found.");
  res.download(filePath, req.params.filename);
});

// ═══════════════════════════════ SHARED SEND HELPER ═══════════════════
async function generateAndStream(report, inputs, res, options = {}) {
  // Inject troopName from settings so every report can use it
  if (!options.troopName) options = { troopName: settings.load().troopName || "", ...options };
  const result = await report.generate(inputs, OUTPUT_DIR, options);

  // HTML output type: return JSON with URLs instead of streaming a file
  if (report.manifest.outputType === "html") {
    console.log(`✓ Generated HTML: ${result.htmlFileName}`);
    const response = {
      success: true,
      outputType: "html",
      htmlUrl: `/view/${result.htmlFileName}`,
      stats: result.stats || {},
      downloads: [],
    };
    if (result.pdfFileName) {
      response.downloads.push({ label: "Download PDF", url: `/download/${result.pdfFileName}` });
    }
    if (result.csvFileName) {
      response.downloads.push({ label: "Download CSV", url: `/download/${result.csvFileName}` });
    }
    if (result.oalmFileName) {
      response.downloads.push({ label: "Download OALM Import (.xlsx)", url: `/download/${result.oalmFileName}` });
    }
    return res.json(response);
  }

  // Default: stream file to browser as a download
  console.log(`✓ Generated: ${result.fileName}`);
  const ext = path.extname(result.fileName).toLowerCase();
  const contentType = {
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".pdf":  "application/pdf",
    ".csv":  "text/csv",
    ".vcf":  "text/vcard",
  }[ext] || "application/octet-stream";

  res.setHeader("Content-Type", contentType);
  res.setHeader("X-Report-Stats", JSON.stringify(result.stats || {}));

  res.download(result.filePath, result.fileName, err => {
    try { fs.unlinkSync(result.filePath); } catch {}
    if (err && !res.headersSent) {
      res.status(500).json({ error: "Failed to stream file to browser" });
    }
  });
}

// ═══════════════════════════════ VERSION ════════════════════════════════
app.get("/api/version", (req, res) => {
  res.json({ version: APP_VERSION });
});

// ═══════════════════════════════ CACHE ══════════════════════════════════
app.get("/api/cache/status", (req, res) => {
  res.json({ staleDays: cache.STALE_DAYS, sources: cache.allStatus(), lastPull: cache.lastPullStatus() });
});

// Pulls every known TroopWebHost report in one go and archives them
// together as one dated snapshot, so "the troop's data as of today" means
// the same moment across every report instead of whichever CSV happened to
// get fetched most recently. Requires an active TWH session; each recipe
// is fetched in turn and a failure on one doesn't stop the rest.
app.post("/api/cache/pull-all", async (req, res) => {
  if (!twhSession.isActive()) {
    return res.status(401).json({ error: "Not logged in to TroopWebHost", needsLogin: true });
  }

  const results = [];
  for (const recipeId of Object.keys(twhRecipes)) {
    let csvPath;
    try {
      console.log(`▶ Pulling ${recipeId} from TroopWebHost...`);
      csvPath = await twhDownload(twhSession.page, recipeId);
      twhSession.touch();
      cache.recordPull(recipeId, csvPath);
      results.push({ recipeId, success: true });
    } catch (err) {
      console.error(`✗ Pull failed for ${recipeId}:`, err.message);
      results.push({ recipeId, success: false, error: err.message });
    } finally {
      if (csvPath) { try { fs.unlinkSync(csvPath); } catch {} }
    }
  }

  const failed = results.filter(r => !r.success);
  res.json({
    success: failed.length === 0,
    results,
    lastPull: cache.lastPullStatus(),
  });
});

// Manual (non-TWH) data sources, e.g. my.scouting.org - see
// collectManualSources() above. The dashboard renders one upload slot per
// source, up top alongside Refresh Data, instead of inside whichever
// report card happens to use it.
app.get("/api/manual-sources", (req, res) => {
  res.json(collectManualSources().map(s => ({ ...s, status: cache.status(s.cacheKey) })));
});

app.post("/api/cache/manual-upload", (req, res) => {
  upload.single("file")(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });

    const cacheKey = (req.body && req.body.cacheKey || "").trim();
    const known = collectManualSources().some(s => s.cacheKey === cacheKey);
    if (!known) return res.status(400).json({ error: `Unknown manual data source: ${cacheKey}` });
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });

    try {
      cache.store(cacheKey, req.file.path);
      res.json({ success: true, status: cache.status(cacheKey) });
    } catch (e) {
      res.status(500).json({ error: e.message });
    } finally {
      try { fs.unlinkSync(req.file.path); } catch {}
    }
  });
});

// ═══════════════════════════════ SETTINGS ══════════════════════════════
app.get("/api/settings", (req, res) => {
  res.json(settings.load());
});

app.post("/api/settings", (req, res) => {
  try {
    const updated = settings.save(req.body || {});
    res.json({ success: true, settings: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════ WORKBOOKS (experimental) ══════════════
// Standalone paste-in tool, not part of the report system: no manifest, no
// TWH data. See routes/workbooks.js.
app.use("/workbooks", workbooksRouter);

// ═══════════════════════════════ CAMPOUT PACKET ════════════════════════
// Standalone page + API, also outside the report system (its inputs are a
// form, not CSVs). Reads TroopWebHost event/location fields only - never
// attendees. See routes/campouts.js and lib/campout/.
app.use("/api/campouts", campoutsRouter);
app.get("/campouts", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "campouts.html")));
app.get("/campouts/packing", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "packing.html")));

// ═══════════════════════════════ REPORT LISTING ════════════════════════
app.get("/api/reports", (req, res) => {
  const list = Object.values(reports).map(r => {
    const m = r.manifest;
    return {
      id: m.id,
      name: m.name,
      description: m.description,
      icon: m.icon,
      inputs: m.inputs.map(i => ({
        key: i.key,
        label: i.label,
        hint: i.hint,
        required: i.required,
        cacheKey: resolveCacheKey(i),
        accept: i.accept,
      })),
      options: (m.options || []).map(o => ({
        key: o.key,
        label: o.label,
        type: o.type,
        placeholder: o.placeholder,
        required: o.required,
        default: o.default,
        choices: o.choices,
      })),
      canGenerateFromCache: m.inputs.filter(i => i.required).every(i => !!resolveCacheKey(i)),
    };
  });
  res.json(list);
});

// ═══════════════════════════════ AUTH ENDPOINTS ════════════════════════
app.get("/api/auth/status", (req, res) => {
  res.json(twhSession.status());
});

app.post("/api/auth/login", async (req, res) => {
  const { subdomain, username, password } = req.body || {};
  if (!subdomain || !username || !password) {
    return res.status(400).json({ error: "subdomain, username, and password are required" });
  }

  try {
    console.log(`▶ Logging in to TroopWebHost (${subdomain}) as ${username}...`);
    await twhSession.start();
    await twhLogin(twhSession.page, subdomain, username, password);
    twhSession.subdomain = subdomain;
    twhSession.loggedInUser = username;
    twhSession.touch();
    console.log(`✓ Logged in as ${username}`);
    res.json({ success: true, status: twhSession.status() });
  } catch (err) {
    console.error("✗ Login failed:", err.message);
    try { await twhSession.close(); } catch {}
    res.status(401).json({ error: err.message });
  }
});

app.post("/api/auth/logout", async (req, res) => {
  console.log("▶ Logging out, closing browser...");
  try {
    await twhSession.close();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════ GENERATE FROM CACHE ═══════════════════
// Every report now sources TroopWebHost data from the shared cache, kept
// current by the dashboard's "Refresh Data" pull (see /api/cache/pull-all)
// rather than each report fetching its own copy live. This route builds
// every input straight from cache - no TroopWebHost traffic, no file
// upload. (Per-report live fetching was removed along with the "Fetch &
// Generate" / "Fetch from TroopWebHost & Generate" buttons that drove it -
// see /api/reports/:id/generate for the manual-upload fallback path.)
app.post("/api/reports/:id/generate-from-cache", async (req, res) => {
  const report = reports[req.params.id];
  if (!report) return res.status(404).json({ error: "Unknown report" });

  const options = (req.body && req.body.options) || {};

  if (report.manifest.options) {
    for (const opt of report.manifest.options) {
      if (opt.required && !options[opt.key]) {
        return res.status(400).json({ error: `"${opt.label}" is required` });
      }
    }
  }

  const uncached = report.manifest.inputs.filter(i =>
    i.required && (!resolveCacheKey(i) || !cache.isFresh(resolveCacheKey(i)))
  );
  if (uncached.length) {
    return res.status(400).json({
      error: `No fresh cached copy available for: ${uncached.map(i => i.label).join(", ")}. Try Refresh Data.`,
    });
  }

  try {
    const inputs = {};
    for (const inputSpec of report.manifest.inputs) {
      const cacheKey = resolveCacheKey(inputSpec);
      if (!cacheKey || !cache.status(cacheKey)) continue; // optional input, nothing cached - skip
      inputs[inputSpec.key] = cache.csvFilePath(cacheKey);
    }

    console.log(`▶ Generating ${report.manifest.id} from cache...`);
    await generateAndStream(report, inputs, res, options);
  } catch (err) {
    console.error("✗ Generate from cache failed:", err.message);
    if (!res.headersSent) res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════ MANUAL UPLOAD + GENERATE ══════════════
app.post("/api/reports/:id/generate", (req, res) => {
  const report = reports[req.params.id];
  if (!report) return res.status(404).json({ error: "Unknown report" });

  const fields = report.manifest.inputs.map(input => ({
    name: input.key, maxCount: 1,
  }));

  upload.fields(fields)(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });

    const tempFilesToCleanup = [];
    try {
      const inputs = {};

      // Extract non-file option fields from FormData
      const options = {};
      if (report.manifest.options) {
        for (const opt of report.manifest.options) {
          if (req.body && req.body[opt.key] !== undefined) {
            options[opt.key] = req.body[opt.key];
            // Object-valued option types (e.g. daterange's {start,end}) come
            // through FormData as a JSON string - see app.js's generate
            // handler. Every other option type is already a plain string/
            // bool, so this is scoped to just the types that need it.
            if (opt.type === "daterange") {
              try { options[opt.key] = JSON.parse(options[opt.key]); } catch { options[opt.key] = { start: "", end: "" }; }
            }
          }
          if (opt.required && !options[opt.key]) {
            return res.status(400).json({ error: `"${opt.label}" is required` });
          }
        }
      }
      for (const input of report.manifest.inputs) {
        const fileArr = req.files && req.files[input.key];
        const cacheKey = resolveCacheKey(input);

        if (fileArr && fileArr.length > 0) {
          inputs[input.key] = fileArr[0].path;
          tempFilesToCleanup.push(fileArr[0].path);
          if (cacheKey) {
            try { cache.store(cacheKey, fileArr[0].path); } catch (e) { console.warn("Cache write failed:", e.message); }
          }
          continue;
        }

        // Nothing uploaded for this one this time - fall back to whatever's
        // cached (from Refresh Data or a prior upload) so overriding one
        // input doesn't force re-uploading every other one too.
        if (cacheKey && cache.status(cacheKey)) {
          inputs[input.key] = cache.csvFilePath(cacheKey);
          continue;
        }

        if (input.required) {
          return res.status(400).json({ error: `Missing file: ${input.label} (no upload and no cached copy available)` });
        }
      }

      console.log(`▶ Generating ${report.manifest.id} (manual upload)...`);
      await generateAndStream(report, inputs, res, options);
    } catch (err) {
      console.error("✗ Generation failed:", err);
      if (!res.headersSent) res.status(500).json({ error: err.message });
    } finally {
      tempFilesToCleanup.forEach(p => { try { fs.unlinkSync(p); } catch {} });
    }
  });
});

// ═══════════════════════════════ GRACEFUL SHUTDOWN ═════════════════════
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log("\n⏹  Shutting down...");
  try { await twhSession.close(); } catch {}
  process.exit(0);
}

process.on("SIGINT", shutdown);

// The packaged app's console window has no buttons - closing it with the X
// skips Node's cleanup entirely, so give users an explicit, graceful way to
// stop the server and close the background browser session.
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", line => {
  const cmd = line.trim().toLowerCase();
  if (cmd === "q" || cmd === "quit" || cmd === "exit") shutdown();
});

// ═══════════════════════════════ START ════════════════════════════════
function findAvailablePort(start) {
  return new Promise(resolve => {
    const srv = net.createServer();
    srv.listen(start, "127.0.0.1", () => { srv.close(() => resolve(start)); });
    srv.on("error", () => resolve(findAvailablePort(start + 1)));
  });
}

function openBrowser(url) {
  const cmd = process.platform === "win32"  ? `start "" "${url}"` :
              process.platform === "darwin" ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, err => { if (err) console.warn("Could not auto-open browser:", err.message); });
}

findAvailablePort(PORT).then(port => {
  app.listen(port, "127.0.0.1", () => {
    const url = `http://localhost:${port}`;
    console.log("");
    console.log("════════════════════════════════════════════");
    console.log(`  TROOP TOOLS - Running on port ${port}`);
    console.log(`  Open in browser:  ${url}`);
    console.log("");
    console.log("  Type Q and press Enter to stop Troop Tools");
    console.log("  (or press Ctrl+C)");
    console.log("════════════════════════════════════════════");
    openBrowser(url);
  });
});
