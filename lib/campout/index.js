"use strict";

/**
 * Campout Packet: the parent info sheet + packing list for a campout.
 *
 * Reads the upcoming campouts from TroopWebHost (event and location details
 * only - never attendees), adds what TroopWebHost doesn't have (campsites,
 * drive time, weather), and renders a Word document plus a copy-paste block
 * for the TroopWebHost event description.
 */

const activities = require("./activities");
const packet = require("./packet");
const twh = require("./twh");
const weather = require("./weather");
const venues = require("./venues");
const maps = require("./maps");
const routing = require("./routing");
const library = require("./library");
const save = require("./save");
const { renderDocx } = require("./render-docx");
const { renderDetailsHtml, renderDetailsText, renderPackingHtml } = require("./render-html");

module.exports = {
  ...packet,
  ...activities,
  twh,
  weather,
  venues,
  maps,
  routing,
  library,
  save,
  renderDocx,
  renderDetailsHtml,
  renderDetailsText,
  renderPackingHtml,
};
