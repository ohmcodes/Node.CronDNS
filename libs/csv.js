// Minimal RFC 4180 CSV writer/reader shared by the Activity export and the
// jobs import/export. No dependency needed for this little.
//
// Spreadsheet formula injection: a cell starting with = + - @ TAB or CR could run
// as a formula when the file is opened in Excel/LibreOffice. csvCell() prefixes
// such cells with a single quote; csvValue() strips that quote again on import so
// a round trip through CronDNS is lossless.

const FORMULA_START = /^[=+\-@\t\r]/;

/** One quoted CSV cell. Objects are written as JSON. */
export function csvCell(v) {
  let s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (FORMULA_START.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** A CSV document (CRLF line endings, as RFC 4180 and Excel expect). */
export function toCsv(header, rows) {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** Undo csvCell's formula guard. */
export function csvValue(s) {
  return typeof s === 'string' && s.length > 1 && s[0] === "'" && FORMULA_START.test(s.slice(1)) ? s.slice(1) : s;
}

/**
 * Parse CSV text into rows of strings. Handles quoted fields, escaped quotes,
 * commas and newlines inside quotes, CRLF/LF, and a UTF-8 BOM. Blank lines are
 * dropped. Each row carries its 1-based starting line number as `row.line`.
 */
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let rowLine = 1;

  const endField = () => { row.push(field); field = ''; };
  const endRow = () => {
    endField();
    if (row.length > 1 || row[0] !== '') {
      row.line = rowLine;
      rows.push(row);
    }
    row = [];
  };

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else {
        if (c === '\n') line++;
        field += c;
      }
    } else if (c === '"' && field === '') {
      quoted = true;
    } else if (c === ',') {
      endField();
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      endRow();
      line++;
      rowLine = line;
    } else {
      field += c;
    }
  }
  if (quoted) throw new Error(`Unclosed quote starting on line ${rowLine}`);
  if (field !== '' || row.length) endRow();
  return rows;
}
