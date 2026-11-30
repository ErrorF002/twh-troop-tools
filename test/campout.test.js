"use strict";

/**
 * Tests for the Campout Packet.
 *   node --test test/campout.test.js
 *
 * All data here is invented. The browser-based extractor tests need the
 * Playwright Chromium that `npm install` fetches; they skip themselves if it
 * isn't there.
 */

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

// Keep every local data file (settings, park notes, packing edits) in a temp
// dir, so tests can never touch a leader's real ones. Must be set before
// settings.js or the routes are loaded.
const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "troop-tools-test-"));
process.env.TROOP_TOOLS_DATA_DIR = TEST_DATA_DIR;

const co = require("../lib/campout");
const fmt = require("../lib/campout/format");
const { buildPacking } = require("../lib/campout/packing");
const { buildSchedule } = require("../lib/campout/schedule");
const { CAMPOUT_DEFAULTS, sanitizeCampout } = require("../settings");

const CFG = {
  ...CAMPOUT_DEFAULTS,
  musterName: "Anytown Walmart parking lot, Lawn and Garden side",
  musterShort: "Walmart",
  chatApp: "GroupMe",
};
const NOW = new Date(2026, 8, 20);
const FIXTURES = path.join(__dirname, "fixtures", "campout");

const BASIC = {
  eventName: "Backpacking Campout",
  startDate: "2026-11-13",
  endDate: "2026-11-15",
  returnTime: "11:00 AM",
  locationName: "Example Natural Area",
  locationAddress: "1 Trail Rd, Exampleville, TX 78000",
  lat: 30.5, lon: -99.5,
  driveMinutes: 95,
  campsites: "5-8",
  activities: ["work-on-requirements", "backpacking"],
};

// ───────────────────────────── dates & times ─────────────────────────────

test("parses TroopWebHost date strings", () => {
  assert.deepStrictEqual(fmt.parseTwhDateTime("09/25/26 7:30 PM"), { iso: "2026-09-25", minutes: 19 * 60 + 30 });
  assert.deepStrictEqual(fmt.parseTwhDateTime("10/09/26"), { iso: "2026-10-09", minutes: null });
  assert.deepStrictEqual(fmt.parseTwhDateTime("09/21/2026"), { iso: "2026-09-21", minutes: null });
  assert.deepStrictEqual(fmt.parseTwhDateTime("12/29/26 12:00 AM"), { iso: "2026-12-29", minutes: 0 });
  assert.strictEqual(fmt.parseTwhDateTime("02/30/26"), null);
  assert.strictEqual(fmt.parseTwhDateTime("garbage"), null);
});

test("parses and formats times of day", () => {
  assert.strictEqual(fmt.parseTimeOfDay("6:30 PM"), 18 * 60 + 30);
  assert.strictEqual(fmt.parseTimeOfDay("6 pm"), 18 * 60);
  assert.strictEqual(fmt.parseTimeOfDay("12:15 AM"), 15);
  assert.strictEqual(fmt.parseTimeOfDay("18:30"), 18 * 60 + 30);
  assert.strictEqual(fmt.parseTimeOfDay("25:00"), null);
  assert.strictEqual(fmt.fmtTimeOfDay(19 * 60 + 5), "7:05 PM");
  assert.strictEqual(fmt.fmtTimeOfDay(0, { lower: true }), "12:00 am");
  assert.strictEqual(fmt.fmtTimeOfDay(24 * 60 + 30), "12:30 AM");
  assert.strictEqual(fmt.roundUpTo(7 * 60 + 58, 15), 8 * 60);
});

test("date arithmetic is calendar-safe", () => {
  assert.strictEqual(fmt.addDays("2026-12-31", 1), "2027-01-01");
  assert.strictEqual(fmt.daysBetween("2026-03-07", "2026-03-09"), 2);   // across US DST start
  assert.strictEqual(fmt.weekdayName("2026-09-25"), "Friday");
  assert.strictEqual(fmt.fmtMD("2026-09-05"), "9/5");
});

// ───────────────────────────── activities ────────────────────────────────

test("guesses activities from the event name", () => {
  const g = co.guessActivities;
  assert.deepStrictEqual(g("BBQ and Biking Campout"), ["work-on-requirements", "cycling", "bbq"]);
  assert.ok(g("Backpacking Campout").includes("backpacking"));
  assert.ok(g("Kayaking and Fishing Campout").includes("kayaking"));
  assert.ok(g("Kayaking and Fishing Campout").includes("fishing"));
  assert.ok(g("Tubing Campout").includes("tubing"));
  assert.ok(g("Beach Out Campout").includes("beach"));
  assert.ok(g("Pioneering/Geology Campout.").includes("wilderness"));
  assert.ok(g("Climbing Campout").includes("climbing"));
  // Charter fishing already covers fishing.
  assert.ok(g("Charter Fishing").includes("charter-fishing"));
  assert.ok(!g("Charter Fishing").includes("fishing"));
  // Nothing recognizable: still gets a sensible default.
  assert.deepStrictEqual(g("Beast Feast - Open Shoot"), ["work-on-requirements"]);
  assert.deepStrictEqual(g("Lock-in"), ["work-on-requirements"]);
});

// ───────────────────────────── packing ───────────────────────────────────

const allItems = (packing) => packing.sections.flatMap((s) => s.items.map((i) => i.text));

test("packing list never repeats an item", () => {
  const packing = buildPacking({ activityIds: ["kayaking", "water-sports", "tubing", "fishing", "beach", "backpacking", "wilderness"] });
  const keys = allItems(packing).map((t) => t.toLowerCase().replace(/\(.*?\)/g, "").replace(/[^a-z0-9]+/g, " ").trim());
  assert.strictEqual(new Set(keys).size, keys.length, "duplicate items in the packing list");
  assert.strictEqual(keys.filter((k) => k === "pocketknife").length, 1);
});

test("every list carries the sun and bug items, and the core sections", () => {
  const p = buildPacking({ activityIds: ["work-on-requirements"] });
  const titles = p.sections.map((s) => s.title);
  assert.deepStrictEqual(titles, ["CLOTHING", "PERSONAL EQUIPMENT & SUPPLIES", "HYGIENE KIT", "CAMP OUT SPECIFIC ITEMS", "OPTIONAL ITEMS"]);
  const texts = allItems(p);
  assert.ok(texts.includes("Sunscreen (MANDATORY)"));
  assert.ok(texts.includes("Bug spray (MANDATORY)"));
});

test("backpacking swaps pants, adds pack gear and the snack ideas", () => {
  const p = buildPacking({ activityIds: ["backpacking"] });
  const texts = allItems(p);
  assert.ok(texts.some((t) => /synthetic quick dry, no jeans/.test(t)));
  assert.ok(!texts.includes("Long pants"));
  assert.ok(!texts.includes("Camp chair"));
  assert.ok(texts.some((t) => /Backpacking stove/.test(t)));
  assert.match(p.footer, /SNACK FOOD SUGGESTION IDEAS/);
});

test("activity sections get their own heading", () => {
  const p = buildPacking({ activityIds: ["cycling"] });
  const sec = p.sections.find((s) => s.title === "CYCLING ITEMS");
  assert.ok(sec && sec.items.some((i) => i.text === "Helmet (MANDATORY)"));
});

test("sub-bullets survive de-duplication", () => {
  // Kayaking lists "Cellphone with service" plainly; geocaching adds a sub-item to it.
  const p = buildPacking({ activityIds: ["kayaking", "geocaching"] });
  const phone = p.sections.flatMap((s) => s.items).filter((i) => /^Cellphone/.test(i.text));
  assert.strictEqual(phone.length, 1);
  assert.deepStrictEqual(phone[0].sub, ["Geocaching app installed"]);
});

