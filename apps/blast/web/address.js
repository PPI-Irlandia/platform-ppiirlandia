// Email addresses, names and recipient lists: the same rules in the browser
// (which reads the field Penerima or a CSV file) and on the server (which
// checks again).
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

/** example.com, example.org and example.net are nobody's address (RFC 2606);
 * the sample CSV file uses them, so they are never a recipient. */
export function isExampleAddress(address) {
  return /[@.]example\.(?:com|org|net)$/.test(address);
}

/** The longest name (Logto's own limit, and apps/sso/sql/blast.sql). */
export const MAX_NAME = 128;

// Control characters, line breaks, characters that hide or turn text around,
// and halves of a character: the same set as blast.name_ok in
// apps/sso/sql/blast.sql.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]|\p{Cs}/u;

/**
 * A recipient's name for {nama}, with single spaces. '' means no name (also
 * when the "name" is an email address), null means a name that is not
 * allowed: over 128 characters, or with hidden or control characters.
 */
export function cleanName(value) {
  if (typeof value !== 'string') return null;
  const name = value.replace(/\s+/g, ' ').trim();
  if (HIDDEN.test(name) || [...name].length > MAX_NAME) return null;
  return normalizeAddress(name) === null ? name : '';
}

/** One recipient as the field Penerima shows it: "Budi Santoso <budi@...>",
 * a name with a comma or quotes as "\"Santoso, Budi\" <budi@...>". */
export function formatRecipient({ address, name }) {
  if (!name) return address;
  const shown = /[",;<>\\]|^'/.test(name) ? `"${name.replace(/["\\]/g, '\\$&')}"` : name;
  return `${shown} <${address}>`;
}

/** An address without the quotes or "mailto:" it was pasted with. */
const stripWrapping = (value) => value.trim().replace(/^["']|["']$/g, '').trim().replace(/^mailto:/i, '').trim();

/** The text in quotes that starts at line[start], and where it ends; null
 * without a closing quote. \" and "" are a quote in the name. */
function readQuoted(line, start) {
  let text = '';
  for (let i = start + 1; i < line.length; i += 1) {
    if (line[i] === '\\' && (line[i + 1] === '"' || line[i + 1] === '\\')) {
      i += 1;
      text += line[i];
    } else if (line[i] === '"' && line[i + 1] === '"') {
      i += 1;
      text += '"';
    } else if (line[i] === '"') {
      return { text, end: i };
    } else {
      text += line[i];
    }
  }
  return null;
}

/**
 * One line of the field Penerima as candidates: "Name <address>" and plain
 * addresses, separated by commas or semicolons (plain addresses also by
 * spaces). A comma inside "quotes" is part of the name.
 * @returns {{ raw: string, address: string, name: string }[]} not checked yet
 */
function splitLine(line) {
  const found = [];
  let start = 0;
  let text = '';
  let quoted = false;
  const plain = (end) => {
    const raw = line.slice(start, end).trim();
    if (raw === '') return;
    const parts = !quoted && raw.includes('@') ? raw.split(/\s+/) : [raw];
    for (const part of parts) found.push({ raw: part, address: quoted ? text : part, name: '' });
  };
  const next = (i) => { start = i + 1; text = ''; quoted = false; };
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    const quote = c === '"' && text.trim() === '' ? readQuoted(line, i) : null;
    const end = c === '<' ? line.indexOf('>', i) : -1;
    if (quote) {
      text = quote.text;
      quoted = true;
      i = quote.end;
    } else if (end > 0 && !line.slice(i + 1, end).includes('<')) {
      const name = text.trim().replace(/^'(.*)'$/, '$1');
      found.push({ raw: line.slice(start, end + 1).trim(), address: line.slice(i + 1, end), name: quoted ? text : name });
      i = end;
      next(i);
    } else if (c === ',' || c === ';') {
      plain(i);
      next(i);
    } else {
      text += c;
    }
  }
  plain(line.length);
  return found;
}

// Header names of the email column (English and Bahasa Indonesia).
const EMAIL_HEADERS = new Set(['email', 'e-mail', 'e mail', 'surel', 'alamat email', 'alamat e-mail', 'email address', 'mail']);

// Header names of the name column.
const NAME_HEADERS = new Set(['nama', 'nama lengkap', 'name', 'full name', 'fullname', 'nama penerima']);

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

/** The candidates of a CSV file: the column headed email/surel/... (else the
 * column that holds the most addresses) and the column headed nama/name/... */
function readCsv(lines) {
  const first = lines.findIndex((l) => l.trim() !== '');
  if (first < 0) return [];
  const delimiter = detectDelimiter(lines[first]);
  const rows = lines.map((l) => (l.trim() === '' ? null : splitCsvLine(l, delimiter)));
  const header = rows[first].map((h) => h.trim().toLowerCase().replace(/^\uFEFF/, ''));
  let column = header.findIndex((h) => EMAIL_HEADERS.has(h));
  const nameColumn = header.findIndex((h) => NAME_HEADERS.has(h));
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
  const found = [];
  for (let i = start; i < rows.length; i += 1) {
    const value = (rows[i]?.[column] ?? '').trim();
    if (value === '') continue;
    // The email column may hold "Name <address>" too.
    const angle = /^([^<>]*)<([^<>]*)>$/.exec(value);
    const name = (nameColumn < 0 ? '' : (rows[i][nameColumn] ?? '').trim()) || (angle?.[1] ?? '').trim().replace(/^(["'])(.*)\1$/, '$2');
    found.push({ line: i + 1, raw: value, address: angle ? angle[2] : value, name });
  }
  return found;
}

/**
 * Reads a recipient list: the text of the field Penerima ("Name <address>"
 * or plain addresses, separated by commas, semicolons or new lines) or a CSV
 * file (`csv: true`). An address that comes twice is kept once, where it came
 * first; without a name there, it takes the later one's.
 * @returns {{ valid: { address: string, name: string | null }[],
 *   invalid: { line: number, text: string, reason: 'address' | 'name' | 'example' }[],
 *   duplicates: number, tooMany: boolean }}
 *   valid: unique lower-case addresses in their first order, at most MAX_RECIPIENTS
 */
export function parseRecipients(text, { csv = false } = {}) {
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const candidates = csv ? readCsv(lines) : lines.flatMap((line, i) => splitLine(line).map((c) => ({ line: i + 1, ...c })));

  const seen = new Map();
  const invalid = [];
  let duplicates = 0;
  let tooMany = false;
  for (const { line, raw, address: written, name: writtenName } of candidates) {
    const address = normalizeAddress(stripWrapping(written));
    const name = cleanName(writtenName);
    const refuse = (reason) => invalid.push({ line, text: raw.slice(0, 120), reason });
    if (address === null) {
      refuse('address');
    } else if (isExampleAddress(address)) {
      refuse('example');
    } else if (name === null) {
      refuse('name');
    } else if (seen.has(address)) {
      duplicates += 1;
      seen.get(address).name ??= name || null;
    } else if (seen.size >= MAX_RECIPIENTS) {
      tooMany = true;
    } else {
      seen.set(address, { address, name: name || null });
    }
  }
  return { valid: [...seen.values()], invalid, duplicates, tooMany };
}

/** What "Unduh contoh CSV" saves: made-up people on example.com, which the
 * import refuses, so the sample itself can never be sent to. */
export const SAMPLE_CSV = [
  'nama,email',
  'Budi Santoso,budi@example.com',
  'Siti Aminah,siti@example.com',
  '"Wijaya, Andi",andi@example.com',
  '',
].join('\r\n');
