/**
 * Report exports: CSV, XLSX and PDF from one table description.
 *
 * - CSV: RFC 4180 with CRLF and a UTF-8 BOM (so Excel shows non-ASCII names). Text cells that a
 *   spreadsheet would run as a formula (= + - @ tab CR) are prefixed with an apostrophe.
 * - XLSX: a minimal Office Open XML workbook written here (zip by fflate, MIT): one sheet per
 *   section, bold frozen header row, numbers stored as numbers, text as inline strings.
 * - PDF: pdfkit (MIT) with the built-in Helvetica font. That font covers Latin text only, so other
 *   characters are replaced with "?" in the PDF (CSV and XLSX keep them). "₹" is written as "Rs".
 */
import PDFDocument from "pdfkit";
import { strToU8, zipSync } from "fflate";

export type ColKind = "text" | "int" | "num1" | "pct" | "bytes" | "datetime" | "date" | "money";
export type Col = { key: string; label: string; kind?: ColKind; width?: number };
export type Section = { title: string; columns: Col[]; rows: Record<string, unknown>[]; note?: string };
export type ReportDoc = { title: string; subtitle?: string; meta: [string, string][]; sections: Section[];
  /** Photos shown at the end of the PDF only. */
  images?: { jpeg: Buffer; caption: string }[] };

const isNum = (k: ColKind | undefined) => k === "int" || k === "num1" || k === "pct" || k === "bytes" || k === "money";

/** India time "YYYY-MM-DD HH:mm" for exports (unambiguous, sortable). */
export function istDateTime(v: unknown): string {
  if (v === null || v === undefined || v === "") return "";
  const d = v instanceof Date ? v : new Date(String(v));
  if (Number.isNaN(d.getTime())) return String(v);
  return new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
}

function plain(col: Col, v: unknown): string | number | null {
  if (v === null || v === undefined || v === "") return null;
  if (col.kind === "datetime") return istDateTime(v);
  if (col.kind === "date") return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
  if (isNum(col.kind)) {
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    return col.kind === "int" || col.kind === "bytes" ? Math.round(n) : Math.round(n * 100) / 100;
  }
  return String(v);
}

// ------------------------------------------------------------------ CSV
const FORMULA = /^[=+\-@\t\r]/;
function csvCell(v: string | number | null): string {
  if (v === null) return "";
  if (typeof v === "number") return String(v);
  const s = FORMULA.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(section: Section): Buffer {
  const lines = [section.columns.map((c) => csvCell(c.label)).join(",")];
  for (const r of section.rows) lines.push(section.columns.map((c) => csvCell(plain(c, r[c.key]))).join(","));
  return Buffer.from("﻿" + lines.join("\r\n") + "\r\n", "utf8");
}

// ------------------------------------------------------------------ XLSX
// eslint-disable-next-line no-control-regex
const XML_BAD = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;
const xml = (s: string) => s.replace(XML_BAD, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function colName(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function sheetName(title: string, used: Set<string>): string {
  const base = title.replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 28) || "Sheet";
  let name = base, i = 2;
  while (used.has(name.toLowerCase())) name = `${base.slice(0, 26)} ${i++}`;
  used.add(name.toLowerCase());
  return name;
}

function sheetXml(rows: (string | number | null)[][], widths: number[], headerRows: number): string {
  const body = rows.map((r, ri) => {
    const cells = r.map((v, ci) => {
      if (v === null) return "";
      const ref = `${colName(ci)}${ri + 1}`;
      const style = ri < headerRows ? ' s="1"' : "";
      if (typeof v === "number") return `<c r="${ref}"${style}><v>${v}</v></c>`;
      return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
    }).join("");
    return `<row r="${ri + 1}">${cells}</row>`;
  }).join("");
  const cols = widths.length ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` : "";
  const pane = headerRows ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${headerRows}" topLeftCell="A${headerRows + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${pane}${cols}<sheetData>${body}</sheetData></worksheet>`;
}

export function toXlsx(doc: ReportDoc): Buffer {
  const used = new Set<string>();
  const sheets: { name: string; xml: string }[] = [];
  // Summary sheet: title, period and key figures.
  const summary: (string | number | null)[][] = [[doc.title], ...(doc.subtitle ? [[doc.subtitle]] : []), [], ...doc.meta.map(([k, v]) => [k, v])];
  sheets.push({ name: sheetName("Summary", used), xml: sheetXml(summary, [32, 48], 1) });
  for (const s of doc.sections) {
    const rows = [s.columns.map((c) => c.label), ...s.rows.map((r) => s.columns.map((c) => plain(c, r[c.key])))];
    if (s.note) rows.push([], [s.note]);
    sheets.push({ name: sheetName(s.title, used), xml: sheetXml(rows, s.columns.map((c) => c.width ?? (isNum(c.kind) ? 14 : c.kind === "datetime" ? 18 : 24)), 1) });
  }
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`),
    "_rels/.rels": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    "xl/workbook.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    "xl/styles.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf xfId="0"/><xf xfId="0" fontId="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`),
  };
  sheets.forEach((s, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(s.xml); });
  return Buffer.from(zipSync(files, { level: 6, mtime: new Date("2026-01-01T00:00:00Z") }));
}