test("weather changes the clothing and sleeping gear", () => {
  const cold = allItems(buildPacking({ activityIds: [], weather: { lowF: 32, highF: 55 } }));
  assert.ok(cold.some((t) => /Sleeping bag \(rated for 32 degrees F or colder\)/.test(t)));
  assert.ok(cold.includes("Thermal underwear base layer (top and bottom)"));
  assert.ok(cold.includes("Hand warmers (optional)"));

  const hot = allItems(buildPacking({ activityIds: [], weather: { lowF: 75, highF: 99 } }));
  assert.ok(!hot.includes("Jacket for the evening"), "no jacket when nights stay warm");
  assert.ok(hot.includes("Battery powered fan (optional)"));

  const unknown = allItems(buildPacking({ activityIds: [] }));
  assert.ok(unknown.includes("Jacket for the evening"), "unknown weather keeps the jacket");
});

test("user extras are added and removals honored", () => {
  const texts = allItems(buildPacking({ activityIds: [], extraItems: ["Hammock"], removeItems: ["Belt", "camp chair"] }));
  assert.ok(texts.includes("Hammock"));
  assert.ok(!texts.includes("Belt"));
  assert.ok(!texts.includes("Camp chair"));
});

test("clothing counts scale with the number of nights", () => {
  const counts = (nights) => {
    const texts = allItems(buildPacking({ activityIds: [], nights }));
    return [texts.find((t) => t.startsWith("Socks")), texts.find((t) => t.startsWith("Underwear")), texts.find((t) => t.startsWith("T-shirt"))];
  };
  assert.deepStrictEqual(counts(2), ["Socks x2", "Underwear (2 pair)", "T-shirt x2"]);      // the troop's usual weekend
  assert.deepStrictEqual(counts(3), ["Socks x3", "Underwear (3 pair)", "T-shirt x3"]);
  assert.deepStrictEqual(counts(4), ["Socks x4", "Underwear (4 pair)", "T-shirt x4"]);
  assert.deepStrictEqual(counts(1), ["Socks x2", "Underwear (2 pair)", "T-shirt x2"]);      // never fewer than 2
  assert.deepStrictEqual(counts(0), ["Socks x2", "Underwear (2 pair)", "T-shirt x2"]);      // a day trip
  assert.deepStrictEqual(counts(undefined), ["Socks x2", "Underwear (2 pair)", "T-shirt x2"]);
});

test("the number of nights comes from the event dates, and works in your own items too", () => {
  const thuToSun = co.buildPacket({ ...BASIC, startDate: "2026-10-08", endDate: "2026-10-11", extraPacking: "Snacks for {nights} nights" }, CFG, { now: NOW });
  assert.strictEqual(thuToSun.meta.nights, 3);
  const texts = thuToSun.packing.sections.flatMap((s) => s.items.map((i) => i.text));
  assert.ok(texts.includes("Socks x3"));
  assert.ok(texts.includes("Snacks for 3 nights"));
  const weekend = co.buildPacket(BASIC, CFG, { now: NOW });
  assert.strictEqual(weekend.meta.nights, 2);
  assert.ok(weekend.packing.sections.flatMap((s) => s.items.map((i) => i.text)).includes("Socks x2"));
});

// ───────────────────────────── packing library (the editor) ──────────────

const lib = co.library;

test("editor text round-trips, including sub-bullets", () => {
  const items = ["Water shoes", { text: "Swimwear", sub: ["Clean", "Secure fit"] }, "Towel"];
  const text = lib.itemsToText(items);
  assert.strictEqual(text, "Water shoes\nSwimwear\n  - Clean\n  - Secure fit\nTowel");
  assert.deepStrictEqual(lib.textToItems(text), items);
  // A "-" at the start of an unindented line also makes a sub-bullet; blank lines are ignored.
  assert.deepStrictEqual(lib.textToItems("Swimwear\n- Clean\n\n  \nTowel"), [{ text: "Swimwear", sub: ["Clean"] }, "Towel"]);
  assert.deepStrictEqual(lib.textToItems("Long pants - synthetic"), ["Long pants - synthetic"]);   // a dash inside a line is just text
  assert.deepStrictEqual(lib.textToItems(""), []);
  assert.deepStrictEqual(lib.textToReplace("Long pants => Rain pants"), { "Long pants": "Rain pants" });
  assert.throws(() => lib.textToReplace("no arrow here"), /old item => new item/);
});

test("with no edits the library is exactly the defaults", () => {
  const resolved = lib.resolveLibrary({});
  const a = allItems(buildPacking({ activityIds: ["work-on-requirements", "cycling"], nights: 2 }));
  const b = allItems(buildPacking({ activityIds: ["work-on-requirements", "cycling"], nights: 2, library: resolved }));
  assert.deepStrictEqual(b, a);
  assert.strictEqual(Object.keys(resolved.activities).length, co.ACTIVITY_IDS.length);
});

test("editing the base list changes the packing list, and resetting restores it", () => {
  let ov = lib.edit.base({}, "clothing", "Boots\nSocks x{n}\nSuspenders");
  let texts = allItems(buildPacking({ activityIds: [], library: lib.resolveLibrary(ov) }));
  assert.ok(texts.includes("Suspenders"));
  assert.ok(!texts.includes("Belt"), "items you removed from the base list stay gone");
  assert.ok(texts.includes("Socks x2"), "{n} still works in an edited list");
  assert.ok(texts.includes("Compass"), "other lists are untouched");
  assert.strictEqual(lib.toEditable(ov).base.clothing.customized, true);
  assert.strictEqual(lib.toEditable(ov).base.equipment.customized, false);

  ov = lib.edit.resetBase(ov, "clothing");
  texts = allItems(buildPacking({ activityIds: [], library: lib.resolveLibrary(ov) }));
  assert.ok(texts.includes("Belt") && !texts.includes("Suspenders"));
  assert.throws(() => lib.edit.base({}, "nonsense", "x"), /Unknown list/);
});

test("the every-campout gear list (sunscreen etc.) is editable too", () => {
  const ov = lib.edit.base({}, "camp", "Sunscreen (MANDATORY)\nBandana");
  const texts = allItems(buildPacking({ activityIds: [], library: lib.resolveLibrary(ov) }));
  assert.ok(texts.includes("Bandana"));
  assert.ok(!texts.includes("Bug spray (MANDATORY)"));
});

test("a built-in activity can be edited and reset", () => {
  let ov = lib.edit.activity({}, "cycling", { label: "Biking", items: "Bicycle\nHelmet (MANDATORY)\nBike lock", saturday: "Trail ride", keywords: "mtb" });
  const l = lib.resolveLibrary(ov);
  assert.strictEqual(l.activities.cycling.label, "Biking");
  assert.ok(allItems(buildPacking({ activityIds: ["cycling"], library: l })).includes("Bike lock"));
  assert.ok(!allItems(buildPacking({ activityIds: ["cycling"], library: l })).includes("Gloves (optional)"), "your list replaces the default list");
  // The edit steers the guesses too.
  assert.ok(co.guessActivities("Weekend MTB Trip", l).includes("cycling"));
  assert.ok(!co.guessActivities("Weekend MTB Trip").includes("cycling"), "without the edit, 'MTB' isn't recognized");
  assert.strictEqual(lib.toEditable(ov).activities.find((a) => a.id === "cycling").customized, true);

  ov = lib.edit.removeActivity(ov, "cycling");
  assert.strictEqual(lib.resolveLibrary(ov).activities.cycling.label, "Cycling");
});

