// How the page writes values: dates, times, fees, weights, cities, and the
// contact links with the approved message (labels.js APPROVED.message).
// Plain functions over plain values (Intl only), shared with the tests
// (tests/unit/format.test.js), so every shown text is checked.

import { APPROVED, TEXTS } from './labels.js';

const regionNames = new Intl.DisplayNames(['id'], { type: 'region' });

// A date-only value ("2027-02-05") is a calendar day: read and written in
// UTC, so no time zone moves it to the day before.
const dayFormat = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortDayFormat = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
// A moment (a timestamp from the database): Irish time.
const timeFormat = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Dublin',
});
const euro = new Intl.NumberFormat('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });
const kg = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 });

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** "2027-02-05" as "5 Februari 2027"; anything else as ''. */
export function formatDay(value) {
  if (typeof value !== 'string' || !DATE.test(value)) return '';
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? '' : dayFormat.format(date);
}

/** "2027-02-05" as "5 Feb 2027" (the filter's short form). */
export function formatShortDay(value) {
  if (typeof value !== 'string' || !DATE.test(value)) return '';
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? '' : shortDayFormat.format(date);
}

/** A moment as "27 Des 2026, 16.51" in Irish time; anything else as ''. */
export function formatTime(value) {
  if (value === null || value === undefined || value === '') return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : timeFormat.format(date);
}

/** A country's name in Bahasa Indonesia: "IE" as "Irlandia". */
export function countryName(code) {
  if (typeof code !== 'string' || !/^[A-Z]{2}$/.test(code)) return '';
  try {
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

/** A city as "Dublin (Irlandia)"; '' without one. */
export function cityText(city) {
  if (!city || typeof city.name !== 'string') return '';
  return `${city.name} (${countryName(city.country)})`;
}

/** A search result with its region, as "Cork, Munster, Irlandia". */
export function cityOption(city) {
  return [city.name, city.region, countryName(city.country)].filter(Boolean).join(', ');
}

/** The route: "Dublin (Irlandia) → Jakarta (Indonesia)". */
export function routeText(post) {
  return `${cityText(post.from) || TEXTS.noCity} → ${cityText(post.to) || TEXTS.noCity}`;
}

/** An amount alone: "€12,50" or "Rp150.000". */
export function amountText(amount, currency) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return '';
  return currency === 'IDR' ? `Rp${whole.format(n)}` : `€${euro.format(n)}`;
}

/** A fee: "€12,50 per kg", "Rp150.000 per barang" or "€50,00 total". */
export function feeText(fee) {
  if (!fee || fee.amount === null || fee.amount === undefined) return '';
  return `${amountText(fee.amount, fee.currency)} ${TEXTS.units[fee.unit] ?? ''}`.trim();
}

/** A weight: "2,5 kg". */
export function kgText(value) {
  const n = Number(value);
  return value === null || value === undefined || !Number.isFinite(n) ? '' : `${kg.format(n)} kg`;
}

/** The weight left: "Penuh" at 0, else "Sisa 5 kg dari 20 kg". */
export function leftText(post) {
  if (post.leftKg === null || post.leftKg === undefined) return '';
  if (Number(post.leftKg) === 0) return APPROVED.full;
  return TEXTS.left(kgText(post.leftKg), kgText(post.maxKg));
}

/** A weight or amount as the form shows it: 2.5 as "2,5". */
export function inputNumber(value, currency) {
  if (value === null || value === undefined) return '';
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  if (currency === 'IDR') return whole.format(n);
  if (currency === 'EUR') return Number.isInteger(n) ? String(n) : n.toFixed(2).replace('.', ',');
  return String(n).replace('.', ',');
}

/** The approved message (labels.js APPROVED.message) for one post. */
export function messageText(post, name) {
  return APPROVED.message({
    name: name || TEXTS.posterFallback,
    from: cityText(post.from),
    to: cityText(post.to),
    date: formatDay(post.handover),
  });
}

/** "https://wa.me/<digits>?text=<message>"; null without a number. */
export function whatsappLink(number, message) {
  if (typeof number !== 'string' || !/^\+[1-9][0-9]{7,14}$/.test(number)) return null;
  return `https://wa.me/${number.slice(1)}?text=${encodeURIComponent(message)}`;
}

/** A mailto: address with the approved subject and the message; null
 * without an email. The address is percent-encoded (RFC 6068), "@" kept. */
export function emailLink(email, message) {
  if (typeof email !== 'string' || !email.includes('@') || /\s/.test(email)) return null;
  const to = encodeURIComponent(email).replace(/%40/g, '@');
  return `mailto:${to}?subject=${encodeURIComponent(APPROVED.emailSubject)}&body=${encodeURIComponent(message)}`;
}
