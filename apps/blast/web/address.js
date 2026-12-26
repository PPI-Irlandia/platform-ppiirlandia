// Email addresses and recipient lists: the same rules in the browser (which
// reads the pasted text or CSV file) and on the server (which checks again).
// No network and no DOM, so both can import it.
//
// An address is kept in lower case. Accepted: a plain local part (letters,
// digits and !#$%&'*+/=?^_`{|}~.- , at most 64 characters, no leading,
// trailing or double dot) @ a domain with at least one dot (labels of
// letters, digits and inner hyphens), at most 254 characters in all. Quoted
// local parts, IP-address domains and non-ASCII addresses are refused: they
// are almost always typing mistakes in a member list, and
// apps/sso/sql/blast.sql accepts the same set.

export const MAX_RECIPIENTS = 2000;

const LOCAL = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The address in lower case, or null if it is not a valid address. */
export function normalizeAddress(value) {
  if (typeof value !== 'string') return null;
  const address = value.trim().toLowerCase();
  if (address.length < 3 || address.length > 254) return null;
  const at = address.lastIndexOf('@');
  if (at < 1 || at !== address.indexOf('@')) return null;
  const local = address.slice(0, at);
  const domain = address.slice(at + 1);
  if (local.length > 64 || !LOCAL.test(local)) return null;
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return null;
  // A top-level domain is never only digits.
  if (/^[0-9]+$/.test(labels.at(-1))) return null;
  return address;
}

/** "Name <a@b.c>" or "mailto:a@b.c": the address part. */
function stripWrapping(value) {
  let text = value.trim().replace(/^["']|["']$/g, '').trim();
  const angle = /<([^<>]*)>\s*$/.exec(text);
  if (angle) text = angle[1];
  return text.replace(/^mailto:/i, '').trim();
}

// Header names of the email column (English and Bahasa Indonesia).
const EMAIL_HEADERS = new Set(['email', 'e-mail', 'e mail', 'surel', 'alamat email', 'alamat e-mail', 'email address', 'mail']);

/** One CSV line split by `delimiter`, with "quoted" fields ("" inside a quote is one "). */
export function splitCsvLine(line, delimiter) {
  const fields = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') {
        quoted = false;
      } else {
        field += c;
      }
    } else if (c === '"' && field.trim() === '') {
      field = '';
      quoted = true;
    } else if (c === delimiter) {
      fields.push(field);
      field = '';
    } else {
      field += c;
    }
  }
  fields.push(field);
  return fields;
}

/** The delimiter of a CSV text: the one of , ; tab that splits the first line most often. */
export function detectDelimiter(firstLine) {
  let best = ',';
  let most = 0;
  for (const d of [',', ';', '\t']) {
    const n = splitCsvLine(firstLine, d).length;
    if (n > most) {
      most = n;
      best = d;
    }
  }
  return best;
}

/**
 * Reads a recipient list: pasted text (one or more addresses per line,
 * separated by commas, semicolons or spaces) or a CSV file (`csv: true`;
 * the column headed email/surel/..., else the column that holds the most
 * addresses).
 * @returns {{ valid: string[], invalid: { line: number, text: string }[], duplicates: number, tooMany: boolean }}
 *   valid: unique lower-case addresses in their first order, at most MAX_RECIPIENTS
 */
export function parseRecipients(text, { csv = false } = {}) {
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const candidates = [];
  if (csv) {
    const first = lines.findIndex((l) => l.trim() !== '');
    if (first >= 0) {
      const delimiter = detectDelimiter(lines[first]);
      const rows = lines.map((l) => (l.trim() === '' ? null : splitCsvLine(l, delimiter)));
      const header = rows[first].map((h) => h.trim().toLowerCase().replace(/^\uFEFF/, ''));
      let column = header.findIndex((h) => EMAIL_HEADERS.has(h));
      let start = first + 1;
      if (column < 0) {
        // No header: the column with the most "@".
        const counts = new Map();
        for (const row of rows) {
          row?.forEach((f, i) => { if (f.includes('@')) counts.set(i, (counts.get(i) ?? 0) + 1); });
        }
        column = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0;
        // A first line without "@" in that column is a header.
        start = rows[first][column]?.includes('@') ? first : first + 1;
      }
      for (let i = start; i < rows.length; i += 1) {
        if (rows[i] === null) continue;
        const value = (rows[i][column] ?? '').trim();
        if (value !== '') candidates.push({ line: i + 1, text: value });
      }
    }
  } else {
    lines.forEach((line, i) => {
      // "Name <a@b.c>" keeps its spaces; otherwise split on , ; and spaces.
      const parts = line.includes('<') ? line.split(/[,;]/) : line.split(/[,;\s]+/);
      for (const part of parts) {
        if (part.trim() !== '') candidates.push({ line: i + 1, text: part.trim() });
      }
    });
  }

  const seen = new Set();
  const valid = [];
  const invalid = [];
  let duplicates = 0;
  let tooMany = false;
  for (const { line, text: raw } of candidates) {
    const address = normalizeAddress(stripWrapping(raw));
    if (address === null) {
      invalid.push({ line, text: raw.slice(0, 120) });
    } else if (seen.has(address)) {
      duplicates += 1;
    } else if (valid.length >= MAX_RECIPIENTS) {
      tooMany = true;
    } else {
      seen.add(address);
      valid.push(address);
    }
  }
  return { valid, invalid, duplicates, tooMany };
}