test("custom activities can be added, used, and deleted", () => {
  let { ov, id } = lib.edit.addActivity({}, {
    label: "Archery", keywords: "archery\nbow", saturday: "Archery range", details: "Bring closed-toe shoes.",
    section: "archery items", items: "Arm guard\nFinger tab\n  - (optional)", food: "Patrol cooking",
  });
  assert.strictEqual(id, "custom-archery");
  const l = lib.resolveLibrary(ov);
  assert.strictEqual(l.activities[id].custom, true);
  assert.strictEqual(l.activities[id].section, "ARCHERY ITEMS", "section titles are upper-cased like the others");
  assert.ok(co.guessActivities("Archery Campout", l).includes(id));
  assert.ok(co.catalog(l).find((a) => a.id === id).custom);

  const m = co.buildPacket({ ...BASIC, eventName: "Archery Campout", activities: co.guessActivities("Archery Campout", l) }, CFG, { now: NOW, library: l });
  assert.ok(m.packing.sections.find((s) => s.title === "ARCHERY ITEMS").items.some((i) => i.text === "Arm guard"));
  assert.match(m.details.paragraphs[0], /Bring closed-toe shoes\./);
  assert.ok(m.schedule[1].items.find((i) => i.time === "10:00 am").bullets.includes("Archery range"));

  // A second one with the same name gets its own id.
  const second = lib.edit.addActivity(ov, { label: "Archery" });
  assert.strictEqual(second.id, "custom-archery-2");

  ov = lib.edit.removeActivity(ov, id);
  assert.ok(!lib.resolveLibrary(ov).activities[id]);
  // Ids that aren't built-in or custom can't be created through the edit call.
  assert.throws(() => lib.edit.activity({}, "custom-nope", { label: "X" }), /Unknown activity/);
});

test("editor input is validated", () => {
  assert.throws(() => lib.edit.addActivity({}, { label: "  " }), /Give the activity a name/);
  assert.throws(() => lib.edit.base({}, "clothing", "x\n".repeat(301)), /too long/);
  assert.throws(() => lib.edit.base({}, "clothing", "y".repeat(601)), /too long/);
  assert.throws(() => lib.edit.activity({}, "cycling", { replace: "bad line" }), /old item => new item/);
  const w = { coldBelowF: 45, jacketBelowF: 62, hotAtLeastF: 90, jacketItem: "Jacket", sleepingBagRating: true, coldClothing: "", coldOptional: "", hotOptional: "" };
  assert.throws(() => lib.edit.weather({}, { ...w, coldBelowF: "cold" }), /Cold threshold must be a number/);
  assert.throws(() => lib.edit.weather({}, { ...w, hotAtLeastF: 500 }), /Hot threshold/);
});

test("the weather rules are editable", () => {
  const ov = lib.edit.weather({}, {
    coldBelowF: 55, jacketBelowF: 70, hotAtLeastF: 95, jacketItem: "Fleece", sleepingBagRating: false,
    coldClothing: "Balaclava", coldOptional: "Foot warmers", hotOptional: "Cooling towel",
  });
  const l = lib.resolveLibrary(ov);
  const cool = allItems(buildPacking({ activityIds: [], weather: { lowF: 50, highF: 70 }, library: l }));
  assert.ok(cool.includes("Balaclava") && cool.includes("Foot warmers") && cool.includes("Fleece"));
  assert.ok(cool.includes("Sleeping bag"), "the rating rewrite is off");
  assert.ok(!cool.includes("Thermal underwear base layer (top and bottom)"), "the default cold list is replaced");
  const hotDay = allItems(buildPacking({ activityIds: [], weather: { lowF: 75, highF: 96 }, library: l }));
  assert.ok(hotDay.includes("Cooling towel") && !hotDay.includes("Fleece"));
  assert.strictEqual(lib.toEditable(ov).weather.customized, true);
  assert.strictEqual(lib.toEditable(lib.edit.resetWeather(ov)).weather.customized, false);
});

test("packing edits are stored in the data folder and survive a reload", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "campout-packing-"));
  const store = lib.createLibraryStore(dir);
  assert.deepStrictEqual(store.load(), {});
  store.save(lib.edit.base({}, "hygiene", "Toothbrush"));
  assert.deepStrictEqual(lib.createLibraryStore(dir).load().base.hygiene, ["Toothbrush"]);
  fs.writeFileSync(path.join(dir, "campout-packing.json"), "{ not json");
  assert.deepStrictEqual(store.load(), {}, "a damaged file falls back to the defaults instead of crashing");
  fs.rmSync(dir, { recursive: true, force: true });
});

// ───────────────────────────── saving to a folder ────────────────────────

test("saving writes the doc and never overwrites an existing file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "campout-save-"));
  const a = co.save.saveToFolder(dir, "20261113 Backpacking Campout - Packing List.docx", Buffer.from("first"));
  assert.strictEqual(a.fileName, "20261113 Backpacking Campout - Packing List.docx");
  assert.strictEqual(a.renamed, false);
  assert.strictEqual(fs.readFileSync(a.path, "utf8"), "first");

  fs.writeFileSync(a.path, "the leader's edits");                       // edited in Drive afterwards
  const b = co.save.saveToFolder(dir, "20261113 Backpacking Campout - Packing List.docx", Buffer.from("second"));
  assert.strictEqual(b.fileName, "20261113 Backpacking Campout - Packing List (2).docx");
  assert.strictEqual(b.renamed, true);
  assert.strictEqual(fs.readFileSync(a.path, "utf8"), "the leader's edits", "the original must be left alone");
  const c = co.save.saveToFolder(dir, "20261113 Backpacking Campout - Packing List.docx", Buffer.from("third"));
  assert.strictEqual(c.fileName, "20261113 Backpacking Campout - Packing List (3).docx");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("file names are made safe, and bad folders give clear errors", () => {
  assert.strictEqual(co.save.safeFileName("a/b\\c:d*e?.docx"), "a b c d e .docx");
  assert.strictEqual(co.save.safeFileName("../../evil.docx"), "evil.docx");
  assert.strictEqual(co.save.safeFileName("   "), "campout.docx");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "campout-save-"));
  const saved = co.save.saveToFolder(dir, "../../escape.docx", Buffer.from("x"));
  assert.strictEqual(path.dirname(saved.path), dir, "a crafted name can't escape the folder");
  assert.throws(() => co.save.saveToFolder("", "x.docx", Buffer.from("x")), (e) => e.status === 400 && /Choose a save folder/.test(e.message));
  assert.throws(() => co.save.saveToFolder(path.join(dir, "missing"), "x.docx", Buffer.from("x")), (e) => e.status === 400 && /Google Drive for desktop/.test(e.message));
  assert.throws(() => co.save.saveToFolder(saved.path, "x.docx", Buffer.from("x")), /doesn't exist/, "a file is not a folder");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("Google Drive folders are found in the usual places", () => {
  const present = new Set(["G:\\My Drive", "C:\\Users\\sam\\Google Drive"]);
  const win = co.save.findDriveFolders({ platform: "win32", home: "C:\\Users\\sam", exists: (p) => present.has(p) });
  assert.deepStrictEqual(win, ["G:\\My Drive", "C:\\Users\\sam\\Google Drive"]);
  const macDrive = path.posix.join("/Users/sam", "Library", "CloudStorage", "GoogleDrive-sam@example.org", "My Drive");
  const mac = co.save.findDriveFolders({
    platform: "darwin", home: "/Users/sam",
    exists: (p) => p === macDrive,
    readdir: () => ["Dropbox", "GoogleDrive-sam@example.org"],
  });
  assert.deepStrictEqual(mac, [macDrive]);
  assert.deepStrictEqual(co.save.findDriveFolders({ platform: "win32", home: "C:\\Users\\sam", exists: () => false }), []);
});

// ───────────────────────────── schedule ──────────────────────────────────

const SCHED = {
  musterTime: "6:00 PM", departTime: "6:30 PM", eta: "8:00 PM", returnTime: "12:00 PM",
  quietTime: "11:00 PM", musterShort: "Walmart", chatApp: "GroupMe",
  activityItems: ["Biking", "Fishing"],
};

