// Drawing PDF pages with pdf.js (pdfjs-dist), in the browser only: page
// thumbnails ("Atur halaman"), PNG pages ("PDF ke PNG"), the page preview
// ("Tanda tangan"), and the picture re-encoder of "Kompres PDF".
//
// pdf.js reads the PDF in a web worker served from this site
// (/pdfjs/pdf.worker.min.mjs). WebAssembly is off: JPEG 2000 and JBIG2
// pictures use pdf.js's JavaScript decoders (/pdfjs/wasm/*.js), and fonts
// and character maps come from /pdfjs/ too. Nothing is fetched from
// anywhere else, and the file itself is never sent anywhere.

import { GlobalWorkerOptions, getDocument } from 'pdfjs-dist';

import { COMPRESS } from './ops.js';
import { OpError } from './files.js';

GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';

export const PDFJS_OPTIONS = Object.freeze({
  useWasm: false,
  wasmUrl: '/pdfjs/wasm/',
  cMapUrl: '/pdfjs/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: '/pdfjs/standard_fonts/',
  enableXfa: false,
  disableWorkerRendering: true,
});

// The biggest canvas a phone can be trusted with: about 16 million pixels
// and 5000 pixels a side. Larger pages are drawn smaller.
export const MAX_PIXELS = 16_000_000;
export const MAX_SIDE = 5000;

/** Opens a PDF for drawing. pdf.js takes over the bytes it is given, so it
 * gets a copy. */
export async function openView(bytes) {
  try {
    return await getDocument({ data: bytes.slice(), ...PDFJS_OPTIONS }).promise;
  } catch (error) {
    if (error?.name === 'PasswordException') throw new OpError('password');
    throw new OpError('damaged');
  }
}

/** Closes a PDF opened with openView: frees its memory and its worker. */
export function closeView(view) {
  if (view) view.loadingTask.destroy().catch(() => {});
}

/** The scale that keeps a page inside MAX_PIXELS and MAX_SIDE. */
export function safeScale(width, height, scale) {
  const w = width * scale;
  const h = height * scale;
  return scale * Math.min(1, Math.sqrt(MAX_PIXELS / (w * h)), MAX_SIDE / w, MAX_SIDE / h);
}

/** Draws page `number` (1-based) on a new canvas, `scale` pixels per point
 * (made smaller if needed, see safeScale). */
export async function drawPage(view, number, scale) {
  const page = await view.getPage(number);
  try {
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: safeScale(base.width, base.height, scale) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    // pdf.js paints the white paper first.
    await page.render({ canvas, viewport }).promise;
    return canvas;
  } finally {
    page.cleanup();
  }
}

/** Draws a page to fit `width` CSS pixels (sharp on high-density screens). */
export async function drawThumb(view, number, width) {
  const page = await view.getPage(number);
  const base = page.getViewport({ scale: 1 });
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  return drawPage(view, number, (width * ratio) / base.width);
}

export function canvasBlob(canvas, type = 'image/png', quality = undefined) {
  if (typeof canvas.convertToBlob === 'function') return canvas.convertToBlob({ type, quality });
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('canvas'))), type, quality);
  });
}

export async function blobBytes(blob) {
  return new Uint8Array(await blob.arrayBuffer());
}

/** One page as PNG bytes at `dpi` dots per inch. */
export async function pagePng(view, number, dpi) {
  const canvas = await drawPage(view, number, dpi / 72);
  try {
    return await blobBytes(await canvasBlob(canvas));
  } finally {
    // Frees the canvas memory at once (phones).
    canvas.width = 0;
    canvas.height = 0;
  }
}

const newCanvas = (width, height) => {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

/** The browser's re-encoder for compress() (ops.js): the picture at most
 * COMPRESS.maxSide pixels a side, as an RGB JPEG at quality 0.75. */
export async function reencode(picture) {
  let source;
  if (picture.kind === 'jpeg') {
    source = await createImageBitmap(new Blob([picture.bytes], { type: 'image/jpeg' }));
  } else {
    const { data, channels, width, height } = picture;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0, j = 0; i < width * height; i += 1, j += channels) {
      rgba[i * 4] = data[j];
      rgba[i * 4 + 1] = data[channels === 1 ? j : j + 1];
      rgba[i * 4 + 2] = data[channels === 1 ? j : j + 2];
      rgba[i * 4 + 3] = 255;
    }
    source = await createImageBitmap(new ImageData(rgba, width, height));
  }
  try {
    const fit = Math.min(1, COMPRESS.maxSide / Math.max(source.width, source.height));
    const width = Math.max(1, Math.round(source.width * fit));
    const height = Math.max(1, Math.round(source.height * fit));
    const canvas = newCanvas(width, height);
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, 0, 0, width, height);
    const bytes = await blobBytes(await canvasBlob(canvas, 'image/jpeg', 0.75));
    return { bytes, width, height };
  } finally {
    source.close();
  }
}
