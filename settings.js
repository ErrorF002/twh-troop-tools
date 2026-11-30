const fs   = require("fs");
const path = require("path");
const os   = require("os");

// Where per-user data lives: the project dir in dev, the OS user-data dir when
// packaged. settings.json and other local-only files (e.g. the campout venue
// notes) go here - nothing in this dir is ever committed.
function getDataDir() {
  // Tests point this at a temp dir so they can never touch real settings or
  // the leader's saved packing edits.
  if (process.env.TROOP_TOOLS_DATA_DIR) {
    fs.mkdirSync(process.env.TROOP_TOOLS_DATA_DIR, { recursive: true });
    return process.env.TROOP_TOOLS_DATA_DIR;
  }
  if (!process.pkg) return __dirname;
  // Running as packaged binary — write to OS user-data directory
  const base = process.platform === "win32"
    ? (process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"))
    : process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Application Support")
      : path.join(os.homedir(), ".config");
  const dir = path.join(base, "TroopTools");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const SETTINGS_FILE = path.join(getDataDir(), "settings.json");

// Troop-specific values for the Campout Packet. Kept in the user's own
// settings (never in the repo), so the defaults here stay generic.
const CAMPOUT_DEFAULTS = {
  musterName:   "",   // e.g. "Anytown Walmart parking lot, Lawn and Garden side"
  musterShort:  "",   // short form used in the schedule, e.g. "Walmart"
  musterMapUrl: "",   // the Google Maps link the leader pasted for the meeting place
  musterLat:    "",   // derived from musterMapUrl when settings are saved
  musterLon:    "",
  musterTime:   "6:00 PM",
  departTime:   "6:30 PM",
  quietTime:    "11:00 PM",
  chatApp:      "",   // e.g. "GroupMe"; blank reads "the troop group chat"
  saveFolder:   "",   // where "Save to folder" writes the Word doc (e.g. a Google Drive folder)
  dressCode:    "Class A partial for travel to and from.",
  cancellationPolicy:
    "If you need to cancel your RSVP for the camp out, please be advised that any cancellations " +
    "72 hours before the camp out will result in your account being charged for the camp out.",
};

const DEFAULTS = {
  setupComplete: false,
  troopName:     "",
  subdomain:     "",
  campout:       { ...CAMPOUT_DEFAULTS },
};

let _cache = null;

function load() {
  if (_cache) return _cache;
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
      _cache = {
        ...DEFAULTS,
        ...saved,
        // Merge the nested object so a partially-saved campout block still
        // picks up defaults for keys added later.
        campout: { ...CAMPOUT_DEFAULTS, ...(saved.campout || {}) },
      };
      return _cache;
    }
  } catch (e) {
    console.warn("Could not load settings.json:", e.message);
  }
  _cache = { ...DEFAULTS, campout: { ...CAMPOUT_DEFAULTS } };
  return _cache;
}

// Accepts only the known campout keys, as trimmed strings. Latitude and
// longitude must be numeric (or blank) - a typo there would silently break
// the directions link and weather lookup.
function sanitizeCampout(input, current) {
  const out = { ...current };
  for (const key of Object.keys(CAMPOUT_DEFAULTS)) {
    if (input[key] === undefined) continue;
    const value = String(input[key]).trim();
    if ((key === "musterLat" || key === "musterLon") && value !== "" && !Number.isFinite(Number(value))) {
      throw new Error(`${key === "musterLat" ? "Latitude" : "Longitude"} must be a number.`);
    }
    if (key === "musterMapUrl" && value.length > 2000) {
      throw new Error("The meeting place link is too long.");
    }
    if (key === "saveFolder" && value.length > 500) {
      throw new Error("The save folder path is too long.");
    }
    out[key] = value;
  }
  return out;
}

function save(data) {
  const current = load();
  const updated = {
    ...current,
    ...(data.setupComplete !== undefined ? { setupComplete: !!data.setupComplete } : {}),
    ...(data.troopName    !== undefined ? { troopName:    String(data.troopName).trim() }    : {}),
    ...(data.subdomain    !== undefined ? { subdomain:    String(data.subdomain).trim() }    : {}),
    ...(data.campout && typeof data.campout === "object"
      ? { campout: sanitizeCampout(data.campout, current.campout) }
      : {}),
  };
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(updated, null, 2), "utf8");
  _cache = updated;
  return updated;
}

module.exports = { load, save, DEFAULTS, CAMPOUT_DEFAULTS, getDataDir, sanitizeCampout };
