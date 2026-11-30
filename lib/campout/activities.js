"use strict";

/**
 * Activity catalog for the Campout Packet.
 *
 * Rather than one rigid template per campout type, each activity contributes a
 * little of everything it affects: gear for the packing list, a bullet for the
 * Saturday schedule, sentences for the Details section. The picker guesses
 * activities from the event name (see guessActivities) and the user can tick
 * or untick any of them - so an event that doesn't fit a usual type just gets
 * the closest mix, instead of nothing.
 *
 * These are the DEFAULTS. The leader can edit any of them, and add their own,
 * in the packing list editor; those edits are stored separately and merged in
 * by library.js. Item text may use {n} (number of nights, at least 2) and
 * {nights}, e.g. "Socks x{n}".
 *
 * Wording comes from the troop's own past packing lists. Items are either a
 * string or { text, sub: [strings] } (sub-items print indented beneath).
 *
 * Fields per activity (all optional except label):
 *   label      - shown in the activity checklist
 *   saturday   - bullet(s) for the "Choose your own adventure" blocks
 *   details    - sentence(s) for the Details section
 *   outing     - bullets for "Outing Specific Information"
 *   items      - gear for CAMP OUT SPECIFIC ITEMS (or `section` if given)
 *   section    - own titled packing section instead of CAMP OUT SPECIFIC ITEMS
 *   clothing / equipment / optional - extra gear for those base sections
 *   replace    - { "base item": "replacement text" } swaps a base item
 *   remove     - base items to drop (matched like dedupe keys)
 *   food       - default "Food:" line for the Summary
 *   footer     - text printed at the very end of the packing list
 */

const SUN_ITEMS = [
  "Sunscreen (MANDATORY)",
  "Bug spray (MANDATORY)",
  "Aloe or sunburn cream",
];

const SWIMWEAR = {
  text: "Swimwear",
  sub: [
    "Clean",
    "Designed as swimwear",
    "Appropriate to the activity",
    "Secure enough to not shift or fall off while participating",
    "Long sleeve rash guard / sun shirt strongly recommended (life vests will chafe)",
  ],
};

const SNACK_IDEAS =
  "SNACK FOOD SUGGESTION IDEAS: Freeze dried Mountain House/Backpackers Pantry, Trail Mix (nuts, seeds, " +
  "dried fruit, M&Ms), Hot chocolate/cider/coffee/Gatorade powder, Dried fruit (apples, raisins, pears, " +
  "peaches, bananas, strawberry, cranberry, figs), Instant Oatmeal, Jerky/Cooked Bacon Pack, Power " +
  "bars/granola bars, Granola/Dry Cereal, Seaweed, Goldfish Crackers, Ramen noodles, Lipton Soup Mix " +
  "Packets, string cheese, Chewing gum, Nuts, Pop Tarts, Licorice sticks, Hard Candy";

