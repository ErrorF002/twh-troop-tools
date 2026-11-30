"use strict";

const fs = require("fs");
const path = require("path");

/**
 * Per-park notes the Campout Packet remembers between campouts: the drive
 * time from the meeting place (entered once, from the Google Maps directions
 * link) and any warnings ("lots of mesquite - flats are likely").
 *
 * Saved next to settings.json in the user's own data directory - local to this
 * machine, never in the repo. Keyed by TroopWebHost's location id when there
 * is one, else by a slug of the park's name (manual entry).
 */

const FILE_NAME = "campout-venues.json";

function slug(name) {
  return String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function venueKey({ twhLocationId, name } = {}) {
  if (twhLocationId) return `twh:${twhLocationId}`;
  const s = slug(name);
  return s ? `name:${s}` : null;
}

function createStore(dir) {
  const file = () => path.join(dir, FILE_NAME);

  function readAll() {
    try {
      const parsed = JSON.parse(fs.readFileSync(file(), "utf8"));
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function get(key) {
    const v = key ? readAll()[key] : null;
    return {
      driveMinutes: v && Number.isFinite(v.driveMinutes) ? v.driveMinutes : null,
      warnings: v && Array.isArray(v.warnings) ? v.warnings : [],
    };
  }

  function put(key, patch) {
    if (!key) return get(key);
    const all = readAll();
    const cur = all[key] || {};
    const next = { ...cur };
    if (patch.driveMinutes !== undefined) {
      const n = Number(patch.driveMinutes);
      next.driveMinutes = patch.driveMinutes === null || patch.driveMinutes === "" || !Number.isFinite(n) ? null : n;
    }
    if (patch.warnings !== undefined) {
      const list = Array.isArray(patch.warnings) ? patch.warnings : String(patch.warnings).split(/\r?\n/);
      next.warnings = list.map((w) => String(w).trim()).filter(Boolean);
    }
    all[key] = next;
    fs.writeFileSync(file(), JSON.stringify(all, null, 2), "utf8");
    return get(key);
  }

  return { get, put };
}

module.exports = { createStore, venueKey, slug };
