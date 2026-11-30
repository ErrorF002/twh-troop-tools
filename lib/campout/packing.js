"use strict";

const { ACTIVITIES, SUN_ITEMS } = require("./activities");

/**
 * Builds the packing list from a base list plus whatever the selected
 * activities and the weather add. Every item is de-duplicated by a normalized
 * key across the whole list, so the repeats that crept into hand-edited lists
 * (two pocketknives, two pillows) can't happen.
 *
 * The base list, the activities and the weather rules below are DEFAULTS. The
 * leader edits them in the packing list editor, and library.js merges those
 * edits over these defaults into the `library` that buildPacking receives.
 *
 * Item text may use {n} (nights, at least 2) and {nights}: "Socks x{n}" is
 * "Socks x2" for a two-night campout and "Socks x4" for a four-night one.
 */

const CAMP_SPECIFIC = "CAMP OUT SPECIFIC ITEMS";

// The core list, from the troop's most recent packing lists.
const BASE = {
  clothing: [
    "Comfortable hiking boots or shoes (broken in)",
    "Socks x{n}",
    "Long pants",
    "T-shirt x{n}",
    "Long sleeve, dry fit shirt (optional)",
    "Underwear ({n} pair)",
    "Belt",
    "Hat (wide brimmed for sun protection)",
    "Sunglasses with keeper strap",
    "Neck gaiter, buff, or similar sun protection",
    "Work gloves",
    "Rain gear / poncho",
  ],
  equipment: [
    "Lightweight headlamp (fresh batteries) - flashlight",
    "Compass",
    "Watch",
    "Pocketknife (lightweight)",
    "Water containers",
    "Mess kit",
    "Camp mug for hot liquids",
    "Sleeping bag",
    "Sleeping bag liner (optional but recommended)",
    "Lightweight 2 person tent (shared)",
    "Ground cloth for tent",
    "Mini tarp for wind break (optional) - ex 6x8 light duty",
    "Sleeping mat (roll) with insulation R value of 4 or higher",
  ],
  hygiene: [
    "Tooth brush/paste",
    "Small hand sanitizer",
    "ChapStick",
    "Medications",
    "Mini size Neosporin",
    "Tylenol, Ibuprofen",
    "Moleskin",
    "Bandage tape",
    "Personal first aid with Band-Aids",
  ],
  // Every packing list the troop has written carries these, whatever the activity.
  camp: [...SUN_ITEMS],
  optional: [
    "Trash bag x2 (one for dirty clothes and the other for trash)",
    "Rope (parachute cord) - small amount to tie up wind break",
    "Pillow (can use gear as pillow)",
    "Walking stick(s) (optional)",
    "Camp chair",
    "Deck of playing cards or other games",
  ],
};

// What the typical temperatures for the event dates trigger.
const DEFAULT_WEATHER = {
  coldBelowF: 45,          // average low under this: cold-weather gear
  jacketBelowF: 62,        // average low under this (or unknown): a jacket
  hotAtLeastF: 90,         // average high at/over this: hot-weather gear
  jacketItem: "Jacket for the evening",
  coldClothing: [
    "Thermal underwear base layer (top and bottom)",
    "Warm hat / cold weather cap",
    "Warm gloves",
  ],
  coldOptional: ["Hand warmers (optional)"],
  hotOptional: [
    "Battery powered fan (optional)",
    "Electrolyte drink mix or tablets (optional)",
  ],
  sleepingBagRating: true, // cold: "Sleeping bag (rated for N degrees F or colder)"
};

const SECTION_TITLES = {
  clothing: "CLOTHING",
  equipment: "PERSONAL EQUIPMENT & SUPPLIES",
  hygiene: "HYGIENE KIT",
  optional: "OPTIONAL ITEMS",
};

const DEFAULT_LIBRARY = { base: BASE, activities: ACTIVITIES, weather: DEFAULT_WEATHER };