// ------------------------------------------------------------------ PDF
/** Helvetica (WinAnsi) only covers Latin text; anything else becomes "?". */
export function pdfSafe(s: string): string {
  return s.replace(/₹\s?/g, "Rs ").replace(/[^\x20-\x7E -ÿ–—‘’“”•…]/g, "?");
}

const fmtIN = new Intl.NumberFormat("en-IN");
function pdfCell(col: Col, v: unknown): string {
  const p = plain(col, v);
  if (p === null) return "—";
  if (typeof p === "number") {
    if (col.kind === "pct") return `${p.toFixed(1)}%`;
    if (col.kind === "money") return `Rs ${p.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    if (col.kind === "bytes") return bytes(p);
    if (col.kind === "num1") return p.toFixed(1);
    return fmtIN.format(p);
  }
  return pdfSafe(p);
}

function bytes(n: number) {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}

export async function toPdf(doc: ReportDoc, footer: string): Promise<Buffer> {
  const pdf = new PDFDocument({ size: "A4", layout: "landscape", margin: 36, bufferPages: true,
    info: { Title: pdfSafe(doc.title), Creator: "Lensmon AI", Producer: "Lensmon AI" } });
  const chunks: Buffer[] = [];
  pdf.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((r) => pdf.on("end", () => r()));

  const left = pdf.page.margins.left;
  const width = pdf.page.width - left - pdf.page.margins.right;
  const bottom = () => pdf.page.height - pdf.page.margins.bottom - 18;
  const ink = "#111827", muted = "#6b7280", rule = "#d1d5db", band = "#f3f4f6";

  pdf.fillColor(ink).font("Helvetica-Bold").fontSize(16).text(pdfSafe(doc.title), left, 36);
  if (doc.subtitle) pdf.font("Helvetica").fontSize(10).fillColor(muted).text(pdfSafe(doc.subtitle));
  pdf.moveDown(0.6);
  for (const [k, v] of doc.meta) {
    const y = pdf.y;
    pdf.font("Helvetica").fontSize(9).fillColor(muted).text(pdfSafe(k), left, y, { width: 200 });
    pdf.font("Helvetica-Bold").fillColor(ink).text(pdfSafe(v), left + 200, y, { width: width - 200 });
  }

  for (const s of doc.sections) {
    if (pdf.y > bottom() - 60) pdf.addPage();
    pdf.moveDown(1);
    pdf.font("Helvetica-Bold").fontSize(12).fillColor(ink).text(pdfSafe(s.title), left, pdf.y);
    pdf.moveDown(0.3);
    const weights = s.columns.map((c) => c.width ?? (isNum(c.kind) ? 10 : c.kind === "datetime" ? 14 : 20));
    const total = weights.reduce((a, b) => a + b, 0);
    const widths = weights.map((w) => (w / total) * width);
    const rowH = 16;
    const header = () => {
      const y = pdf.y;
      pdf.rect(left, y, width, rowH).fill(band);
      let x = left;
      pdf.font("Helvetica-Bold").fontSize(8).fillColor(ink);
      s.columns.forEach((c, i) => {
        pdf.text(pdfSafe(c.label), x + 4, y + 4, { width: widths[i]! - 8, height: rowH, lineBreak: false, ellipsis: true, align: isNum(c.kind) ? "right" : "left" });
        x += widths[i]!;
      });
      pdf.y = y + rowH;
    };
    header();
    if (!s.rows.length) {
      pdf.font("Helvetica").fontSize(9).fillColor(muted).text("No data for this period.", left + 4, pdf.y + 4);
      pdf.moveDown(0.5);
    }
    for (const r of s.rows) {
      if (pdf.y + rowH > bottom()) { pdf.addPage(); pdf.y = pdf.page.margins.top; header(); }
      const y = pdf.y;
      let x = left;
      pdf.font("Helvetica").fontSize(8).fillColor(ink);
      s.columns.forEach((c, i) => {
        pdf.text(pdfCell(c, r[c.key]), x + 4, y + 4, { width: widths[i]! - 8, height: rowH, lineBreak: false, ellipsis: true, align: isNum(c.kind) ? "right" : "left" });
        x += widths[i]!;
      });
      pdf.moveTo(left, y + rowH).lineTo(left + width, y + rowH).lineWidth(0.5).strokeColor(rule).stroke();
      pdf.y = y + rowH;
    }
    if (s.note) {
      pdf.font("Helvetica-Oblique").fontSize(8).fillColor(muted).text(pdfSafe(s.note), left, pdf.y + 4, { width });
    }
  }

  if (doc.images?.length) {
    const gap = 12, cols = 3, w = (width - gap * (cols - 1)) / cols, h = w * 0.5625;
    pdf.addPage();
    pdf.font("Helvetica-Bold").fontSize(12).fillColor(ink).text("Photos", left, pdf.page.margins.top);
    let y = pdf.y + 6;
    doc.images.forEach((im, i) => {
      const col = i % cols;
      if (i && !col) y += h + 26;
      if (!col && y + h + 14 > bottom()) { pdf.addPage(); y = pdf.page.margins.top; }
      const x = left + col * (w + gap);
      pdf.rect(x, y, w, h).fill(band);
      try { pdf.image(im.jpeg, x, y, { fit: [w, h], align: "center", valign: "center" }); } catch { /* unreadable file: the caption still shows */ }
      pdf.font("Helvetica").fontSize(8).fillColor(ink).text(pdfSafe(im.caption), x, y + h + 3, { width: w, height: 10, lineBreak: false, ellipsis: true });
    });
  }

  const range = pdf.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    pdf.switchToPage(range.start + i);
    const y = pdf.page.height - pdf.page.margins.bottom - 8;
    pdf.font("Helvetica").fontSize(7).fillColor(muted);
    pdf.text(pdfSafe(footer), left, y, { width: width - 80, lineBreak: false, height: 10 });
    pdf.text(`Page ${i + 1} of ${range.count}`, left + width - 80, y, { width: 80, align: "right", lineBreak: false, height: 10 });
  }
  pdf.end();
  await done;
  return Buffer.concat(chunks);
}

export const CONTENT_TYPES = {
  csv: "text/csv; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
} as const;
export type ExportFormat = keyof typeof CONTENT_TYPES;

export async function render(doc: ReportDoc, format: ExportFormat, csvSection: number, footer: string): Promise<Buffer> {
  if (format === "csv") return toCsv(doc.sections[csvSection] ?? doc.sections[0]!);
  if (format === "xlsx") return toXlsx(doc);
  return toPdf(doc, footer);
}
