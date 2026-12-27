// The post rules shared by the page and the server (web/rules.js): every
// field's limits, the route rule (exactly one end in Ireland), the dates
// (today to 12 months, in Irish time), fees, weights and contacts.
// Made-up values only.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  addMonths, checkDate, checkPost, checkReason, checkReport, cleanPhone, daysBetween, irishToday, lastDate, LIMITS, MESSAGES,
  NOTICE_VERSION, parseAmount, parseKg,
} from '../../web/rules.js';
import { cities, CITY, FIELDS } from './fakes.js';

const TODAY = '2027-01-15';
const check = (changes, complete = true) => checkPost({ ...FIELDS, receiveBy: '2027-01-20', handover: '2027-01-25', ...changes }, { today: TODAY, city: cities.get, complete });

test('the notice version and the limits of the approved plan', () => {
  assert.equal(NOTICE_VERSION, '1.11');
  assert.deepEqual(
    [LIMITS.details, LIMITS.reasonMin, LIMITS.reasonMax, LIMITS.eur, LIMITS.idr, LIMITS.minKg, LIMITS.maxKg, LIMITS.months, LIMITS.drafts, LIMITS.open, LIMITS.contactsPerDay, LIMITS.reportsPerDay, LIMITS.soonDays],
    [1000, 10, 1000, 10_000, 100_000_000, 0.5, 100, 12, 5, 3, 20, 5, 3],
  );
});

test('a complete post: the database shape, cities from the list', () => {
  const { value, errors } = check({});
  assert.deepEqual(errors, {});
  assert.deepEqual(value, {
    from: { id: CITY.dublin, name: 'Dublin', country: 'IE' },
    to: { id: CITY.jakarta, name: 'Jakarta', country: 'ID' },
    receiveBy: '2027-01-20',
    handover: '2027-01-25',
    fee: { amount: 12.5, currency: 'EUR', unit: 'kg' },
    maxKg: 10,
    leftKg: 10,
    details: 'Bisa bawa makanan kering dan buku. Contoh rekaan.',
    whatsapp: '+353870000001',
    email: null,
  });
});

test('the route: exactly one end in Ireland; Belfast counts as abroad', () => {
  assert.deepEqual(check({ from: CITY.jakarta, to: CITY.cork }).errors, {});
  assert.deepEqual(check({ from: CITY.belfast, to: CITY.galway }).errors, {});
  assert.equal(check({ from: CITY.dublin, to: CITY.cork }).errors.to, MESSAGES.route);
  assert.equal(check({ from: CITY.jakarta, to: CITY.surabaya }).errors.to, MESSAGES.route);
  assert.equal(check({ from: CITY.london, to: CITY.belfast }).errors.to, MESSAGES.route);
  for (const bad of [0, -1, 1.5, '2964574', 2 ** 31, 999_999_999]) {
    assert.equal(check({ from: bad }).errors.from, MESSAGES.from, String(bad));
  }
  assert.equal(check({ to: null }).errors.to, MESSAGES.to);
  // A draft may leave a city empty, never a wrong one.
  assert.equal(check({ to: null }, false).errors.to, undefined);
  assert.equal(check({ to: 12 }, false).errors.to, MESSAGES.to);
});

test('dates: real days, today to 12 months, receive by not after handover', () => {
  assert.deepEqual(check({ receiveBy: TODAY, handover: TODAY }).errors, {});
  assert.deepEqual(check({ receiveBy: '2028-01-15', handover: '2028-01-15' }).errors, {});
  assert.equal(check({ handover: '2028-01-16' }).errors.handover, MESSAGES.tooLate);
  assert.equal(check({ receiveBy: '2027-01-14' }).errors.receiveBy, MESSAGES.past);
  assert.equal(check({ receiveBy: '2027-01-26' }).errors.handover, MESSAGES.order);
  for (const bad of ['', '2027-02-30', '27-01-20', '2027-1-20', 20270120, null]) {
    assert.equal(check({ receiveBy: bad }).errors.receiveBy, MESSAGES.receiveBy, String(bad));
    assert.equal(check({ handover: bad }, false).errors.handover, MESSAGES.handover, String(bad));
  }
  assert.equal(addMonths('2027-08-31', 6), '2028-02-29');
  assert.equal(lastDate('2027-01-15'), '2028-01-15');
  assert.equal(daysBetween('2027-03-27', '2027-03-29'), 2, 'over the clock change');
  assert.equal(checkDate('2028-02-29'), '2028-02-29');
  assert.equal(checkDate('2027-02-29'), null);
});

test('today is the Irish day, not the UTC one', () => {
  assert.equal(irishToday(new Date('2027-06-30T23:30:00Z')), '2027-07-01', 'summer time: already the next day');
  assert.equal(irishToday(new Date('2027-01-31T23:30:00Z')), '2027-01-31', 'winter: same as UTC');
});

test('fees: euro with up to 2 decimals, rupiah whole, both with a limit', () => {
  const fee = (amount, currency = 'EUR', unit = 'kg') => check({ fee: { amount, currency, unit } });
  assert.deepEqual(fee('12,50').value.fee, { amount: 12.5, currency: 'EUR', unit: 'kg' });
  assert.deepEqual(fee('0.10', 'EUR', 'total').value.fee, { amount: 0.1, currency: 'EUR', unit: 'total' });
  assert.deepEqual(fee('10000').value.fee.amount, 10_000);
  assert.deepEqual(fee('150.000', 'IDR', 'item').value.fee, { amount: 150_000, currency: 'IDR', unit: 'item' });
  assert.deepEqual(fee('100000000', 'IDR').value.fee.amount, 100_000_000);
  assert.equal(fee(19.99).value.fee.amount, 19.99);
  for (const bad of ['10000,01', '12,505', '0', '-5', 'abc', '1e3', '12,5,0']) assert.equal(fee(bad).errors.fee, MESSAGES.feeEur, bad);
  for (const bad of ['100.000.001', '150,50', '1.50', '0']) assert.equal(fee(bad, 'IDR').errors.fee, MESSAGES.feeIdr, bad);
  assert.equal(fee('12', 'USD').errors.fee, MESSAGES.feeEur);
  assert.equal(fee('12', 'EUR', 'week').errors.fee, MESSAGES.feeEur);
  assert.equal(check({ fee: { amount: '', currency: 'EUR', unit: 'kg' } }).errors.fee, MESSAGES.fee);
  assert.equal(check({ fee: null }, false).errors.fee, undefined);
  assert.equal(parseAmount('1 500 000', 'IDR'), 1_500_000);
});