/** Normalized identity of an item: lowercase, parentheticals and punctuation removed. */
function itemKey(item) {
  const text = typeof item === "string" ? item : item.text;
  return String(text)
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Fill {n} / {nights} in an item's text (and its sub-bullets). */
function tokenize(item, tokens) {
  const fill = (s) => String(s).replace(/\{(n|nights)\}/g, (_, k) => String(tokens[k]));
  return typeof item === "string"
    ? fill(item)
    : { text: fill(item.text), ...(item.sub ? { sub: item.sub.map(fill) } : {}) };
}

function asItem(item) {
  return typeof item === "string" ? { text: item } : { text: item.text, ...(item.sub ? { sub: [...item.sub] } : {}) };
}

/** A section list that refuses duplicates and lets later items add sub-bullets to earlier ones. */
class ItemIndex {
  constructor() { this.byKey = new Map(); this.removed = new Set(); }

  remove(keys) { keys.forEach((k) => this.removed.add(itemKey(k))); }

  /** Returns the item if it was newly added, else null. */
  add(item, list) {
    const it = asItem(item);
    const key = itemKey(it);
    if (!key || this.removed.has(key)) return null;
    const existing = this.byKey.get(key);
    if (existing) {
      if (it.sub && !existing.sub) existing.sub = it.sub;
      return null;
    }
    this.byKey.set(key, it);
    list.push(it);
    return it;
  }
}

/**
 * @param {object}   args
 * @param {string[]} args.activityIds   selected activities
 * @param {object}  [args.weather]      { highF, lowF } typical temps, when known
 * @param {number}  [args.nights]       nights away; scales {n} items (default 2)
 * @param {string[]}[args.extraItems]   user-added items (go under CAMP OUT SPECIFIC ITEMS)
 * @param {string[]}[args.removeItems]  base items the user wants gone
 * @param {object}  [args.library]      { base, activities, weather } (defaults if omitted)
 * @returns {{ sections: {title, items}[], footer: string|null }}
 */
function buildPacking({
  activityIds = [], weather = null, nights = 2, extraItems = [], removeItems = [], library = DEFAULT_LIBRARY,
} = {}) {
  const base = { ...BASE, ...(library.base || {}) };
  const rules = { ...DEFAULT_WEATHER, ...(library.weather || {}) };
  const acts = activityIds.map((id) => library.activities[id]).filter(Boolean);
  const index = new ItemIndex();

  const nightCount = Number.isFinite(nights) ? Math.max(0, Math.round(nights)) : 2;
  const tokens = { n: Math.max(2, nightCount), nights: Math.max(1, nightCount) };
  const t = (list) => (list || []).map((it) => tokenize(it, tokens));

  acts.forEach((a) => index.remove(a.remove || []));
  index.remove(removeItems);

  // Replacement text for base items (e.g. backpacking's synthetic pants).
  const replacements = new Map();
  acts.forEach((a) => Object.entries(a.replace || {}).forEach(([k, v]) => replacements.set(itemKey(k), v)));
  const swap = (list) => list.map((it) => replacements.get(itemKey(it)) || it);

  const low = weather && Number.isFinite(weather.lowF) ? weather.lowF : null;
  const high = weather && Number.isFinite(weather.highF) ? weather.highF : null;
  const cold = low !== null && low < rules.coldBelowF;
  const hot = high !== null && high >= rules.hotAtLeastF;

  // ── Clothing ──
  const clothing = [];
  const clothingSource = [...swap(t(base.clothing))];
  // A jacket unless it's clearly warm at night; unknown weather stays safe.
  if (rules.jacketItem && (low === null || low < rules.jacketBelowF)) clothingSource.push(tokenize(rules.jacketItem, tokens));
  if (cold) clothingSource.push(...t(rules.coldClothing));
  acts.forEach((a) => clothingSource.push(...t(a.clothing)));
  clothingSource.forEach((it) => index.add(it, clothing));

  // ── Personal equipment ──
  const equipment = [];
  const equipmentSource = [...swap(t(base.equipment))];
  acts.forEach((a) => equipmentSource.push(...t(a.equipment)));
  equipmentSource.forEach((it) => {
    if (cold && rules.sleepingBagRating && itemKey(it) === "sleeping bag") {
      index.add(`Sleeping bag (rated for ${Math.round(low)} degrees F or colder)`, equipment);
    } else {
      index.add(it, equipment);
    }
  });

  // ── Hygiene ──
  const hygiene = [];
  t(base.hygiene).forEach((it) => index.add(it, hygiene));

  // ── Camp-out specific + activity sections ──
  const camp = [];
  const extraSections = [];
  acts.forEach((a) => {
    if (!a.items || !a.items.length) return;
    if (a.section) {
      let sec = extraSections.find((s) => s.title === a.section);
      if (!sec) { sec = { title: a.section, items: [] }; extraSections.push(sec); }
      t(a.items).forEach((it) => index.add(it, sec.items));
    } else {
      t(a.items).forEach((it) => index.add(it, camp));
    }
  });
  t(base.camp).forEach((it) => index.add(it, camp));
  extraItems.filter((x) => String(x).trim()).forEach((x) => index.add(tokenize(String(x).trim(), tokens), camp));

  // ── Optional ──
  const optional = [];
  const optionalSource = [...t(base.optional)];
  acts.forEach((a) => optionalSource.push(...t(a.optional)));
  if (cold) optionalSource.push(...t(rules.coldOptional));
  if (hot) optionalSource.push(...t(rules.hotOptional));
  optionalSource.forEach((it) => index.add(it, optional));

  const sections = [
    { title: SECTION_TITLES.clothing, items: clothing },
    { title: SECTION_TITLES.equipment, items: equipment },
    { title: SECTION_TITLES.hygiene, items: hygiene },
    { title: CAMP_SPECIFIC, items: camp },
    ...extraSections,
    { title: SECTION_TITLES.optional, items: optional },
  ].filter((s) => s.items.length > 0);

  const footer = acts.map((a) => a.footer).find(Boolean) || null;
  return { sections, footer };
}

module.exports = { buildPacking, itemKey, BASE, DEFAULT_WEATHER, DEFAULT_LIBRARY, SECTION_TITLES };