const ACTIVITIES = {
  "work-on-requirements": {
    label: "Work on requirements",
    saturday: ["Work on requirements"],
    details: ["Scouts should bring their scout books and merit badge material."],
  },

  "totin-chip": {
    label: "Totin' Chip",
    saturday: ["Totin' Chip"],
  },

  "boards-of-review": {
    label: "Boards of Review",
    saturday: ["Boards of Review"],
    details: [
      "Scouts should bring their scout books and merit badge material that needs sign off as we will be " +
      "conducting boards of review during this campout.",
    ],
  },

  "skills": {
    label: "Scout skills instruction",
    saturday: ["Scout skills instruction"],
  },

  "geocaching": {
    label: "Geocaching / orienteering",
    saturday: ["Geocaching"],
    items: [{ text: "Cellphone with service", sub: ["Geocaching app installed"] }],
  },

  "water-sports": {
    label: "Water sports",
    saturday: ["Water sports"],
    details: [
      "Saturday morning we will want to get an early start for breakfast to maximize our time on the water.",
    ],
    outing: [
      "If you have a life vest that fits your scout, label it and bring it. (Make sure it is USCG approved.)",
      "If you have a very young or small framed scout, you may want to invest in a life jacket. We will " +
        "have some to lend but not always the proper size.",
      "If you wear glasses or sunglasses, use a keeper strap (we've lost many a prescription glasses).",
    ],
    items: [
      "Water shoes (Not Crocs!)",
      SWIMWEAR,
      "Life jacket (US Coast Guard approved)",
      "Keeper strap if you have glasses",
      ...SUN_ITEMS,
      "Fishing gear (optional)",
      "Towel",
    ],
  },

  "tubing": {
    label: "Tubing",
    saturday: ["Tubing"],
    items: [
      "Water shoes (Not Crocs!)",
      SWIMWEAR,
      "Life jacket (US Coast Guard approved)",
      "Carabiner (to attach water bottle to tube)",
      "Keeper strap if you have glasses",
      ...SUN_ITEMS,
      "Towel",
    ],
    outing: [
      "If you wear glasses or sunglasses, use a keeper strap (we've lost many a prescription glasses).",
    ],
  },

  "kayaking": {
    label: "Kayaking / canoeing",
    saturday: ["Kayaking / canoeing"],
    details: [
      "Remind your scout that they shouldn't take anything on the canoe they aren't willing to lose. " +
      "Scouts with glasses should have a keeper strap.",
    ],
    items: [
      "Kayak and paddles (if not renting)",
      "Life jacket (US Coast Guard approved)",
      "Dry bag",
      "Water shoes (Not Crocs!)",
      SWIMWEAR,
      "Keeper strap if you have glasses",
      "Cellphone with service",
      ...SUN_ITEMS,
      "Towel",
    ],
  },

  "fishing": {
    label: "Fishing",
    saturday: ["Fishing"],
    details: ["Anyone planning on fishing should have a fishing license if they are 17 or older."],
    items: ["Fishing gear (optional)"],
  },

  "charter-fishing": {
    label: "Charter fishing",
    saturday: ["Charter fishing"],
    details: [
      "You will not need any fishing equipment to participate in the charter fishing. If you have fish " +
      "cleaning supplies, please bring them as there will be lots of fish to clean.",
    ],
    outing: [
      "Anyone 17 and up will require a fishing license.",
      "If you are prone to seasickness or have never been on a boat in open water, talk to your doctor " +
        "about medication beforehand. Once you get on the boat, you're on until it returns.",
    ],
    section: "FISHING ITEMS",
    items: [
      "Seasickness medication (as advised by your doctor)",
      "Spending money (for meals on the road)",
      "Gloves (optional)",
      ...SUN_ITEMS,
      "Fillet knife",
      "Fish cleaver",
      "Fish descaler",
      "Large cutting board",
    ],
  },

  "backpacking": {
    label: "Backpacking",
    saturday: ["Backpacking hike"],
    details: [
      "This is a backpacking campout. Scouts must only bring items that they can carry to the campsite in " +
      "their backpacks. Everything must fit in or on your backpack, so please use the packing list below.",
      "Each person will be responsible for carrying 100% of their WATER for the entire trip, including " +
      "cooking (6-8 liters per person). The total weight of whatever you decide you need to carry should " +
      "not exceed 30% of your total body weight.",
      "NO COTTON UNDERWEAR, COTTON SOCKS, or COTTON SHIRTS - cotton causes chafing and makes you colder. " +
      "Think layers: the ability to peel off and add on layers will make you far more comfortable.",
    ],
    food: "Backpack cooking (Scouts will pack and cook their own meals)",
    clothing: [
      "Liner socks (wool or silk) (2 pair recommended)",
      "Cold weather cap",
      "Thermal underwear base layer (top and bottom)",
      "Fleece coat",
      "Ultralight thermal coat (not bulky)",
      "Gloves (mittens > finger style)",
    ],
    replace: {
      "Long pants": "Long pants - synthetic quick dry, no jeans",
    },
    remove: ["Work gloves", "Camp chair"],
    equipment: [
      "Printed map",
      "Hiking backpack (not a school bag) 65 L minimum",
      "Backpack rain cover",
      "Water containers (camelback and/or Nalgene style) - 5 liters MINIMUM, 6-8 better",
    ],
    items: [
      "Backpacking stove (lightweight)",
      "Lighter/matches",
      "Any cookware you will need",
      "All food and snacks (see below for food ideas)",
      "Dehydrated meals",
      "Hot beverage mixes",
      "Trail snacks",
      "Condiments (optional)",
      "Cellphone with service",
      ...SUN_ITEMS,
    ],
    optional: [
      "Hand warmers (optional)",
      "Thermal blanket (optional)",
      "Ultralight camp chair, but only if you are going to carry it (optional)",
      "Water filter (optional)",
    ],
    footer: SNACK_IDEAS,
  },

  "wilderness": {
    label: "Wilderness survival / pioneering",
    saturday: ["Wilderness survival / pioneering skills"],
    details: ["Scouts should bring their scout books and merit badge material."],
    food: "Hybrid backpack / patrol cooking - bring your own food and cooking equipment",
    equipment: ["Printed map"],
    items: [
      "Backpacking stove (lightweight)",
      "Lighter/matches",
      "Any cookware you will need",
      "All food and snacks (see below for food ideas)",
      "Dehydrated meals",
      "Hot beverage mixes",
      "Trail snacks",
      "Condiments (optional)",
      "Cellphone with service",
      "Rope (natural fiber)",
      "Paracord",
      "Hand or pruning saw",
      ...SUN_ITEMS,
    ],
    optional: ["Water filter (optional)"],
    footer: SNACK_IDEAS,
  },

  "cycling": {
    label: "Cycling",
    saturday: ["Biking"],
    section: "CYCLING ITEMS",
    items: [
      "Bicycle",
      "Helmet (MANDATORY)",
      "Gloves (optional)",
      "Extra inner tubes that fit your bike (recommended)",
      "Backpack that will hold your water on the bike trail",
    ],
  },

  "bbq": {
    label: "BBQ / troop cooking",
    saturday: ["BBQ food prep"],
    details: [
      "We will be cooking many meats and the patrols will be making sides and desserts.",
    ],
    food: "Troop cooking with patrol sides",
  },

  "climbing": {
    label: "Climbing",
    saturday: ["Climbing"],
  },

  "beach": {
    label: "Beach",
    saturday: ["Beach activities"],
    section: "BEACH ITEMS",
    items: [
      ...SUN_ITEMS,
      "Water shoes",
      "Towel",
      "Swimwear",
      "Fishing equipment (optional)",
    ],
  },
};

