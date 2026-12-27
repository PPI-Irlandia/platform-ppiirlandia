// The rules of a jastip post, shared by the page (web/main.js, before it
// sends) and the server (server/jastip.js, again on every request), so both
// give the same message for the same field. The database
// (apps/sso/sql/jastip.sql) checks the same limits a third time.
//
// No browser or Node API here: plain functions over plain values.

/** The privacy notice version the two ticks refer to. */
export const NOTICE_VERSION = '1.11';

export const LIMITS = Object.freeze({
  details: 1000,
  reasonMin: 10,
  reasonMax: 1000,
  note: 500,
  eur: 10_000,
  idr: 100_000_000,
  minKg: 0.5,
  maxKg: 100,
  months: 12,
  drafts: 5,
  open: 3,
  contactsPerDay: 20,
  reportsPerDay: 5,
  // "Segera" in Tinjauan: 3 days or less to "Terima barang sampai".
  soonDays: 3,
});

export const CURRENCIES = Object.freeze(['EUR', 'IDR']);
export const UNITS = Object.freeze(['kg', 'item', 'total']);
export const REPORT_REASONS = Object.freeze(['prohibited', 'scam', 'wrong', 'other']);
export const DECISIONS = Object.freeze(['approved', 'revision', 'rejected']);
export const IRELAND = 'IE';

// The messages under each field (Bahasa Indonesia).
export const MESSAGES = Object.freeze({
  from: 'Pilih kota asal dari daftar.',
  to: 'Pilih kota tujuan dari daftar.',
  route: 'Salah satu kota harus di Irlandia dan yang lain di luar Irlandia.',
  receiveBy: 'Isi tanggal terima barang.',
  handover: 'Isi tanggal barang diserahkan.',
  past: 'Tanggal tidak boleh sebelum hari ini.',
  tooLate: 'Paling lambat 12 bulan dari hari ini.',
  order: 'Tidak boleh sebelum tanggal terima barang.',
  fee: 'Isi biaya.',
  feeEur: 'Tulis biaya dalam euro, misalnya 12,50 (paling banyak 10.000).',
  feeIdr: 'Tulis biaya dalam rupiah tanpa sen, misalnya 150.000 (paling banyak 100.000.000).',
  maxKg: 'Isi berat 0,5 sampai 100 kg, kelipatan 0,5.',
  leftKg: 'Isi sisa berat 0 sampai berat maksimum, kelipatan 0,5.',
  details: 'Keterangan paling banyak 1000 karakter.',
  whatsapp: 'Tulis nomor dengan kode negara, misalnya +353871234567.',
  email: 'Tulis alamat email yang benar.',
  contact: 'Isi nomor WhatsApp atau email, minimal salah satu.',
  reason: 'Tulis alasan 10 sampai 1000 karakter.',
  note: 'Catatan paling banyak 500 karakter.',
  reportReason: 'Pilih alasan laporan.',
  ticks: 'Centang kedua pernyataan untuk mengirim.',
});

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WHATSAPP = /^\+[1-9][0-9]{7,14}$/;
const EMAIL = /^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+\.[^\s@\p{Cc}]+$/u;
// Control characters other than tab and line break.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** Today's date in Ireland, as YYYY-MM-DD. */
export function irishToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** A real calendar date as YYYY-MM-DD, or null. */
export function checkDate(value) {
  if (typeof value !== 'string') return null;
  const m = DATE.exec(value);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === value ? value : null;
}

export function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** date + n months, on the last day of a shorter month (as PostgreSQL does). */
export function addMonths(date, months) {
  const [y, m, d] = date.split('-').map(Number);
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = total % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(d, last))).toISOString().slice(0, 10);
}

/** The last allowed date: 12 months from today. */
export const lastDate = (today) => addMonths(today, LIMITS.months);

/** Whole days from `from` to `to` (both YYYY-MM-DD). */
export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * A weight in kg from a number or a text such as "2,5": a number, null when
 * empty, NaN when not a multiple of 0.5 or not a number.
 */
export function parseKg(value) {
  if (value === null || value === undefined || value === '') return null;
  let n;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && /^\s*\d{1,3}(?:[.,]\d{1,2})?\s*$/.test(value)) n = Number(value.trim().replace(',', '.'));
  else return Number.NaN;
  return Number.isFinite(n) && n >= 0 && Number.isInteger(n * 2) ? n : Number.NaN;
}

/**
 * A fee amount from a number or a text: euro with up to 2 decimals ("12,50"
 * or "12.50"), rupiah whole with optional thousands dots ("150.000"). A
 * number, null when empty, NaN when wrong.
 */
export function parseAmount(value, currency) {
  if (value === null || value === undefined || value === '') return null;
  let n;
  if (typeof value === 'number') {
    n = value;
  } else if (typeof value !== 'string') {
    return Number.NaN;
  } else if (currency === 'IDR') {
    const t = value.trim();
    if (!/^(?:\d{1,3}(?:[. ]\d{3})+|\d{1,9})$/.test(t)) return Number.NaN;
    n = Number(t.replace(/[. ]/g, ''));
  } else {
    const t = value.trim();
    if (!/^\d{1,5}(?:[.,]\d{1,2})?$/.test(t)) return Number.NaN;
    n = Number(t.replace(',', '.'));
  }
  if (!Number.isFinite(n) || n <= 0) return Number.NaN;
  if (currency === 'IDR') return Number.isInteger(n) && n <= LIMITS.idr ? n : Number.NaN;
  if (currency === 'EUR') return Math.abs(Math.round(n * 100) - n * 100) < 1e-6 && n <= LIMITS.eur ? Math.round(n * 100) / 100 : Number.NaN;
  return Number.NaN;
}

