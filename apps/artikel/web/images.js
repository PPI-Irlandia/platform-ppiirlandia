// Prepares a photo in the browser before it is uploaded: at most MAX_SIDE
// pixels a side, drawn again on a canvas. Drawing again drops everything but
// the pixels: the camera data (EXIF), the location (GPS), comments and
// other metadata. The photo is turned the right way up first (the browser
// reads the EXIF orientation), so nothing is lost by dropping it. The
// server checks the result again (server/images.js) and refuses any
// metadata it still finds.
//
// JPEG stays JPEG and PNG stays PNG (transparent parts kept). WebP stays
// WebP where the browser can write it, else JPEG. A PNG that is still over
// MAX_BYTES becomes a JPEG on a white background.

export const MAX_SIDE = 1600;
export const MAX_BYTES = 2 * 1024 * 1024;
export const TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp']);
const QUALITY = 0.85;

export class PhotoError extends Error {
  /** @param {'photo_type' | 'photo_read' | 'photo_big'} code an ERRORS key in labels.js */
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/** The size to draw: the longer side at most `max`, the shape kept. */
export function fitSize(width, height, max = MAX_SIDE) {
  if (!(width > 0) || !(height > 0)) throw new PhotoError('photo_read');
  const scale = Math.min(1, max / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** The type to write for a picked file's type, or null if not allowed. */
export function outputType(type) {
  return TYPES.includes(type) ? type : null;
}

function toBlob(canvas, type) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, type === 'image/png' ? undefined : QUALITY);
  });
}

/**
 * A picked file as a clean photo: { blob, type, width, height }. Throws
 * PhotoError. `win` is the browser window (tests pass a stand-in).
 */
export async function preparePhoto(file, win = globalThis) {
  const wanted = outputType(file?.type);
  if (!wanted) throw new PhotoError('photo_type');
  let bitmap;
  try {
    bitmap = await win.createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new PhotoError('photo_read');
  }
  const { width, height } = fitSize(bitmap.width, bitmap.height);
  const canvas = win.document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const draw = (background) => {
    const context = canvas.getContext('2d');
    context.clearRect(0, 0, width, height);
    if (background) {
      context.fillStyle = background;
      context.fillRect(0, 0, width, height);
    }
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
  };
  try {
    draw(wanted === 'image/png' ? null : '#ffffff');
    let blob = await toBlob(canvas, wanted);
    // A browser that cannot write WebP gives a PNG instead: use JPEG.
    if (blob && blob.type !== wanted) blob = await toBlob(canvas, 'image/jpeg');
    if (blob && blob.type === 'image/png' && blob.size > MAX_BYTES) {
      draw('#ffffff');
      blob = await toBlob(canvas, 'image/jpeg');
    }
    if (!blob || !TYPES.includes(blob.type)) throw new PhotoError('photo_read');
    if (blob.size > MAX_BYTES) throw new PhotoError('photo_big');
    return { blob, type: blob.type, width, height };
  } finally {
    bitmap.close?.();
  }
}
