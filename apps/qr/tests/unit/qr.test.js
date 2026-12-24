// The QR code with the logo still reads as the link, for every colour, at the
// shortest and the longest allowed link (decoded with the qr library's own
// decoder; CI also decodes the SVG files with zbar, tests/decode/).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import decodeQR from 'qr/decode.js';

import { MAX_LINK } from '../../web/link.js';
import { COLOURS, parseLogo } from '../../web/logo.js';
import { BORDER, buildQr, LOGO_SHARE, rasterise, toSvg } from '../../web/qr.js';

const logo = (colour) => parseLogo(readFileSync(new URL(`../../../../assets/brand/ppi-8bit-${colour}.svg`, import.meta.url), 'utf8'));
const SHORT = 'https://ppiirlandia.com/';
const LONG = `https://example.com/${'a1'.repeat(MAX_LINK)}`.slice(0, MAX_LINK);

test('every colour reads back as the link (short and 500-character links)', () => {
  for (const link of [SHORT, LONG]) {
    for (const colour of COLOURS) {
      const model = buildQr(link, logo(colour));
      assert.equal(decodeQR(rasterise(model, 4)), link, `${colour}, ${link.length} characters`);
    }
  }
});

test('the logo is 20% of the width, centred, with a white margin', () => {
  for (const link of [SHORT, LONG]) {
    const model = buildQr(link, logo('coral'));
    const { box, logoBox } = model;
    assert.equal(model.n, model.size + 2 * BORDER);
    assert.ok(Math.abs(logoBox.size - model.size * LOGO_SHARE) < 1e-9, 'logo = 20% of the code width');
    assert.equal(box.x * 2 + box.size, model.n, 'cleared square centred');
    assert.ok(Math.abs(logoBox.x * 2 + logoBox.size - model.n) < 1e-9, 'logo centred');
    assert.ok(logoBox.x - box.x >= 0.5, 'at least half a module of white');
    assert.ok(box.size / model.size <= 0.26, 'cleared square stays small');
  }
});

test('links of every length up to 500 characters read back', () => {
  for (let length = 20; length <= MAX_LINK; length += 15) {
    const link = `https://example.com/${'b7'.repeat(length)}`.slice(0, length);
    for (const colour of [COLOURS[length % COLOURS.length]]) {
      assert.equal(decodeQR(rasterise(buildQr(link, logo(colour)), 4)), link, `${colour}, ${length} characters`);
    }
  }
});

test('without the logo: the plain code, nothing cleared, still reads back', () => {
  for (const link of [SHORT, LONG]) {
    const plain = buildQr(link, null);
    const withLogo = buildQr(link, logo('coral'));
    assert.equal(plain.n, withLogo.n, 'same size with or without the logo');
    assert.equal(plain.box, null);
    assert.equal(plain.logoBox, null);
    const centre = Math.floor(plain.n / 2);
    const { box } = withLogo;
    const cleared = plain.dark.slice(box.y, box.y + box.size).some((row) => row.slice(box.x, box.x + box.size).some(Boolean));
    assert.ok(cleared, 'the middle keeps its modules');
    assert.ok(withLogo.dark[centre].slice(box.x, box.x + box.size).every((on) => !on), 'with the logo the middle is cleared');
    assert.equal(decodeQR(rasterise(plain, 4)), link, `${link.length} characters`);
    const svg = toSvg(plain, 'example.com');
    assert.ok(!svg.includes('<svg x='), 'no logo in the SVG');
    assert.equal((svg.match(/<rect /g) ?? []).length, 1, 'only the white background');
  }
});

test('the logo must be squares from parseLogo or null', () => {
  for (const bad of [undefined, 'coral', {}]) assert.throws(() => buildQr(SHORT, bad), String(bad));
});

test('a link too long for any QR code throws (the page checks length first)', () => {
  assert.throws(() => buildQr(`https://example.com/${'x'.repeat(4000)}`, logo('coral')));
});

test('the SVG holds only squares, a path and the domain as escaped text', () => {
  const model = buildQr(SHORT, logo('teal'));
  const svg = toSvg(model, '<b>&"x"</b>');
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.ok(svg.includes('&#60;b&#62;&#38;&#34;x&#34;&#60;/b&#62;'));
  assert.ok(!svg.includes('<b>'));
  assert.doesNotMatch(svg, /<script|<image|<foreignObject|href=|url\(|\son[a-z]+=/i);
});