test("a normal weekend follows the Friday-Saturday-Sunday pattern", () => {
  const days = buildSchedule({ ...SCHED, startISO: "2026-12-04", endISO: "2026-12-06" });
  assert.deepStrictEqual(days.map((d) => d.day), ["Friday", "Saturday", "Sunday"]);
  const fri = days[0].items.map((i) => `${i.time} | ${i.text}`);
  assert.deepStrictEqual(fri, [
    "6:00 pm | Meet at Walmart / Load gear",
    "6:30 pm | Depart for campsite",
    "8:00 pm | Arrive and set up camp",
    "11:00 pm | Scouts in tents and quiet (remember it's a park)",
  ]);
  const sat = days[1].items;
  assert.deepStrictEqual(sat.find((i) => i.time === "10:00 am").bullets, ["Biking", "Fishing"]);
  const sun = days[2].items.map((i) => i.text);
  assert.ok(sun.includes("Interfaith worship service / police line"));
  assert.strictEqual(days[2].items.at(-1).time, "~12:00 pm");
  assert.match(days[2].items.at(-1).text, /Arrival at Walmart \(Check GroupMe for updated ETA\)/);
});

test("longer events repeat the middle-day pattern; worship only on a Sunday", () => {
  const thuToSun = buildSchedule({ ...SCHED, startISO: "2026-10-08", endISO: "2026-10-11" });
  assert.deepStrictEqual(thuToSun.map((d) => d.day), ["Thursday", "Friday", "Saturday", "Sunday"]);
  assert.strictEqual(thuToSun[1].items.length, thuToSun[2].items.length);
  assert.ok(thuToSun[3].items.some((i) => /Interfaith/.test(i.text)));

  const friToMon = buildSchedule({ ...SCHED, startISO: "2027-01-15", endISO: "2027-01-18" });
  assert.strictEqual(friToMon.at(-1).day, "Monday");
  assert.ok(!friToMon.at(-1).items.some((i) => /Interfaith/.test(i.text)));
});

test("a single-day event gets a day-trip schedule", () => {
  const days = buildSchedule({ ...SCHED, startISO: "2026-11-07", endISO: "2026-11-07" });
  assert.strictEqual(days.length, 1);
  assert.strictEqual(days[0].day, "Saturday");
});

test("the burn-ban wording only appears when it was stated", () => {
  const evening = (burnBan) => buildSchedule({ ...SCHED, burnBan, startISO: "2026-12-04", endISO: "2026-12-06" })[1]
    .items.find((i) => /Evening/.test(i.text)).text;
  assert.strictEqual(evening("unknown"), "Evening activities");
  assert.match(evening("yes"), /BURN BAN IN EFFECT/);
  assert.match(evening("no"), /NO BURN BAN IN EFFECT/);
});

test("with no activities the blocks say TBD instead of an empty list", () => {
  const days = buildSchedule({ ...SCHED, activityItems: [], startISO: "2026-12-04", endISO: "2026-12-06" });
  assert.strictEqual(days[1].items.find((i) => i.time === "10:00 am").text, "Morning activities - TBD");
});

// ───────────────────────────── packet ────────────────────────────────────

const rowText = (model, label) => {
  const row = model.summary.find((r) => r.label === label);
  return row ? row.parts.map((p) => p.text).join("") : null;
};

test("summary lines match the troop's format", () => {
  const m = co.buildPacket(BASIC, CFG, { now: NOW });
  assert.strictEqual(rowText(m, "Departure"), "11/13 Meet 6:00 PM and leave 6:30 PM at the Anytown Walmart parking lot, Lawn and Garden side.");
  assert.strictEqual(rowText(m, "Return"), "11/15 ~11:00 AM Anytown Walmart parking lot, Lawn and Garden side. Keep an eye on GroupMe as return times can change.");
  assert.strictEqual(rowText(m, "Dress Code"), "Class A partial for travel to and from.");
  assert.strictEqual(rowText(m, "Food"), "Backpack cooking (Scouts will pack and cook their own meals)");
  const dest = m.summary.find((r) => r.label === "Destination");
  assert.strictEqual(dest.parts[0].text, "ETA 8:15 PM ");          // 6:30 PM + 95 min, rounded up to 15
  assert.strictEqual(dest.parts[1].text, "Example Natural Area");
  assert.match(dest.parts[1].href, /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=30\.5,-99\.5$/);
  assert.ok(m.summary.some((r) => r.label === null && /^Campsites for our Troop are 5-8$/.test(r.parts[0].text)));
  assert.strictEqual(m.meta.filename, "20261113 Backpacking Campout - Packing List.docx");
});

test("missing information is flagged, never invented", () => {
  const m = co.buildPacket({ eventName: "Mystery Campout", startDate: "2026-11-13", endDate: "2026-11-15" }, CAMPOUT_DEFAULTS, { now: NOW });
  assert.match(rowText(m, "Destination"), /^ETA TBD TBD/);
  assert.ok(m.summary.some((r) => r.parts[0].text === "Campsites for our Troop are TBD"));
  assert.match(rowText(m, "Return"), /^11\/15 TBD /);
  assert.match(rowText(m, "Departure"), /at the meeting location\.$/);
  assert.ok(m.warnings.length >= 3);
  assert.ok(!m.details.paragraphs[0].includes("after dark"), "no after-dark line without an ETA");
});

test("a late ETA adds the headlamp sentence", () => {
  const m = co.buildPacket({ ...BASIC, driveMinutes: 180 }, CFG, { now: NOW });   // 6:30 + 3h = 9:30 PM
  assert.match(m.details.paragraphs[0], /arriving at camp after dark/);
});

test("an ETA typed by hand wins over the computed one", () => {
  const m = co.buildPacket({ ...BASIC, eta: "9:00 PM" }, CFG, { now: NOW });
  assert.strictEqual(m.summary.find((r) => r.label === "Destination").parts[0].text, "ETA 9:00 PM ");
});

test("details read as one paragraph plus notes, and 'campout' isn't doubled", () => {
  const m = co.buildPacket({ ...BASIC, notes: "First note.\n\nSecond note." }, CFG, { now: NOW });
  assert.match(m.details.paragraphs[0], /^This is the Backpacking Campout\./);
  assert.deepStrictEqual(m.details.paragraphs.slice(1), ["First note.", "Second note."]);
  const other = co.buildPacket({ ...BASIC, eventName: "Lock-in" }, CFG, { now: NOW });
  assert.match(other.details.paragraphs[0], /^This is the Lock-in campout\./);
});

test("the weather line is stamped with the day it was generated", () => {
  const m = co.buildPacket({ ...BASIC, weatherText: "Warm.", forecastUrl: "https://forecast.weather.gov/x" }, CFG, { now: new Date(2026, 7, 24) });
  assert.strictEqual(m.summary.find((r) => r.label === "Weather").parts[0].text, "As of 8/24: Warm. ");
});

test("only web links are accepted as the forecast link", () => {
  const m = co.buildPacket({ ...BASIC, forecastUrl: "javascript:alert(1)" }, CFG, { now: NOW });
  assert.ok(!m.summary.find((r) => r.label === "Weather").parts.some((p) => p.href));
});

test("park warnings become WARNING lines in the summary", () => {
  const m = co.buildPacket({ ...BASIC, venueWarnings: "Lots of mesquite.\nWatch for flats." }, CFG, { now: NOW });
  const warns = m.summary.filter((r) => r.parts[0].text === "WARNING ");
  assert.strictEqual(warns.length, 2);
});

test("bad input is rejected with a 400", () => {
  const status = (raw) => { try { co.buildPacket(raw, CFG); } catch (e) { return e.status; } return null; };
  assert.strictEqual(status({ startDate: "2026-11-13" }), 400);
  assert.strictEqual(status({ eventName: "X", startDate: "nope" }), 400);
  assert.strictEqual(status({ eventName: "X", startDate: "2026-11-13", endDate: "2026-11-12" }), 400);
});

