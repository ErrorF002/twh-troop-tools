"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

/**
 * Saving the finished Word document into a folder the leader chose - normally
 * their Google Drive folder, so it syncs to Drive without a manual upload.
 *
 * A signed-in browser isn't enough for an app to write to Google Drive (that
 * needs API credentials and a consent flow). Google Drive for desktop, though,
 * turns a Drive folder into an ordinary folder on this computer, so writing a
 * file there is all it takes.
 *
 * SAFETY: an existing file is NEVER overwritten. The leader often edits the
 * doc in Drive afterward (campsite map, tweaks), and regenerating must not
 * silently destroy that. A clash gets " (2)", " (3)"... appended instead.
 */

/** Strip characters Windows/macOS/Drive reject, and anything path-like. */
function safeFileName(name) {
  const cleaned = String(name || "campout.docx")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[\s.]+$/g, "")
    .trim();
  return cleaned || "campout.docx";
}

function uniquePath(folder, fileName) {
  const ext = path.extname(fileName);
  const stem = fileName.slice(0, fileName.length - ext.length);
  let candidate = path.join(folder, fileName);
  for (let i = 2; fs.existsSync(candidate); i += 1) {
    candidate = path.join(folder, `${stem} (${i})${ext}`);
  }
  return candidate;
}

/**
 * Write `buffer` into `folder` as `fileName`.
 * @returns {{ path: string, fileName: string, renamed: boolean }}
 */
function saveToFolder(folder, fileName, buffer) {
  const dir = String(folder || "").trim();
  if (!dir) {
    const err = new Error("Choose a save folder in Campout settings first.");
    err.status = 400;
    throw err;
  }
  let stat;
  try { stat = fs.statSync(dir); } catch { stat = null; }
  if (!stat || !stat.isDirectory()) {
    const err = new Error(`The save folder doesn't exist: ${dir}. If it's in Google Drive, make sure Google Drive for desktop is running and signed in.`);
    err.status = 400;
    throw err;
  }

  const wanted = safeFileName(fileName);
  // "wx" fails if the file appeared since we checked; retry with the next name.
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const target = uniquePath(dir, wanted);
    try {
      fs.writeFileSync(target, buffer, { flag: "wx" });
      return { path: target, fileName: path.basename(target), renamed: path.basename(target) !== wanted };
    } catch (err) {
      if (err.code !== "EEXIST") {
        const wrapped = new Error(`Couldn't save to ${dir} (${err.code || err.message}).`);
        wrapped.status = 500;
        throw wrapped;
      }
    }
  }
  const err = new Error("Couldn't find a free file name in the save folder.");
  err.status = 500;
  throw err;
}

/**
 * Google Drive folders that look mounted on this computer, so the settings
 * page can offer them. Best effort - it just checks the usual places.
 */
function findDriveFolders({ platform = process.platform, home = os.homedir(), exists = fs.existsSync, readdir = fs.readdirSync } = {}) {
  const found = [];
  const add = (p) => { if (exists(p) && !found.includes(p)) found.push(p); };
  const pj = platform === "win32" ? path.win32.join : path.posix.join;   // the target OS's separators

  if (platform === "win32") {
    for (let c = 65; c <= 90; c += 1) add(`${String.fromCharCode(c)}:\\My Drive`);
    add(pj(home, "My Drive"));
    add(pj(home, "Google Drive", "My Drive"));
    add(pj(home, "Google Drive"));
  } else {
    // macOS: ~/Library/CloudStorage/GoogleDrive-<account>/My Drive
    const cloud = pj(home, "Library", "CloudStorage");
    try {
      readdir(cloud).filter((n) => n.startsWith("GoogleDrive-")).forEach((n) => add(pj(cloud, n, "My Drive")));
    } catch { /* not macOS, or no Drive */ }
    add(pj(home, "Google Drive", "My Drive"));
    add(pj(home, "Google Drive"));
    add(pj(home, "My Drive"));
  }
  return found;
}

module.exports = { saveToFolder, safeFileName, findDriveFolders };