/** A WhatsApp number with spaces, dashes, dots and brackets taken out. */
export function cleanPhone(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\s\-.()]/g, '');
}

/** Plain text: Windows line breaks made plain, spaces at the ends dropped. */
export function cleanText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n?/g, '\n').trim();
}

/** A board reason (Perlu revisi, Tolak, Turunkan), or null when wrong. */
export function checkReason(value) {
  const text = cleanText(value);
  if (CONTROL.test(text) || [...text].length < LIMITS.reasonMin || [...text].length > LIMITS.reasonMax) return null;
  return text;
}

/** A report: { reason, note } or { errors }. */
export function checkReport(body) {
  const errors = {};
  const reason = body?.reason;
  if (!REPORT_REASONS.includes(reason)) errors.reason = MESSAGES.reportReason;
  const note = cleanText(body?.note ?? '');
  if (CONTROL.test(note) || [...note].length > LIMITS.note) errors.note = MESSAGES.note;
  return Object.keys(errors).length ? { errors } : { reason, note: note || null };
}

const cityId = (value) => (Number.isInteger(value) && value > 0 && value < 2 ** 31 ? value : null);

/**
 * Checks a post's fields. `input`:
 *   { from, to: city IDs (GeoNames), receiveBy, handover: YYYY-MM-DD,
 *     fee: { amount, currency, unit }, maxKg, leftKg, details, whatsapp, email }
 * (amounts and weights as numbers or as typed text).
 * `city(id)` gives { id, name, country } for a known city, else null.
 * `complete`: every field is needed (sending, or a live post); a draft needs
 * only both dates.
 * Returns { value, errors }: value in the database's shape when there are
 * no errors; errors maps a field to its message.
 */
export function checkPost(input, { today, city, complete = false }) {
  const errors = {};
  const src = typeof input === 'object' && input !== null && !Array.isArray(input) ? input : {};
  const value = {};

  for (const end of ['from', 'to']) {
    const raw = src[end];
    if (raw === null || raw === undefined || raw === '') {
      value[end] = null;
      if (complete) errors[end] = MESSAGES[end];
      continue;
    }
    const found = cityId(raw) === null ? null : city(raw);
    if (!found) errors[end] = MESSAGES[end];
    value[end] = found ? { id: found.id, name: found.name, country: found.country } : null;
  }
  if (value.from && value.to && (value.from.country === IRELAND) === (value.to.country === IRELAND)) {
    errors.to = MESSAGES.route;
  }

  const last = lastDate(today);
  for (const key of ['receiveBy', 'handover']) {
    const d = checkDate(src[key]);
    value[key] = d;
    if (!d) errors[key] = MESSAGES[key];
    else if (d < today) errors[key] = MESSAGES.past;
    else if (d > last) errors[key] = MESSAGES.tooLate;
  }
  if (!errors.receiveBy && !errors.handover && value.receiveBy > value.handover) errors.handover = MESSAGES.order;

  const fee = typeof src.fee === 'object' && src.fee !== null ? src.fee : {};
  const currency = CURRENCIES.includes(fee.currency) ? fee.currency : null;
  const unit = UNITS.includes(fee.unit) ? fee.unit : null;
  const amount = parseAmount(fee.amount, currency ?? 'EUR');
  if (amount === null) {
    value.fee = null;
    if (complete) errors.fee = MESSAGES.fee;
  } else if (Number.isNaN(amount) || !currency || !unit) {
    value.fee = null;
    errors.fee = currency === 'IDR' ? MESSAGES.feeIdr : MESSAGES.feeEur;
  } else {
    value.fee = { amount, currency, unit };
  }

  const max = parseKg(src.maxKg);
  if (max === null) {
    value.maxKg = null;
    if (complete) errors.maxKg = MESSAGES.maxKg;
  } else if (Number.isNaN(max) || max < LIMITS.minKg || max > LIMITS.maxKg) {
    value.maxKg = null;
    errors.maxKg = MESSAGES.maxKg;
  } else {
    value.maxKg = max;
  }
  // Empty "Sisa berat": the whole maximum.
  let left = parseKg(src.leftKg);
  if (left === null) left = value.maxKg;
  if (left !== null && (Number.isNaN(left) || (value.maxKg !== null && left > value.maxKg))) {
    errors.leftKg = MESSAGES.leftKg;
    left = null;
  }
  value.leftKg = value.maxKg === null ? null : left;

  const details = cleanText(src.details ?? '');
  if (CONTROL.test(details) || [...details].length > LIMITS.details) errors.details = MESSAGES.details;
  value.details = details || null;

  const whatsapp = cleanPhone(src.whatsapp ?? '');
  if (whatsapp !== '' && !WHATSAPP.test(whatsapp)) errors.whatsapp = MESSAGES.whatsapp;
  value.whatsapp = whatsapp || null;
  const email = typeof src.email === 'string' ? src.email.trim() : '';
  if (email !== '' && (email.length > 254 || !EMAIL.test(email))) errors.email = MESSAGES.email;
  value.email = email || null;
  if (complete && !value.whatsapp && !value.email && !errors.whatsapp && !errors.email) errors.contact = MESSAGES.contact;

  return { value, errors };
}