test('weights: 0.5 to 100 in steps of 0.5; weight left 0 to the maximum, empty is the maximum', () => {
  assert.equal(check({ maxKg: '0,5' }).value.maxKg, 0.5);
  assert.equal(check({ maxKg: '100' }).value.maxKg, 100);
  assert.equal(check({ maxKg: 22.5 }).value.maxKg, 22.5);
  for (const bad of ['0', '100,5', '2,3', '-1', 'abc', '1000']) assert.equal(check({ maxKg: bad }).errors.maxKg, MESSAGES.maxKg, bad);
  assert.equal(check({ maxKg: '' }).errors.maxKg, MESSAGES.maxKg);
  assert.equal(check({ maxKg: '' }, false).errors.maxKg, undefined);
  assert.equal(check({ maxKg: '10', leftKg: '0' }).value.leftKg, 0);
  assert.equal(check({ maxKg: '10', leftKg: '2,5' }).value.leftKg, 2.5);
  assert.equal(check({ maxKg: '10', leftKg: '' }).value.leftKg, 10);
  assert.equal(check({ maxKg: '10', leftKg: '10,5' }).errors.leftKg, MESSAGES.leftKg);
  assert.equal(check({ maxKg: '10', leftKg: '1,2' }).errors.leftKg, MESSAGES.leftKg);
  assert.deepEqual([parseKg(''), parseKg(null), parseKg(' 3 '), parseKg('3.25')], [null, null, 3, Number.NaN]);
});

test('details: up to 1000 characters, no control characters', () => {
  assert.equal(check({ details: 'a'.repeat(1000) }).errors.details, undefined);
  assert.equal(check({ details: '😀'.repeat(1000) }).errors.details, undefined, 'characters, not bytes');
  assert.equal(check({ details: 'a'.repeat(1001) }).errors.details, MESSAGES.details);
  assert.equal(check({ details: 'a\u0007b' }).errors.details, MESSAGES.details);
  assert.equal(check({ details: '  baris 1\r\nbaris 2  ' }).value.details, 'baris 1\nbaris 2');
  assert.equal(check({ details: '   ' }).value.details, null);
});

test('contact: a WhatsApp number with a country code and/or an email, at least one', () => {
  assert.equal(check({ whatsapp: '+62 812-0000-0001' }).value.whatsapp, '+6281200000001');
  assert.equal(cleanPhone('(+353) 87.000.0001'), '+353870000001');
  for (const bad of ['0870000001', '+0870000001', '+1234567', '+1234567890123456', '+353abc']) {
    assert.equal(check({ whatsapp: bad }).errors.whatsapp, MESSAGES.whatsapp, bad);
  }
  assert.deepEqual(check({ whatsapp: '', email: 'anggota@example.test' }).errors, {});
  assert.equal(check({ whatsapp: '', email: 'anggota@example.test' }).value.email, 'anggota@example.test');
  for (const bad of ['anggota', 'a@b', 'a b@example.test', `${'a'.repeat(250)}@x.test`]) {
    assert.equal(check({ email: bad }).errors.email, MESSAGES.email, bad);
  }
  assert.equal(check({ whatsapp: '', email: '' }).errors.contact, MESSAGES.contact);
  assert.equal(check({ whatsapp: '', email: '' }, false).errors.contact, undefined, 'a draft may leave both empty');
  assert.equal(check({ whatsapp: 'x', email: '' }).errors.contact, undefined, 'one message per field');
});

test('a draft needs only valid values; garbage input is a list of errors, not a crash', () => {
  assert.deepEqual(checkPost({ receiveBy: '2027-01-20', handover: '2027-01-25' }, { today: TODAY, city: cities.get }).errors, {});
  for (const input of [null, [], 'x', 5, { fee: 'x', from: {} }]) {
    const { errors } = checkPost(input, { today: TODAY, city: cities.get, complete: true });
    assert.ok(errors.receiveBy && errors.handover && errors.from && errors.contact, JSON.stringify(input));
  }
});

test('reasons (10-1000 characters) and reports', () => {
  assert.equal(checkReason('  Terlalu pendek  '), 'Terlalu pendek');
  assert.equal(checkReason('pendek'), null);
  assert.equal(checkReason('a'.repeat(1001)), null);
  assert.equal(checkReason('alasan\u0000panjang'), null);
  assert.equal(checkReason(5), null);
  assert.deepEqual(checkReport({ reason: 'scam', note: '' }), { reason: 'scam', note: null });
  assert.deepEqual(checkReport({ reason: 'other', note: ' Catatan rekaan ' }), { reason: 'other', note: 'Catatan rekaan' });
  assert.deepEqual(checkReport({ reason: 'spam' }).errors, { reason: MESSAGES.reportReason });
  assert.deepEqual(checkReport({ reason: 'wrong', note: 'a'.repeat(501) }).errors, { note: MESSAGES.note });
  assert.deepEqual(checkReport(null).errors, { reason: MESSAGES.reportReason });
});
