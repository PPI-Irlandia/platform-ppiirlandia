// The texts the page shows for values: real dates in every list, fees,
// weights, cities and the contact links with the approved message
// (web/format.js). The page builds every shown date with these functions,
// so the exact strings are checked here. Made-up values only.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  amountText, cityOption, cityText, countryName, emailLink, feeText, formatDay, formatShortDay, formatTime, inputNumber, kgText, leftText,
  messageText, routeText, whatsappLink,
} from '../../web/format.js';
import { APPROVED } from '../../web/labels.js';

const post = {
  from: { id: 2964574, name: 'Dublin', country: 'IE' },
  to: { id: 1642911, name: 'Jakarta', country: 'ID' },
  handover: '2027-02-05',
};

test('dates: the full Indonesian date, the calendar day never moved by a time zone', () => {
  assert.equal(formatDay('2027-02-05'), '5 Februari 2027');
  assert.equal(formatDay('2027-12-31'), '31 Desember 2027');
  assert.equal(formatDay('2027-01-01'), '1 Januari 2027');
  assert.equal(formatShortDay('2027-08-17'), '17 Agu 2027');
  for (const bad of ['', null, undefined, '2027-2-5', '5 Feb', 20270205]) {
    assert.equal(formatDay(bad), '', String(bad));
    assert.equal(formatShortDay(bad), '', String(bad));
  }
});

test('moments: Irish time, winter and summer', () => {
  assert.equal(formatTime('2026-12-27T16:51:00Z'), '27 Des 2026, 16.51');
  assert.equal(formatTime('2027-07-01T09:05:00Z'), '1 Jul 2027, 10.05', 'summer time is UTC+1');
  assert.equal(formatTime('2027-03-31T23:30:00Z'), '1 Apr 2027, 00.30');
  for (const bad of [null, undefined, '', 'nonsense']) assert.equal(formatTime(bad), '', String(bad));
});

test('cities and routes in Bahasa Indonesia', () => {
  assert.deepEqual([countryName('IE'), countryName('ID'), countryName('GB')], ['Irlandia', 'Indonesia', 'Inggris Raya']);
  assert.equal(countryName('xx'), '');
  assert.equal(cityText(post.from), 'Dublin (Irlandia)');
  assert.equal(cityText(null), '');
  assert.equal(cityOption({ name: 'Cork', region: 'Munster', country: 'IE' }), 'Cork, Munster, Irlandia');
  assert.equal(cityOption({ name: 'Jakarta', region: null, country: 'ID' }), 'Jakarta, Indonesia');
  assert.equal(routeText(post), 'Dublin (Irlandia) → Jakarta (Indonesia)');
  assert.equal(routeText({ from: null, to: post.to }), 'kota belum dipilih → Jakarta (Indonesia)');
});

test('fees, weights and the weight left', () => {
  assert.equal(amountText(12.5, 'EUR'), '€12,50');
  assert.equal(amountText(10000, 'EUR'), '€10.000,00');
  assert.equal(amountText(150000, 'IDR'), 'Rp150.000');
  assert.equal(amountText('x', 'EUR'), '');
  assert.equal(feeText({ amount: 12.5, currency: 'EUR', unit: 'kg' }), '€12,50 per kg');
  assert.equal(feeText({ amount: 150000, currency: 'IDR', unit: 'item' }), 'Rp150.000 per barang');
  assert.equal(feeText({ amount: 50, currency: 'EUR', unit: 'total' }), '€50,00 total');
  assert.equal(feeText(null), '');
  assert.deepEqual([kgText(2.5), kgText(20), kgText(null), kgText('x')], ['2,5 kg', '20 kg', '', '']);
  assert.equal(leftText({ leftKg: 5, maxKg: 20 }), 'Sisa 5 kg dari 20 kg');
  assert.equal(leftText({ leftKg: 0, maxKg: 20 }), APPROVED.full);
  assert.equal(leftText({ leftKg: null, maxKg: 20 }), '');
});

test('form values: what the page puts back into the fields', () => {
  assert.equal(inputNumber(2.5), '2,5');
  assert.equal(inputNumber(12.5, 'EUR'), '12,50');
  assert.equal(inputNumber(12, 'EUR'), '12');
  assert.equal(inputNumber(150000, 'IDR'), '150.000');
  assert.equal(inputNumber(null), '');
});

test('the approved message and the contact links', () => {
  const text = messageText(post, 'Anggota Contoh');
  assert.equal(text, 'Halo Anggota Contoh, saya melihat jastip Anda di Jastip Market PPI Irlandia: Dublin (Irlandia) ke Jakarta (Indonesia), barang diserahkan 5 Februari 2027. Apakah masih ada tempat untuk sekitar ... kg? Barang saya: ...');
  assert.match(messageText(post, ''), /^Halo Kak, /);
  assert.equal(whatsappLink('+353870000001', 'Halo & ya?'), 'https://wa.me/353870000001?text=Halo%20%26%20ya%3F');
  assert.equal(whatsappLink('0870000001', 'x'), null);
  assert.equal(whatsappLink(null, 'x'), null);
  assert.equal(emailLink('anggota+jastip@example.test', 'Halo & ya'),
    'mailto:anggota%2Bjastip@example.test?subject=Jastip%20Market%20PPI%20Irlandia&body=Halo%20%26%20ya');
  assert.equal(emailLink('a b@example.test', 'x'), null);
  assert.equal(emailLink(null, 'x'), null);
  // Nothing in the message can add a header to the email link.
  assert.ok(!emailLink('a@example.test', 'x\r\nBcc: b@example.test').includes('\n'));
});