const ACTIVITY_IDS = Object.keys(ACTIVITIES);

// Event-name keywords -> activities. Patterns are matched against the
// lowercased event name; several can match (e.g. "BBQ and Biking").
const KEYWORDS = [
  [/\btub(e|es|ing)\b/,                          ["tubing"]],
  [/water\s*sport|wakeboard|water\s*ski|\bswim/,  ["water-sports"]],
  [/kayak|canoe|paddl/,                          ["kayaking"]],
  [/charter/,                                    ["charter-fishing"]],
  [/\bfish/,                                     ["fishing"]],
  [/backpack|\bhik(e|ing)\b|\btrek\b/,           ["backpacking"]],
  [/cave|survival|wilderness|pioneer|geolog/,    ["wilderness"]],
  [/\bbik(e|es|ing)\b|cycl/,                     ["cycling"]],
  [/bbq|barbecue|barbeque/,                      ["bbq"]],
  [/climb|rappel|belay/,                         ["climbing"]],
  [/beach|island|seashore|\bcoast/,              ["beach"]],
  [/geocach|orienteer/,                          ["geocaching"]],
  [/\bskills?\b/,                                ["skills"]],
];

/**
 * Guess activities from the event name. Always includes
 * "work-on-requirements" (the troop tells Scouts to bring their books to
 * every campout); the user can untick it.
 */
function guessActivities(eventName, library) {
  const acts = library ? library.activities : ACTIVITIES;
  const ids = Object.keys(acts);
  const name = String(eventName || "").toLowerCase();
  const found = new Set();
  if (acts["work-on-requirements"]) found.add("work-on-requirements");
  for (const [re, list] of KEYWORDS) {
    if (re.test(name)) list.forEach((id) => { if (acts[id]) found.add(id); });
  }
  // Words the leader added to an activity (or a custom activity) in the editor.
  for (const id of ids) {
    for (const kw of acts[id].keywords || []) {
      if (kw && name.includes(String(kw).toLowerCase())) found.add(id);
    }
  }
  // Charter fishing already covers fishing.
  if (found.has("charter-fishing")) found.delete("fishing");
  return ids.filter((id) => found.has(id));
}

/** Catalog in the shape the UI needs. */
function catalog(library) {
  const acts = library ? library.activities : ACTIVITIES;
  return Object.keys(acts).map((id) => ({
    id,
    label: acts[id].label,
    saturday: acts[id].saturday || [],
    food: acts[id].food || "",
    custom: !!acts[id].custom,
  }));
}

module.exports = { ACTIVITIES, ACTIVITY_IDS, guessActivities, catalog, SUN_ITEMS };