test("directions and map links", () => {
  const url = co.directionsUrl({ lat: 29.5, lon: -98.6 }, { lat: 30.5, lon: -99.5 });
  assert.strictEqual(url, "https://www.google.com/maps/dir/?api=1&origin=29.5%2C-98.6&destination=30.5%2C-99.5&travelmode=driving");
  assert.match(co.directionsUrl({ lat: 29.5, lon: -98.6 }, { text: "1 Trail Rd, Exampleville, TX" }), /destination=1%20Trail%20Rd/);
  assert.strictEqual(co.directionsUrl(null, { lat: 1, lon: 2 }), "");
  assert.strictEqual(co.formatAddress({ line1: "1 Trail Rd", line2: "", city: "Exampleville", state: "TX", zip: "78000" }), "1 Trail Rd, Exampleville, TX 78000");
});

// ───────────────────────────── renderers ─────────────────────────────────

test("the TroopWebHost block covers everything but the packing list, and escapes text", () => {
  const m = co.buildPacket({ ...BASIC, eventName: "Bad <script>alert(1)</script> Campout", notes: "5 < 6 & more" }, CFG, { now: NOW });
  const html = co.renderDetailsHtml(m);
  assert.ok(!html.includes("<script>"));
  assert.match(html, /5 &lt; 6 &amp; more/);
  assert.match(html, /<h3>Summary<\/h3>/);
  assert.match(html, /<h3>Tentative Schedule<\/h3>/);
  assert.ok(!/PACKING LIST|CLOTHING/.test(html));
  const text = co.renderDetailsText(m);
  assert.match(text, /^Summary\n- Departure: /);
  assert.ok(!/CLOTHING/.test(text));
});

test("the Word document is a valid package with the expected content", async (t) => {
  const m = co.buildPacket({ ...BASIC, forecastUrl: "https://forecast.weather.gov/x", weatherText: "Cool." }, CFG, { now: NOW });
  const buf = await co.renderDocx(m);
  assert.strictEqual(buf.slice(0, 2).toString(), "PK");
  let JSZip;
  try { JSZip = require("jszip"); } catch { t.skip("jszip not available"); return; }
  const zip = await JSZip.loadAsync(buf);
  const xml = await zip.file("word/document.xml").async("string");
  for (const needle of ["Backpacking Campout", "Summary", "Tentative Schedule", "PACKING LIST", "Example Natural Area", "Click here for an updated forecast", "___ Compass"]) {
    assert.ok(xml.includes(needle), `document.xml is missing "${needle}"`);
  }
  assert.ok(/w:hyperlink/.test(xml), "links should be real hyperlinks");
  assert.ok(/w:br w:type="page"|w:pageBreakBefore/.test(xml), "the packing list should start a new page");
});

test("the on-screen preview includes the packing list, the TroopWebHost block does not", () => {
  const m = co.buildPacket({ ...BASIC, activities: ["work-on-requirements", "kayaking"], extraPacking: "Hammock <b>" }, CFG, { now: NOW });
  const packing = co.renderPackingHtml(m);
  assert.match(packing, /<h3>Packing List<\/h3>/);
  assert.match(packing, /<strong>CLOTHING<\/strong>/);
  assert.match(packing, /___ Compass/);
  assert.match(packing, /___ Swimwear:/);                 // an item with sub-bullets
  assert.match(packing, /– Secure enough to not shift or fall off/);
  assert.match(packing, /Hammock &lt;b&gt;/, "user text must be escaped");
  assert.ok(!/<b>/.test(packing));
  assert.ok(!/Packing List|CLOTHING/.test(co.renderDetailsHtml(m)), "the TroopWebHost paste must not carry the packing list");
});

// ───────────────────────────── Google Maps links ─────────────────────────

test("reads coordinates from the shapes Google Maps gives out", () => {
  const p = co.maps.parseMapsText;
  assert.deepStrictEqual(p("29.668833505641203, -98.63396368152483"), { lat: 29.668833505641203, lon: -98.63396368152483 });
  // The place pin (!3d/!4d) beats the map-view center (@).
  assert.deepStrictEqual(
    p("https://www.google.com/maps/place/Sample+Park/@30.7500,-98.3800,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!7e2!8m2!3d30.7449!4d-98.3709"),
    { lat: 30.7449, lon: -98.3709 });
  assert.deepStrictEqual(p("https://www.google.com/maps/@30.75,-98.38,15z"), { lat: 30.75, lon: -98.38 });
  assert.deepStrictEqual(p("https://www.google.com/maps?q=30.5,-99.5"), { lat: 30.5, lon: -99.5 });
  assert.deepStrictEqual(p("https://www.google.com/maps/search/?api=1&query=30.5%2C-99.5"), { lat: 30.5, lon: -99.5 });
  assert.deepStrictEqual(p("https://maps.google.com/?ll=30.5,-99.5&z=12"), { lat: 30.5, lon: -99.5 });
  assert.deepStrictEqual(p("https://www.google.com/maps/dir/?api=1&origin=29.5%2C-98.6&destination=30.5%2C-99.5"), { lat: 30.5, lon: -99.5 });
  // No coordinates in the text, or impossible ones.
  assert.strictEqual(p("https://www.google.com/maps/place/Sample+Park"), null);
  assert.strictEqual(p("95, 10"), null);
  assert.strictEqual(p(""), null);
});

test("only Google Maps hosts are recognized", () => {
  const ok = co.maps.isGoogleMapsHost;
  for (const h of ["maps.app.goo.gl", "goo.gl", "google.com", "www.google.com", "maps.google.com"]) assert.ok(ok(h), h);
  for (const h of ["google.com.evil.example", "notgoogle.com", "evil.example", "goo.gl.evil.example"]) assert.ok(!ok(h), h);
});

test("short links are followed to their destination", async () => {
  let asked;
  const fetchImpl = async (url) => {
    asked = url;
    return { url: "https://www.google.com/maps/place/Sample+Park/@30.1,-98.2,17z/data=!8m2!3d30.7449!4d-98.3709", text: async () => "" };
  };
  const c = await co.maps.resolveMapsLink("https://maps.app.goo.gl/abc123", { fetchImpl });
  assert.deepStrictEqual(c, { lat: 30.7449, lon: -98.3709 });
  assert.strictEqual(asked, "https://maps.app.goo.gl/abc123");
});

test("a place page without coordinates in its URL falls back to the page's map preview", async () => {
  const fetchImpl = async () => ({
    url: "https://www.google.com/maps/place/Sample+Park",
    text: async () => '<meta content="https://maps.google.com/maps/api/staticmap?center=30.6100%2C-98.4200&zoom=15">',
  });
  assert.deepStrictEqual(await co.maps.resolveMapsLink("https://maps.app.goo.gl/abc", { fetchImpl }), { lat: 30.61, lon: -98.42 });
});

