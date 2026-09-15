/**
 * PDF text extraction with real glyph positions, for reports that parse a
 * PDF as input (not just generate one). Uses pdfjs-dist directly rather
 * than a text-only wrapper because some source PDFs (TroopWebHost's
 * Calendar event export) lay tables out in aligned columns with no ruling
 * lines - there's nothing marking where one column ends and the next
 * begins, so column-accurate parsing needs each glyph's x/y, not just a
 * linear text dump.
 *
 * pdfjs-dist ships ESM-only (no CJS build), hence the dynamic import.
 */
const { pathToFileURL } = require("url");

let pdfjsLibPromise;
function loadPdfjs() {
  if (!pdfjsLibPromise) {
    const url = pathToFileURL(require.resolve("pdfjs-dist/legacy/build/pdf.mjs")).href;
    pdfjsLibPromise = import(url);
  }
  return pdfjsLibPromise;
}

async function loadDocument(buffer) {
  const pdfjsLib = await loadPdfjs();
  return pdfjsLib.getDocument({ data: new Uint8Array(buffer) }).promise;
}

// Every text run on a page, with its baseline position in PDF points
// (origin bottom-left, y increases upward).
async function getPageItems(doc, pageNum) {
  const page = await doc.getPage(pageNum);
  const content = await page.getTextContent();
  return content.items
    .filter(it => it.str !== undefined)
    .map(it => ({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width }));
}

// Groups items into visual lines (same y, within a small tolerance for
// rounding/kerning noise), each line's items ordered left-to-right and
// joined into one string. Lines are returned top-to-bottom.
function itemsToLines(items, tolerance = 2) {
  const rows = [];
  for (const it of items) {
    let row = rows.find(r => Math.abs(r.y - it.y) <= tolerance);
    if (!row) { row = { y: it.y, items: [] }; rows.push(row); }
    row.items.push(it);
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map(r => {
    const sorted = r.items.slice().sort((a, b) => a.x - b.x);
    return { y: r.y, text: sorted.map(i => i.str).join("").replace(/[ \t]+/g, " ").trim() };
  });
}

module.exports = { loadDocument, getPageItems, itemsToLines };
