"use strict";

const fs = require("fs");
const path = require("path");
const { ACTIVITIES } = require("./activities");
const { BASE, DEFAULT_WEATHER, SECTION_TITLES } = require("./packing");

/**
 * The packing list library: the defaults in packing.js / activities.js plus
 * the leader's own edits, so items can be added, removed and reworded as time
 * goes on without touching code.
 *
 * Edits live in campout-packing.json next to settings.json (local to this
 * computer, never in the repo). Each list the leader saves REPLACES that
 * list's default wholesale - simple to reason about, and "Reset" just drops the
 * override. The trade-off: once a list is customized, later changes to the
 * built-in default for that list don't reach it.
 *
 * Overrides shape:
 *   { base:       { clothing|equipment|hygiene|camp|optional: [items] },
 *     weather:    { coldBelowF, jacketBelowF, hotAtLeastF, jacketItem,
 *                   coldClothing, coldOptional, hotOptional, sleepingBagRating },
 *     activities: { <id>: { ...fields } } }      // built-in id: edited fields;
 *                                                // custom-*: a whole activity
 */

const FILE_NAME = "campout-packing.json";
const MAX_LINES = 300;
const MAX_LINE_LENGTH = 600;

const BASE_KEYS = ["clothing", "equipment", "hygiene", "camp", "optional"];
const BASE_TITLES = { ...SECTION_TITLES, camp: "CAMP OUT SPECIFIC ITEMS (every campout)" };

// Activity fields by kind (how the editor text is parsed).
const LIST_FIELDS = ["keywords", "saturday", "details", "outing", "remove"];
const ITEM_FIELDS = ["items", "clothing", "equipment", "optional"];
const TEXT_FIELDS = ["food", "section", "footer"];

