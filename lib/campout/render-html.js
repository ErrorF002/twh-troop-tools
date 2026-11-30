"use strict";

/**
 * The block the leader pastes into the TroopWebHost event description:
 * everything except the packing list. TroopWebHost's description field is
 * rich text (HTML), so this is HTML with a plain-text twin for the clipboard
 * fallback. Both are built from the same model as the Word document.
 */

const esc = (s) => String(s)
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");

function partsHtml(parts) {
  return parts.map((p) => {
    if (p.href) return `<a href="${esc(p.href)}">${esc(p.text)}</a>`;
    return p.bold ? `<strong>${esc(p.text)}</strong>` : esc(p.text);
  }).join("");
}

function partsText(parts) {
  return parts.map((p) => (p.href ? `${p.text} (${p.href})` : p.text)).join("");
}

/** "6:00 pm" + "Meet at ..." -> "6:00 pm – Meet at ..." */
const scheduleLine = (item) => `${item.time} – ${item.text}`;

function renderDetailsHtml(model) {
  const out = [];

  out.push("<h3>Summary</h3>");
  out.push("<ul>");
  model.summary.forEach((row) => {
    const label = row.label ? `<strong>${esc(row.label)}:</strong> ` : "";
    out.push(`<li>${label}${partsHtml(row.parts)}</li>`);
  });
  out.push("</ul>");
  if (model.cancellation) out.push(`<p>${esc(model.cancellation)}</p>`);

  out.push("<h3>Details</h3>");
  model.details.paragraphs.forEach((p) => out.push(`<p>${esc(p)}</p>`));
  if (model.details.outing.length) {
    out.push("<p><strong>Outing Specific Information:</strong></p>");
    out.push("<ul>");
    model.details.outing.forEach((line) => out.push(`<li>${esc(line)}</li>`));
    out.push("</ul>");
  }

  out.push("<h3>Tentative Schedule</h3>");
  model.schedule.forEach((day) => {
    const rows = [];
    day.items.forEach((item) => {
      rows.push(esc(scheduleLine(item)));
      (item.bullets || []).forEach((b) => rows.push(`&nbsp;&nbsp;– ${esc(b)}`));
    });
    out.push(`<p><strong>${esc(day.day)}</strong><br>${rows.join("<br>")}</p>`);
  });

  return out.join("\n");
}

function renderDetailsText(model) {
  const out = [];
  out.push("Summary");
  model.summary.forEach((row) => {
    out.push(`- ${row.label ? `${row.label}: ` : ""}${partsText(row.parts)}`);
  });
  if (model.cancellation) out.push("", model.cancellation);

  out.push("", "Details");
  model.details.paragraphs.forEach((p) => out.push(p, ""));
  if (model.details.outing.length) {
    out.push("Outing Specific Information:");
    model.details.outing.forEach((line) => out.push(`- ${line}`));
    out.push("");
  }

  out.push("Tentative Schedule");
  model.schedule.forEach((day) => {
    out.push("", day.day);
    day.items.forEach((item) => {
      out.push(scheduleLine(item));
      (item.bullets || []).forEach((b) => out.push(`  – ${b}`));
    });
  });
  return out.join("\n");
}

/**
 * The packing list as HTML, for the on-screen preview only. It is deliberately
 * NOT part of renderDetailsHtml: the packing list lives in the Word document,
 * not in the TroopWebHost description.
 */
function renderPackingHtml(model) {
  const out = ['<div class="co-packing">', "<h3>Packing List</h3>"];
  model.packing.sections.forEach((section) => {
    out.push(`<p class="co-packing-title"><strong>${esc(section.title)}</strong></p>`);
    section.items.forEach((item) => {
      const hasSub = item.sub && item.sub.length;
      out.push(`<div class="co-packing-item">___ ${esc(item.text)}${hasSub ? ":" : ""}</div>`);
      (item.sub || []).forEach((s) => out.push(`<div class="co-packing-sub">– ${esc(s)}</div>`));
    });
  });
  if (model.packing.footer) out.push(`<p class="co-packing-footer">${esc(model.packing.footer)}</p>`);
  out.push("</div>");
  return out.join("\n");
}

module.exports = { renderDetailsHtml, renderDetailsText, renderPackingHtml };
