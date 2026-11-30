"use strict";

/**
 * Date/time helpers for the Campout Packet.
 *
 * Dates travel through this feature as ISO "YYYY-MM-DD" strings and times as
 * minutes since midnight, so nothing depends on the machine's time zone.
 */

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const pad2 = (n) => String(n).padStart(2, "0");

function parseISODate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return { y, m: mo, d };
}

function toISO({ y, m, d }) {
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

function dateOf(iso) {
  const p = parseISODate(iso);
  return p ? new Date(p.y, p.m - 1, p.d) : null;
}

function weekdayName(iso) {
  const dt = dateOf(iso);
  return dt ? DAY_NAMES[dt.getDay()] : "";
}

function addDays(iso, n) {
  const dt = dateOf(iso);
  dt.setDate(dt.getDate() + n);
  return toISO({ y: dt.getFullYear(), m: dt.getMonth() + 1, d: dt.getDate() });
}

/** Whole days from a to b (b - a). Uses UTC so daylight saving can't skew it. */
function daysBetween(a, b) {
  const pa = parseISODate(a), pb = parseISODate(b);
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86400000);
}

/** "2026-09-25" -> "9/25" (the format the troop's documents use). */
function fmtMD(iso) {
  const p = parseISODate(iso);
  return p ? `${p.m}/${p.d}` : "";
}

/** "2026-09-25" -> "20260925" */
function compactDate(iso) {
  const p = parseISODate(iso);
  return p ? `${p.y}${pad2(p.m)}${pad2(p.d)}` : "";
}

/**
 * "6:30 PM", "6 pm", "18:30" -> minutes since midnight, or null.
 */
function parseTimeOfDay(str) {
  const s = String(str || "").trim();
  let m = /^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m?\.?$/i.exec(s);
  if (m) {
    let h = Number(m[1]);
    const min = m[2] ? Number(m[2]) : 0;
    if (h < 1 || h > 12 || min > 59) return null;
    if (/p/i.test(m[3])) { if (h !== 12) h += 12; } else if (h === 12) { h = 0; }
    return h * 60 + min;
  }
  m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (m) {
    const h = Number(m[1]), min = Number(m[2]);
    if (h > 23 || min > 59) return null;
    return h * 60 + min;
  }
  return null;
}

/** Minutes since midnight -> "6:30 PM" (or "6:30 pm" with { lower: true }). */
function fmtTimeOfDay(mins, { lower = false } = {}) {
  const t = ((Math.round(mins) % 1440) + 1440) % 1440;
  const h = Math.floor(t / 60), min = t % 60;
  const out = `${h % 12 || 12}:${pad2(min)} ${h >= 12 ? "PM" : "AM"}`;
  return lower ? out.toLowerCase() : out;
}

/** Round minutes up to the next multiple of `step`. */
function roundUpTo(mins, step) {
  return Math.ceil(mins / step) * step;
}

/**
 * TroopWebHost date strings: "09/25/26 7:30 PM", "10/09/26", "09/21/2026".
 * Returns { iso, minutes } (minutes null when no time was given) or null.
 */
function parseTwhDateTime(str) {
  const m = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})(?:\s+(\d{1,2}:\d{2}\s*[AP]M))?\s*$/i.exec(String(str || ""));
  if (!m) return null;
  let y = Number(m[3]);
  if (y < 100) y += 2000;
  const iso = toISO({ y, m: Number(m[1]), d: Number(m[2]) });
  if (!parseISODate(iso)) return null;
  return { iso, minutes: m[4] ? parseTimeOfDay(m[4]) : null };
}

module.exports = {
  DAY_NAMES, parseISODate, toISO, dateOf, weekdayName, addDays, daysBetween,
  fmtMD, compactDate, parseTimeOfDay, fmtTimeOfDay, roundUpTo, parseTwhDateTime,
};