test("pasted links can't make the server fetch other sites", async () => {
  let called = false;
  const spy = async () => { called = true; return { url: "https://evil.example/", text: async () => "" }; };
  await assert.rejects(co.maps.resolveMapsLink("https://evil.example/maps", { fetchImpl: spy }), /Only Google Maps links/);
  assert.strictEqual(called, false, "must not fetch a non-Google host");
  await assert.rejects(co.maps.resolveMapsLink("file:///etc/passwd", { fetchImpl: spy }), /doesn't look like a Google Maps link/);
  // Even a Google short link that redirects elsewhere is refused.
  await assert.rejects(co.maps.resolveMapsLink("https://maps.app.goo.gl/abc", { fetchImpl: spy }), /isn't Google Maps/);
});

test("link problems produce plain-language errors", async () => {
  await assert.rejects(co.maps.resolveMapsLink(""), /Paste a Google Maps link/);
  await assert.rejects(co.maps.resolveMapsLink("just some words"), /doesn't look like a Google Maps link/);
  const down = async () => { throw new Error("getaddrinfo ENOTFOUND"); };
  await assert.rejects(
    co.maps.resolveMapsLink("https://maps.app.goo.gl/abc", { fetchImpl: down }),
    (err) => err.status === 502 && /Couldn't reach Google Maps/.test(err.message));
  const nothing = async () => ({ url: "https://www.google.com/maps/place/Sample+Park", text: async () => "<html></html>" });
  await assert.rejects(
    co.maps.resolveMapsLink("https://maps.app.goo.gl/abc", { fetchImpl: nothing }),
    /Couldn't find a location in that link/);
});

// ───────────────────────────── drive time ────────────────────────────────

const OSRM_OK = (seconds, meters) => async (url) => ({
  ok: true,
  json: async () => ({ code: "Ok", routes: [{ duration: seconds, distance: meters }], _url: url }),
});

test("drive time is estimated from the routing service and rounded up to 5 minutes", async () => {
  let seen;
  const fetchImpl = async (url) => { seen = url; return OSRM_OK(5701, 152000)(url); };   // 95.02 min, ~94 mi
  const r = await co.routing.estimateDriveTime({ lat: 29.6, lon: -98.6 }, { lat: 30.7, lon: -98.3 }, { fetchImpl });
  assert.deepStrictEqual(r, { minutes: 100, miles: 94 });
  // The service wants longitude first, then latitude.
  assert.match(seen, /\/driving\/-98\.6,29\.6;-98\.3,30\.7\?overview=false$/);
  assert.strictEqual((await co.routing.estimateDriveTime({ lat: 1, lon: 1 }, { lat: 2, lon: 2 }, { fetchImpl: OSRM_OK(1800, 20000) })).minutes, 30);
});

test("drive time problems give plain messages and the right status", async () => {
  const P = { lat: 29.6, lon: -98.6 };
  await assert.rejects(co.routing.estimateDriveTime(null, P), (e) => e.status === 400 && /meeting place/.test(e.message));
  await assert.rejects(co.routing.estimateDriveTime(P, null), (e) => e.status === 400 && /campsite/.test(e.message));
  await assert.rejects(
    co.routing.estimateDriveTime(P, P, { fetchImpl: async () => ({ ok: true, json: async () => ({ code: "NoRoute", routes: [] }) }) }),
    (e) => e.status === 502 && /No driving route/.test(e.message));
  await assert.rejects(
    co.routing.estimateDriveTime(P, P, { fetchImpl: async () => ({ ok: false, status: 429 }) }),
    /Couldn't estimate the drive time \(routing service returned 429\)/);
  await assert.rejects(
    co.routing.estimateDriveTime(P, P, { fetchImpl: async () => { throw new Error("offline"); } }),
    /Use the directions link and type it in/);
});

// ───────────────────────────── weather ───────────────────────────────────

function fakeDaily(years) {
  const time = [], hi = [], lo = [], rain = [];
  for (const y of years) {
    for (const md of ["09-24", "09-25", "09-26", "09-27", "09-28", "06-01"]) {
      time.push(`${y}-${md}`);
      const june = md === "06-01";
      hi.push(june ? 99 : (y % 2 ? 90 : 86));
      lo.push(june ? 75 : 60);
      rain.push(!june && md === "09-26" && y % 2 ? 0.4 : 0);
    }
  }
  return { time, temperature_2m_max: hi, temperature_2m_min: lo, precipitation_sum: rain };
}

test("weather averages only the event's dates", () => {
  const s = co.weather.summarizeDaily(fakeDaily([2019, 2020, 2021, 2022]), "2026-09-25", "2026-09-27");
  assert.strictEqual(s.highF, 88);          // mean of 90 and 86
  assert.strictEqual(s.lowF, 60);
  assert.strictEqual(s.days, 12);           // 3 dates x 4 years; other days excluded
  assert.strictEqual(s.rainPct, 15);        // 2 wet days of 12, rounded to 5
});

test("the date window handles a new-year crossing", () => {
  const win = co.weather.monthDayWindow("2026-12-30", "2027-01-02");
  assert.deepStrictEqual([...win].sort(), ["01-01", "01-02", "12-30", "12-31"]);
});

test("weather text and links", () => {
  const text = co.weather.describeWeather({ highF: 100, lowF: 73, rainPct: 5, years: 10 }, { place: "Burnet, TX", startISO: "2026-08-28", endISO: "2026-08-30" });
  assert.match(text, /^Typical weather near Burnet, TX for 8\/28-8\/30 is very hot, with highs around 100°F and lows near 73°F\./);
  assert.ok(!/rained/.test(text), "no rain sentence at 5%");
  assert.match(text, /Open-Meteo\.com/);
  assert.match(co.weather.describeWeather({ highF: 84, lowF: 61, rainPct: 30, years: 10 }), /rained on about 30% of these dates/);
  assert.strictEqual(co.weather.forecastUrl(29.874, -98.486), "https://forecast.weather.gov/MapClick.php?lat=29.8740&lon=-98.4860");
});

test("fetching weather queries the archive for the right span and copes with failures", async () => {
  let seen;
  const okFetch = async (url) => { seen = new URL(url); return { ok: true, json: async () => ({ daily: fakeDaily([2019, 2020]) }) }; };
  const w = await co.weather.fetchTypicalWeather({ lat: 30.5, lon: -99.5, startISO: "2026-09-25", endISO: "2026-09-27", now: NOW, fetchImpl: okFetch });
  assert.strictEqual(w.highF, 88);
  assert.strictEqual(seen.searchParams.get("start_date"), "2016-01-01");
  assert.strictEqual(seen.searchParams.get("end_date"), "2025-12-31");
  assert.strictEqual(seen.searchParams.get("temperature_unit"), "fahrenheit");

  await assert.rejects(
    co.weather.fetchTypicalWeather({ lat: 1, lon: 2, startISO: "2026-09-25", endISO: "2026-09-27", now: NOW, fetchImpl: async () => ({ ok: false, status: 503 }) }),
    /Couldn't get typical weather/);
  await assert.rejects(
    co.weather.fetchTypicalWeather({ lat: NaN, lon: 2, startISO: "2026-09-25", endISO: "2026-09-27" }),
    /latitude and longitude/);
});

// ───────────────────────────── TroopWebHost normalization ────────────────

test("event names are tidied", () => {
  const c = co.twh.cleanEventName;
  assert.strictEqual(c("TBD McGimsey Climbing Campout"), "McGimsey Climbing Campout");
  assert.strictEqual(c("Pioneering/Geology Campout."), "Pioneering/Geology Campout");
  assert.strictEqual(c("  Bear   Creek   Mega Weekend. "), "Bear Creek Mega Weekend");
  assert.strictEqual(c("TBA: Lock-in"), "Lock-in");
});

test("picks the next campouts, soonest first, skipping ended ones and other types", () => {
  const row = (id, type, start, end, name = `Event ${id}`) => ({ id, type, name, location: "", start, end });
  const rows = [
    row("1", "Meeting", "09/21/26 7:00 PM", "09/21/26 8:30 PM"),
    row("2", "Campout", "09/18/26 6:30 PM", "09/19/26 12:00 PM"),   // already over
    row("3", "Campout", "11/13/26 10:00 AM", "11/15/26 11:00 AM"),
    row("4", "Campout", "09/25/26 7:30 PM", "09/27/26 12:30 PM"),
    row("5", "Council Event", "10/02/26 6:00 PM", "10/04/26 12:00 PM"),
    row("6", "Campout", "10/08/26 6:00 PM", "10/11/26 12:00 PM"),
    row("7", "Campout", "12/04/26 10:00 AM", "12/06/26 11:00 AM"),
    row("8", "campout ", "bad date", "x"),
  ];
  const picked = co.twh.pickUpcomingCampouts(rows, { now: NOW, limit: 3 });
  assert.deepStrictEqual(picked.map((e) => e.id), ["4", "6", "3"]);
  assert.strictEqual(picked[0].startISO, "2026-09-25");
  assert.strictEqual(picked[0].endMinutes, 12 * 60 + 30);
  // A campout that ends today still counts.
  assert.strictEqual(co.twh.pickUpcomingCampouts([row("9", "Campout", "09/19/26 6:00 PM", "09/20/26 11:00 AM")], { now: NOW }).length, 1);
});

test("description HTML becomes plain paragraphs", () => {
  const html = '<p>**Council Event**</p>\n\n<p>Cost is $30 &amp; food.<br>Bring a <strong>headlamp</strong>.</p><ul><li>One</li><li>Two</li></ul>';
  assert.deepStrictEqual(co.twh.htmlToParagraphs(html), [
    "**Council Event**",
    "Cost is $30 & food.\nBring a headlamp.",
    "• One",                                // each bullet is its own paragraph, which Word renders cleanly
    "• Two",
  ]);
  assert.deepStrictEqual(co.twh.htmlToParagraphs(null), []);
});

test("coordinates parse, and bad ones are refused", () => {
  assert.deepStrictEqual(co.twh.parseCoordinates("30.0613504, -99.4257963"), { lat: 30.0613504, lon: -99.4257963 });
  assert.deepStrictEqual(co.twh.parseCoordinates("29.668833505641203,-98.63396368152483"), { lat: 29.668833505641203, lon: -98.63396368152483 });
  assert.strictEqual(co.twh.parseCoordinates("95, 10"), null);
  assert.strictEqual(co.twh.parseCoordinates(""), null);
});

test("ids in TroopWebHost URLs must be numeric", () => {
  assert.match(co.twh.eventUrl("1206"), /Form_ID=259&ID=1206&Stack=2$/);
  assert.match(co.twh.locationUrl("6"), /Form_ID=180&ID=6&Stack=3$/);
  assert.throws(() => co.twh.eventUrl("1206&x=1"), /Not a valid TroopWebHost id/);
});

// ───────────────────────────── in-browser extractors ─────────────────────

let browser = null;
let browserSkip = null;
test.before(async () => {
  try {
    const { chromium } = require("playwright");
    if (!fs.existsSync(chromium.executablePath())) throw new Error("Chromium isn't installed");
    browser = await chromium.launch({ headless: true });
  } catch (err) {
    browserSkip = err.message;
  }
});
test.after(async () => { if (browser) await browser.close(); });

async function extract(fixture, fn) {
  const page = await browser.newPage();
  try {
    await page.setContent(fs.readFileSync(path.join(FIXTURES, fixture), "utf8"));
    return await page.evaluate(fn);
  } finally {
    await page.close();
  }
}

test("reads the event list table", async (t) => {
  if (browserSkip) return t.skip(browserSkip);
  const raw = await extract("events-list.html", co.twh.extractEventList);
  assert.strictEqual(raw.ok, true);
  assert.strictEqual(raw.rows.length, 9);
  assert.deepStrictEqual(raw.rows[2], {
    id: "2002", type: "Campout", name: "Water Sports Campout.", location: "Sample State Park",
    departingFrom: "", start: "09/25/26 7:30 PM", end: "09/27/26 12:30 PM",
  });
  assert.strictEqual(raw.rows[8].name, "");            // a nameless event still parses
  const picked = co.twh.pickUpcomingCampouts(raw.rows, { now: NOW, limit: 3 });
  assert.deepStrictEqual(picked.map((e) => e.name), ["Water Sports Campout", "Backpacking Campout", "Climbing Campout"]);
});

test("reports a missing event table instead of guessing", async (t) => {
  if (browserSkip) return t.skip(browserSkip);
  const page = await browser.newPage();
  try {
    await page.setContent("<html><body><a href='logoff'>Log Off</a><p>Something else</p></body></html>");
    const raw = await page.evaluate(co.twh.extractEventList);
    assert.strictEqual(raw.ok, false);
  } finally {
    await page.close();
  }
});

test("reads the event fields and description, and nothing from the attendee area", async (t) => {
  if (browserSkip) return t.skip(browserSkip);
  const raw = await extract("event-detail.html", co.twh.extractEventDetail);
  assert.strictEqual(raw.ok, true);
  assert.strictEqual(raw.locationId, "77");
  assert.strictEqual(raw.fields.name, "Water Sports Campout.");
  assert.strictEqual(raw.fields.start, "09/25/26 7:30 PM");
  assert.strictEqual(raw.fields.signUpDeadline, "09/21/2026");

  // Privacy: nothing from below the first data grid may come back, in any form.
  const dump = JSON.stringify(raw);
  for (const secret of ["Zzz", "zzz", "Testperson", "1933.11", "LATE-DESCRIPTION", "LATE-NAME", "Participating Adults"]) {
    assert.ok(!dump.includes(secret), `extractor leaked "${secret}"`);
  }

  const event = co.twh.normalizeEventDetail(raw);
  assert.strictEqual(event.name, "Water Sports Campout");
  assert.strictEqual(event.startISO, "2026-09-25");
  assert.strictEqual(event.endMinutes, 12 * 60 + 30);
  assert.strictEqual(event.signUpDeadlineISO, "2026-09-21");
  assert.strictEqual(event.tourPermitSubmitted, false);
  assert.deepStrictEqual(event.notes, [
    "**This is a Council Sponsored Event**",
    "We need to register as a Troop.",
    "Cost is $30 per person + food. Bring a headlamp & water.",
  ]);
});

test("reads the location, including address lines and map pin", async (t) => {
  if (browserSkip) return t.skip(browserSkip);
  const raw = await extract("location-detail.html", co.twh.extractLocation);
  assert.strictEqual(raw.ok, true);
  const loc = co.twh.normalizeLocation(raw);
  assert.strictEqual(loc.name, "Sample State Park");
  assert.strictEqual(loc.website, "http://example.org/park");
  assert.deepStrictEqual(loc.address, { line1: "123 Example Road", line2: "Suite 4", city: "Exampleville", state: "TX", zip: "78000" });
  assert.strictEqual(loc.lat, 30.5);
  assert.strictEqual(loc.lon, -99.5);
  assert.match(loc.description, /^A pretty park\.\n\nTake Highway 1 west\.$/);
  assert.strictEqual(co.formatAddress(loc.address), "123 Example Road, Suite 4, Exampleville, TX 78000");
});

// ───────────────────────────── park notes store ──────────────────────────

test("park notes are remembered per park", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "campout-venues-"));
  const store = co.venues.createStore(dir);
  assert.deepStrictEqual(store.get("twh:6"), { driveMinutes: null, warnings: [] });
  store.put("twh:6", { driveMinutes: "95", warnings: "Lots of mesquite.\n\nWatch for flats.\n" });
  assert.deepStrictEqual(store.get("twh:6"), { driveMinutes: 95, warnings: ["Lots of mesquite.", "Watch for flats."] });
  store.put("twh:6", { driveMinutes: "" });                   // clearing the time keeps the warnings
  assert.deepStrictEqual(store.get("twh:6"), { driveMinutes: null, warnings: ["Lots of mesquite.", "Watch for flats."] });
  assert.strictEqual(co.venues.venueKey({ twhLocationId: "6", name: "X" }), "twh:6");
  assert.strictEqual(co.venues.venueKey({ name: "Sample State Park!" }), "name:sample-state-park");
  assert.strictEqual(co.venues.venueKey({}), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ───────────────────────────── settings ──────────────────────────────────

test("campout settings accept only known keys and numeric coordinates", () => {
  const out = sanitizeCampout({ musterName: "  Lot A  ", musterLat: "29.66", musterMapUrl: " https://maps.app.goo.gl/x ", bogus: "x" }, CAMPOUT_DEFAULTS);
  assert.strictEqual(out.musterName, "Lot A");
  assert.strictEqual(out.musterLat, "29.66");
  assert.strictEqual(out.musterMapUrl, "https://maps.app.goo.gl/x");
  assert.throws(() => sanitizeCampout({ musterMapUrl: "x".repeat(2001) }, CAMPOUT_DEFAULTS), /too long/);
  assert.ok(!("bogus" in out));
  assert.throws(() => sanitizeCampout({ musterLat: "north" }, CAMPOUT_DEFAULTS), /Latitude must be a number/);
  assert.strictEqual(sanitizeCampout({ musterLon: "" }, { ...CAMPOUT_DEFAULTS, musterLon: "1" }).musterLon, "");
});

// ───────────────────────────── HTTP routes ───────────────────────────────

async function withServer(fn) {
  const express = require("express");
  const app = express();
  app.use(express.json());
  app.use("/api/campouts", require("../routes/campouts"));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    await fn(`http://127.0.0.1:${server.address().port}/api/campouts`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("routes: status, validation, preview, docx", async () => {
  await withServer(async (base) => {
    const status = await (await fetch(`${base}/status`)).json();
    assert.ok(Array.isArray(status.activities) && status.activities.length > 5);
    assert.ok(status.activities.find((a) => a.id === "cycling").saturday.includes("Biking"));
    assert.strictEqual(status.twhConnected, false);

    // Not connected: a clear, actionable 401 rather than a crash.
    const events = await fetch(`${base}/events`);
    assert.strictEqual(events.status, 401);
    assert.strictEqual((await events.json()).needsLogin, true);

    // Weather needs coordinates.
    assert.strictEqual((await post(`${base}/weather`, { lat: "", lon: "" })).status, 400);

    // Drive time needs a campsite (and a meeting place); without one it's a clear 400, not a crash.
    const noDest = await post(`${base}/drive-time`, { lat: "", lon: "" });
    assert.strictEqual(noDest.status, 400);
    assert.ok((await noDest.json()).error.length > 10);

    // Directions: a link is only built when the meeting place is known.
    const dir = await (await post(`${base}/directions`, { lat: 30.5, lon: -99.5 })).json();
    assert.ok(typeof dir.url === "string");

    // Bad packet input -> 400 with the reason.
    const bad = await post(`${base}/preview`, { eventName: "X" });
    assert.strictEqual(bad.status, 400);
    assert.match((await bad.json()).error, /start date/);

    // Pasted map links: coordinates come straight out, garbage and foreign hosts are refused.
    const link = await post(`${base}/resolve-link`, { text: "https://www.google.com/maps/@30.75,-98.38,15z" });
    assert.deepStrictEqual(await link.json(), { lat: 30.75, lon: -98.38 });
    const foreign = await post(`${base}/resolve-link`, { text: "https://evil.example/x" });
    assert.strictEqual(foreign.status, 400);
    assert.match((await foreign.json()).error, /Only Google Maps links/);
    assert.strictEqual((await post(`${base}/resolve-link`, {})).status, 400);

    const prev = await (await post(`${base}/preview`, { ...BASIC })).json();
    assert.match(prev.html, /<h3>Summary<\/h3>/);
    assert.match(prev.packingHtml, /<h3>Packing List<\/h3>/);
    assert.ok(!/Packing List/.test(prev.html));
    assert.strictEqual(prev.filename, "20261113 Backpacking Campout - Packing List.docx");

    // Saving needs a folder; with none set it's a clear 400 that says what to do.
    const noFolder = await post(`${base}/save`, { ...BASIC });
    assert.strictEqual(noFolder.status, 400);
    assert.match((await noFolder.json()).error, /Choose a save folder/);

    const docx = await post(`${base}/docx`, { ...BASIC });
    assert.strictEqual(docx.status, 200);
    assert.match(docx.headers.get("content-type"), /wordprocessingml/);
    assert.strictEqual(decodeURIComponent(docx.headers.get("x-packet-filename")), "20261113 Backpacking Campout - Packing List.docx");
    assert.strictEqual(Buffer.from(await docx.arrayBuffer()).slice(0, 2).toString(), "PK");
  });
});

test("routes: the packing library editor and saving into a folder", async () => {
  const settings = require("../settings");
  const JSON_HEADERS = { "Content-Type": "application/json" };
  const send = (method, url, body) => fetch(url, { method, headers: JSON_HEADERS, body: body === undefined ? undefined : JSON.stringify(body) });

  await withServer(async (base) => {
    // Editor view: plain-text lists, none customized yet.
    const first = (await (await fetch(`${base}/library`)).json()).library;
    assert.ok(first.base.clothing.text.includes("Socks x{n}"));
    assert.strictEqual(first.base.clothing.customized, false);
    assert.strictEqual(first.activities.length, co.ACTIVITY_IDS.length);

    // An edit applies to the very next packet.
    const put = await send("PUT", `${base}/library/base/clothing`, { text: "Boots\nSuspenders" });
    assert.strictEqual(put.status, 200);
    assert.strictEqual((await put.json()).library.base.clothing.customized, true);
    const prev = await (await post(`${base}/preview`, { ...BASIC })).json();
    assert.match(prev.packingHtml, /___ Suspenders/);
    assert.ok(!/___ Belt/.test(prev.packingHtml));

    // A custom activity shows up in the page's activity list.
    const created = await send("POST", `${base}/library/activities`, { label: "Archery", keywords: "archery", items: "Arm guard" });
    assert.strictEqual(created.status, 200);
    assert.strictEqual((await created.json()).id, "custom-archery");
    const status = await (await fetch(`${base}/status`)).json();
    assert.ok(status.activities.some((a) => a.id === "custom-archery" && a.custom));

    // Bad edits are refused with the reason.
    const badList = await send("PUT", `${base}/library/base/nonsense`, { text: "x" });
    assert.strictEqual(badList.status, 400);
    const noName = await send("POST", `${base}/library/activities`, { label: "" });
    assert.strictEqual(noName.status, 400);
    assert.match((await noName.json()).error, /name/);

    // Reset / delete put things back.
    const reset = await (await send("DELETE", `${base}/library/base/clothing`)).json();
    assert.strictEqual(reset.library.base.clothing.customized, false);
    const del = await (await send("DELETE", `${base}/library/activities/custom-archery`)).json();
    assert.ok(!del.library.activities.some((a) => a.id === "custom-archery"));

    // Saving into the folder from settings (the leader's Google Drive folder).
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "campout-drive-"));
    try {
      settings.save({ campout: { saveFolder: folder } });
      assert.strictEqual((await (await fetch(`${base}/save-folders`)).json()).configured, folder);

      const saved = await (await post(`${base}/save`, { ...BASIC })).json();
      assert.strictEqual(saved.fileName, "20261113 Backpacking Campout - Packing List.docx");
      assert.strictEqual(saved.renamed, false);
      assert.strictEqual(fs.readFileSync(path.join(folder, saved.fileName)).slice(0, 2).toString(), "PK");

      const again = await (await post(`${base}/save`, { ...BASIC })).json();
      assert.strictEqual(again.renamed, true);
      assert.strictEqual(again.fileName, "20261113 Backpacking Campout - Packing List (2).docx");
      assert.strictEqual(fs.readdirSync(folder).length, 2);

      settings.save({ campout: { saveFolder: path.join(folder, "gone") } });
      const missing = await post(`${base}/save`, { ...BASIC });
      assert.strictEqual(missing.status, 400);
      assert.match((await missing.json()).error, /Google Drive for desktop/);
    } finally {
      settings.save({ campout: { saveFolder: "" } });
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});

test.after(() => { fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true }); });
