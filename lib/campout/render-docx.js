"use strict";

const {
  Document, Packer, Paragraph, TextRun, ExternalHyperlink,
  AlignmentType, LevelFormat, HeadingLevel, BorderStyle,
} = require("docx");

/**
 * Renders the campout model as a Word document laid out like the troop's
 * existing packets: Summary, Details, Tentative Schedule, then the packing
 * list on its own page. Upload it to Drive to open in Google Docs.
 */

const FONT = "Arial";
const BODY = 22;          // 11 pt
const GREEN = "2A3A1F";
const BULLETS = "campout-bullets";

const run = (text, o = {}) => new TextRun({ text, font: FONT, size: BODY, ...o });

function renderParts(parts) {
  return parts.map((p) => {
    if (p.href) {
      return new ExternalHyperlink({
        link: p.href,
        children: [new TextRun({ text: p.text, font: FONT, size: BODY, color: "1155CC", underline: {} })],
      });
    }
    return run(p.text, p.bold ? { bold: true } : {});
  });
}

const heading = (text, o = {}) => new Paragraph({
  heading: HeadingLevel.HEADING_1,
  keepNext: true,
  spacing: { before: 280, after: 120 },
  ...o,
  children: [new TextRun({ text, font: FONT, size: 28, bold: true, color: GREEN })],
});

const bullet = (children) => new Paragraph({
  numbering: { reference: BULLETS, level: 0 },
  spacing: { after: 60 },
  children,
});

const body = (children, o = {}) => new Paragraph({ spacing: { after: 120 }, ...o, children });

function summaryBlock(model) {
  const out = [heading("Summary", { spacing: { before: 200, after: 120 } })];
  model.summary.forEach((row) => {
    const label = row.label ? [run(`${row.label}: `, { bold: true })] : [];
    out.push(bullet([...label, ...renderParts(row.parts)]));
  });
  if (model.cancellation) out.push(body([run(model.cancellation)], { spacing: { before: 160, after: 120 } }));
  return out;
}

function detailsBlock(model) {
  const out = [heading("Details")];
  model.details.paragraphs.forEach((p) => out.push(body([run(p)])));
  if (model.details.outing.length) {
    out.push(body([run("Outing Specific Information:", { bold: true })], { keepNext: true, spacing: { before: 120, after: 60 } }));
    model.details.outing.forEach((line) => out.push(bullet([run(line)])));
  }
  return out;
}

function scheduleBlock(model) {
  const out = [heading("Tentative Schedule")];
  model.schedule.forEach((day) => {
    out.push(new Paragraph({
      keepNext: true,
      spacing: { before: 160, after: 60 },
      children: [run(day.day, { bold: true })],
    }));
    day.items.forEach((item, i) => {
      const last = i === day.items.length - 1;
      out.push(new Paragraph({
        keepNext: !last || !!item.bullets,
        spacing: { after: 30 },
        children: [run(`${item.time} – ${item.text}`)],
      }));
      (item.bullets || []).forEach((b) => out.push(new Paragraph({
        indent: { left: 540 },
        spacing: { after: 20 },
        children: [run(`– ${b}`)],
      })));
    });
  });
  return out;
}

function packingBlock(model) {
  const out = [new Paragraph({
    pageBreakBefore: true,
    spacing: { after: 100 },
    children: [new TextRun({ text: "PACKING LIST", font: FONT, size: 30, bold: true, color: GREEN })],
  })];

  model.packing.sections.forEach((section) => {
    out.push(new Paragraph({
      keepNext: true,
      spacing: { before: 200, after: 60 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: "999999", space: 2 } },
      children: [run(section.title, { bold: true })],
    }));
    section.items.forEach((item) => {
      out.push(new Paragraph({
        keepNext: !!(item.sub && item.sub.length),
        spacing: { after: 40 },
        children: [run(`___ ${item.text}${item.sub && item.sub.length ? ":" : ""}`)],
      }));
      (item.sub || []).forEach((s) => out.push(new Paragraph({
        indent: { left: 720 },
        spacing: { after: 20 },
        children: [run(`– ${s}`)],
      })));
    });
  });

  if (model.packing.footer) {
    out.push(new Paragraph({ spacing: { before: 240 }, children: [run(model.packing.footer)] }));
  }
  return out;
}

function renderDocx(model) {
  const doc = new Document({
    creator: "Troop Tools",
    title: model.meta.title,
    description: "Campout information and packing list",
    styles: {
      default: { document: { run: { font: FONT, size: BODY } } },
    },
    numbering: {
      config: [{
        reference: BULLETS,
        levels: [{
          level: 0,
          format: LevelFormat.BULLET,
          text: "•",
          alignment: AlignmentType.LEFT,
          style: { paragraph: { indent: { left: 720, hanging: 360 } } },
        }],
      }],
    },
    sections: [{
      properties: {
        page: {
          size: { width: 12240, height: 15840 },           // US Letter
          margin: { top: 1080, bottom: 1080, left: 1260, right: 1260 },
        },
      },
      children: [
        new Paragraph({
          spacing: { after: 40 },
          children: [new TextRun({ text: model.meta.title, font: FONT, size: 40, bold: true, color: GREEN })],
        }),
        new Paragraph({
          spacing: { after: 120 },
          children: [run(model.meta.dateRange, { color: "555555" })],
        }),
        ...summaryBlock(model),
        ...detailsBlock(model),
        ...scheduleBlock(model),
        ...packingBlock(model),
      ],
    }],
  });
  return Packer.toBuffer(doc);
}

module.exports = { renderDocx };