function fail(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

// ─────────────────────── text <-> lists (the editor's format) ───────────────

/** One entry per line; blanks dropped. */
function textToLines(text) {
  const lines = String(text === undefined || text === null ? "" : text)
    .split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  checkSize(lines);
  return lines;
}

/**
 * Gear lists: one item per line; a line starting with "-" is a sub-bullet of
 * the item above it (used for things like Swimwear's requirements).
 */
function textToItems(text) {
  const items = [];
  String(text === undefined || text === null ? "" : text).split(/\r?\n/).forEach((raw) => {
    const sub = /^\s+[-–]\s*(.+)$/.exec(raw) || (items.length && /^[-–]\s*(.+)$/.exec(raw.trim()));
    if (sub && items.length) {
      const last = items[items.length - 1];
      const line = String(sub[1]).trim();
      if (line) (last.sub = last.sub || []).push(line);
      return;
    }
    const line = raw.trim();
    if (line) items.push({ text: line });
  });
  checkSize(items);
  // Plain strings when there are no sub-bullets, to keep the stored form tidy.
  return items.map((it) => (it.sub ? it : it.text));
}

function itemsToText(items) {
  return (items || []).map((it) => (typeof it === "string"
    ? it
    : [it.text, ...(it.sub || []).map((s) => `  - ${s}`)].join("\n"))).join("\n");
}

const linesToText = (list) => (list || []).join("\n");

/** "Long pants => Long pants, synthetic" lines <-> { old: new }. */
function textToReplace(text) {
  const out = {};
  textToLines(text).forEach((l) => {
    const m = /^(.+?)\s*(?:=>|->)\s*(.+)$/.exec(l);
    if (!m) throw fail(`Swap lines must look like "old item => new item". Problem line: "${l}"`);
    out[m[1].trim()] = m[2].trim();
  });
  return out;
}

const replaceToText = (map) => Object.entries(map || {}).map(([k, v]) => `${k} => ${v}`).join("\n");

function checkSize(list) {
  if (list.length > MAX_LINES) throw fail(`That list is too long (over ${MAX_LINES} lines).`);
  list.forEach((l) => {
    const len = typeof l === "string" ? l.length : l.text.length;
    if (len > MAX_LINE_LENGTH) throw fail(`One line is too long (over ${MAX_LINE_LENGTH} characters).`);
  });
}

function textField(v, max = MAX_LINE_LENGTH) {
  const s = String(v === undefined || v === null ? "" : v).trim();
  if (s.length > max) throw fail("A text field is too long.");
  return s;
}

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

// ───────────────────────────── resolving ─────────────────────────────────

function normalizeActivity(a) {
  return {
    label: a.label,
    keywords: a.keywords || [],
    saturday: a.saturday || [],
    details: a.details || [],
    outing: a.outing || [],
    food: a.food || "",
    section: a.section || "",
    items: a.items || [],
    clothing: a.clothing || [],
    equipment: a.equipment || [],
    optional: a.optional || [],
    remove: a.remove || [],
    replace: a.replace || {},
    footer: a.footer || "",
  };
}

/** Defaults with the leader's edits merged over them. */
function resolveLibrary(overrides) {
  const ov = overrides || {};
  const base = { ...BASE };
  Object.entries(ov.base || {}).forEach(([k, v]) => { if (BASE_KEYS.includes(k) && Array.isArray(v)) base[k] = v; });

  const weather = { ...DEFAULT_WEATHER, ...(ov.weather || {}) };

  const activities = {};
  Object.entries(ACTIVITIES).forEach(([id, def]) => {
    activities[id] = { ...def, ...(ov.activities && ov.activities[id] ? ov.activities[id] : {}), custom: false };
  });
  Object.entries(ov.activities || {}).forEach(([id, def]) => {
    if (!ACTIVITIES[id] && def && def.custom) activities[id] = { ...normalizeActivity(def), custom: true };
  });
  return { base, activities, weather };
}

// ───────────────────────────── editor view ───────────────────────────────

/** The library as plain text fields, for the editor page. */
function toEditable(overrides) {
  const ov = overrides || {};
  const lib = resolveLibrary(ov);

  const baseView = {};
  BASE_KEYS.forEach((k) => {
    baseView[k] = {
      title: BASE_TITLES[k] || k,
      text: itemsToText(lib.base[k]),
      customized: !!(ov.base && Array.isArray(ov.base[k])),
    };
  });

  const w = lib.weather;
  const weatherView = {
    coldBelowF: w.coldBelowF, jacketBelowF: w.jacketBelowF, hotAtLeastF: w.hotAtLeastF,
    jacketItem: w.jacketItem, sleepingBagRating: !!w.sleepingBagRating,
    coldClothing: itemsToText(w.coldClothing), coldOptional: itemsToText(w.coldOptional), hotOptional: itemsToText(w.hotOptional),
    customized: !!(ov.weather && Object.keys(ov.weather).length),
  };

  const activitiesView = Object.entries(lib.activities).map(([id, a]) => ({
    id,
    custom: !!a.custom,
    customized: !!(ov.activities && ov.activities[id]),
    label: a.label,
    keywords: linesToText(a.keywords),
    saturday: linesToText(a.saturday),
    details: linesToText(a.details),
    outing: linesToText(a.outing),
    remove: linesToText(a.remove),
    replace: replaceToText(a.replace),
    food: a.food || "",
    section: a.section || "",
    footer: a.footer || "",
    items: itemsToText(a.items),
    clothing: itemsToText(a.clothing),
    equipment: itemsToText(a.equipment),
    optional: itemsToText(a.optional),
  }));

  return { base: baseView, weather: weatherView, activities: activitiesView };
}

// ───────────────────────────── editing ───────────────────────────────────

function num(v, name, min, max) {
  const n = Number(v);
  if (v === "" || v === null || v === undefined || !Number.isFinite(n) || n < min || n > max) {
    throw fail(`${name} must be a number between ${min} and ${max}.`);
  }
  return n;
}

function parseActivityFields(fields, { requireLabel }) {
  const out = {};
  const label = textField(fields.label, 80);
  if (requireLabel && !label) throw fail("Give the activity a name.");
  if (label) out.label = label;
  LIST_FIELDS.forEach((f) => { if (fields[f] !== undefined) out[f] = textToLines(fields[f]); });
  ITEM_FIELDS.forEach((f) => { if (fields[f] !== undefined) out[f] = textToItems(fields[f]); });
  TEXT_FIELDS.forEach((f) => { if (fields[f] !== undefined) out[f] = textField(fields[f], f === "footer" ? 2000 : 200); });
  if (out.section) out.section = out.section.toUpperCase();
  if (fields.replace !== undefined) out.replace = textToReplace(fields.replace);
  return out;
}

/** Each function returns the NEW overrides object (the input is not mutated). */
const edit = {
  base(ov, key, text) {
    if (!BASE_KEYS.includes(key)) throw fail("Unknown list.");
    return { ...ov, base: { ...(ov.base || {}), [key]: textToItems(text) } };
  },
  resetBase(ov, key) {
    const next = { ...(ov.base || {}) };
    delete next[key];
    return { ...ov, base: next };
  },
  weather(ov, f) {
    const next = {
      coldBelowF: num(f.coldBelowF, "Cold threshold", -40, 100),
      jacketBelowF: num(f.jacketBelowF, "Jacket threshold", -40, 110),
      hotAtLeastF: num(f.hotAtLeastF, "Hot threshold", 50, 130),
      jacketItem: textField(f.jacketItem),
      sleepingBagRating: !!f.sleepingBagRating,
      coldClothing: textToItems(f.coldClothing),
      coldOptional: textToItems(f.coldOptional),
      hotOptional: textToItems(f.hotOptional),
    };
    return { ...ov, weather: next };
  },
  resetWeather(ov) {
    const next = { ...ov };
    delete next.weather;
    return next;
  },
  activity(ov, id, fields) {
    const isBuiltIn = !!ACTIVITIES[id];
    const existing = (ov.activities || {})[id];
    if (!isBuiltIn && !(existing && existing.custom)) throw fail("Unknown activity.");
    const parsed = parseActivityFields(fields, { requireLabel: !isBuiltIn });
    const merged = isBuiltIn
      ? { ...(existing || {}), ...parsed }
      : { ...normalizeActivity(existing), ...parsed, custom: true };
    return { ...ov, activities: { ...(ov.activities || {}), [id]: merged } };
  },
  addActivity(ov, fields) {
    const parsed = parseActivityFields(fields, { requireLabel: true });
    let id = `custom-${slug(parsed.label) || "activity"}`;
    const taken = new Set([...Object.keys(ACTIVITIES), ...Object.keys(ov.activities || {})]);
    for (let i = 2; taken.has(id); i += 1) id = `custom-${slug(parsed.label) || "activity"}-${i}`;
    return {
      ov: { ...ov, activities: { ...(ov.activities || {}), [id]: { ...normalizeActivity(parsed), custom: true } } },
      id,
    };
  },
  /** Built-in: back to the default. Custom: deleted. */
  removeActivity(ov, id) {
    const next = { ...(ov.activities || {}) };
    delete next[id];
    return { ...ov, activities: next };
  },
};

// ───────────────────────────── storage ───────────────────────────────────

function createLibraryStore(dir) {
  const file = () => path.join(dir, FILE_NAME);
  return {
    load() {
      try {
        const parsed = JSON.parse(fs.readFileSync(file(), "utf8"));
        return parsed && typeof parsed === "object" ? parsed : {};
      } catch {
        return {};
      }
    },
    save(overrides) {
      fs.writeFileSync(file(), JSON.stringify(overrides, null, 2), "utf8");
      return overrides;
    },
  };
}

module.exports = {
  resolveLibrary, toEditable, edit, createLibraryStore,
  textToLines, textToItems, itemsToText, textToReplace, replaceToText,
  BASE_KEYS,
};
