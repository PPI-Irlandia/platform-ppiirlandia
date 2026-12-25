// The nine tools of the PDF Tool page: what each shows and does. Files stay
// in this tab's memory while a tool is open and are dropped when it closes;
// results are offered as downloads made in the browser (blob URLs). The PDF
// work itself is in ops.js (pdf-lib), drawing pages in render.js (pdf.js)
// and ZIP files in zip.js; they load only when a tool first needs them.
//
// Every value goes into the page as text (h() makes text nodes), never as
// HTML.

import { ERRORS, TEXTS } from './labels.js';
import { LIMITS, OpError, baseName, checkSizes, errorText, formatSize, pagesOf, parseRanges, sniff } from './files.js';

const ops = () => import('./ops.js');
const render = () => import('./render.js');
const zip = () => import('./zip.js');

/** Makes an element. Strings and numbers become text nodes, never HTML. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (key === 'class') el.className = v;
    else if (key.startsWith('on') && typeof v === 'function') el.addEventListener(key.slice(2), v);
    else el.setAttribute(key, v === true ? '' : String(v));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

let lastId = 0;
const uid = (prefix) => `${prefix}-${(lastId += 1)}`;
const nextFrame = () => new Promise((resolve) => { requestAnimationFrame(() => setTimeout(resolve, 0)); });

/** A message for the member that is not an OpError (size checks). */
class Shown extends Error {
  constructor(text, file = '') {
    super(text);
    this.text = text;
    this.file = file;
  }
}
const textOf = (error) => (error instanceof Shown ? error.text : errorText(error));

function alertBox(kind, text, { role = kind === 'danger' ? 'alert' : 'status', file = '' } = {}) {
  return h('div', { class: `alert alert-${kind}`, role },
    h('span', { class: `icon icon-${kind}`, 'aria-hidden': 'true' }),
    h('div', { class: 'alert-body' }, file ? h('p', { class: 'alert-file' }, file) : null, h('p', {}, text)));
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ------------------------------------------------------------ controls -----
function fieldError() {
  const el = h('p', { class: 'field-error', role: 'alert', id: uid('error'), hidden: true });
  return {
    el,
    set(input, text) {
      el.replaceChildren(...(text ? [h('span', { class: 'icon icon-danger', 'aria-hidden': 'true' }), h('span', {}, text)] : []));
      el.hidden = !text;
      input.setAttribute('aria-invalid', text ? 'true' : 'false');
      if (text) input.focus();
    },
  };
}

/** A text or number field with its label, help line and error line. */
function field(label, attrs, help = '') {
  const id = uid('field');
  const error = fieldError();
  const helpId = help ? uid('help') : null;
  const input = h('input', { id, class: 'input', 'aria-describedby': [helpId, error.el.id].filter(Boolean).join(' '), ...attrs });
  const el = h('div', { class: 'field' },
    h('label', { for: id }, label),
    input,
    help ? h('p', { id: helpId, class: 'help' }, help) : null,
    error.el);
  return { el, input, error: (text) => error.set(input, text) };
}

/** Radio buttons: options [[value, label]]. */
function radios(legend, options, value, onChange = () => {}) {
  const name = uid('choice');
  const el = h('fieldset', { class: 'choices' }, h('legend', {}, legend),
    ...options.map(([v, label]) => {
      const id = uid('option');
      return h('div', { class: 'choice' },
        h('input', { type: 'radio', id, name, value: v, checked: v === value, onchange: () => onChange(v) }),
        h('label', { for: id }, label));
    }));
  return { el, get: () => el.querySelector('input:checked').value };
}

function checkbox(label, help = '') {
  const id = uid('check');
  const helpId = help ? uid('help') : null;
  const input = h('input', { type: 'checkbox', id, 'aria-describedby': helpId });
  const el = h('div', { class: 'check' }, input, h('div', {},
    h('label', { for: id }, label),
    help ? h('p', { id: helpId, class: 'help' }, help) : null));
  return { el, input };
}

function select(label, options, value) {
  const id = uid('select');
  const input = h('select', { id, class: 'input' }, ...options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)));
  return { el: h('div', { class: 'field' }, h('label', { for: id }, label), input), input };
}

// ------------------------------------------------------------ files --------
/** A button that opens the file chooser, and a drop area around it. */
function picker({ kind, multiple, label, onPick }) {
  const accept = kind === 'pdf' ? 'application/pdf,.pdf' : 'image/jpeg,image/png,.jpg,.jpeg,.png';
  const input = h('input', { type: 'file', class: 'visually-hidden', tabindex: '-1', 'aria-hidden': 'true', accept, multiple });
  const button = h('button', { type: 'button', class: 'btn btn-secondary', onclick: () => input.click() }, label);
  input.addEventListener('change', () => {
    const files = [...input.files];
    input.value = '';
    if (files.length) onPick(files);
  });
  const zone = h('div', { class: 'drop' }, button, input);
  zone.addEventListener('dragover', (event) => { event.preventDefault(); zone.classList.add('drop-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drop-over'));
  zone.addEventListener('drop', (event) => {
    event.preventDefault();
    zone.classList.remove('drop-over');
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length) onPick(multiple ? files : files.slice(0, 1));
  });
  return { el: zone, button, setLabel: (text) => { button.textContent = text; } };
}

/** Reads picked PDFs: limits first, then kind (first bytes), then pages. */
async function readPdfs(files, { max, already = 0 }) {
  const problem = checkSizes(files, { kind: 'pdf', max, already });
  if (problem) throw new Shown(problem);
  const { countPages } = await ops();
  const out = [];
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (sniff(bytes.subarray(0, 1024)) !== 'pdf') throw new Shown(ERRORS.notPdf, file.name);
    try {
      out.push({ name: file.name, bytes, pages: await countPages(bytes) });
    } catch (error) {
      throw new Shown(textOf(error), file.name);
    }
  }
  return out;
}

async function readImages(files, { max, already = 0 }) {
  const problem = checkSizes(files, { kind: 'image', max, already });
  if (problem) throw new Shown(problem);
  const out = [];
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const kind = sniff(bytes.subarray(0, 16));
    if (kind !== 'jpeg' && kind !== 'png') throw new Shown(ERRORS.notImage, file.name);
    out.push({ name: file.name, bytes, kind });
  }
  return out;
}

/** The list of picked files with Naik, Turun and Hapus. */
function orderedList(items, describe, onChange) {
  const el = h('ol', { class: 'files' });
  const move = (from, to, act) => {
    const [item] = items.splice(from, 1);
    items.splice(to, 0, item);
    draw({ index: to, act });
  };
  function draw(focus) {
    el.replaceChildren(...items.map((item, i) => h('li', {},
      h('div', { class: 'file-text' },
        h('span', { class: 'file-name' }, item.name),
        h('span', { class: 'file-meta' }, describe(item))),
      h('div', { class: 'file-actions' },
        h('button', { type: 'button', class: 'btn btn-tertiary', 'data-act': 'up', disabled: i === 0, 'aria-label': `${TEXTS.up}: ${item.name}`, onclick: () => move(i, i - 1, 'up') }, TEXTS.up),
        h('button', { type: 'button', class: 'btn btn-tertiary', 'data-act': 'down', disabled: i === items.length - 1, 'aria-label': `${TEXTS.down}: ${item.name}`, onclick: () => move(i, i + 1, 'down') }, TEXTS.down),
        h('button', {
          type: 'button',
          class: 'btn btn-tertiary',
          'aria-label': `${TEXTS.remove}: ${item.name}`,
          onclick: () => { items.splice(i, 1); draw({ index: Math.min(i, items.length - 1), act: 'remove' }); },
        }, TEXTS.remove)))));
    if (focus && items.length) {
      const row = el.children[focus.index];
      const wanted = focus.act === 'remove' ? null : row.querySelector(`[data-act="${focus.act}"]:not(:disabled)`);
      (wanted ?? row.querySelector('button:not(:disabled)'))?.focus();
    }
    onChange();
  }
  return { el, draw };
}

// ------------------------------------------------------------ the frame ----
/**
 * What every tool has: an area for messages, a status line while it works,
 * and the result with its download button.
 */
function frame(ctx) {
  const message = h('div', { class: 'message' });
  const status = h('p', { class: 'status', role: 'status' });
  const result = h('div', { class: 'result', hidden: true });
  const ui = {
    message,
    status,
    result,
    clear() {
      message.replaceChildren();
      result.hidden = true;
      result.replaceChildren();
    },
    fail(error, kind = 'danger') {
      const file = error instanceof Shown ? error.file : '';
      message.replaceChildren(alertBox(error instanceof OpError && error.key === 'notSmaller' ? 'warning' : kind, textOf(error), { file }));
    },
    say(text) { status.textContent = text; },
    /** Busy button and status while `work` runs; errors become messages. */
    async run(button, work) {
      if (button.disabled) return;
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      ui.clear();
      ui.say(TEXTS.working);
      await nextFrame();
      try {
        await work();
      } catch (error) {
        ui.fail(error);
      } finally {
        button.disabled = false;
        button.removeAttribute('aria-busy');
        ui.say('');
      }
    },
    /** Shows the finished file(s): one file as it is, more as a ZIP. */
    async done(files, zipName, note = '') {
      let file = files[0];
      if (files.length > 1) {
        const { makeZip } = await zip();
        file = { name: zipName, bytes: makeZip(files), type: 'application/zip' };
      }
      const blob = new Blob([file.bytes], { type: file.type });
      const button = h('button', { type: 'button', class: 'btn', onclick: () => download(blob, file.name) }, TEXTS.download);
      result.replaceChildren(
        alertBox('success', note ? `${TEXTS.done} ${note}` : TEXTS.done),
        h('p', { class: 'result-name' }, `${file.name} · ${formatSize(blob.size)}`),
        h('div', { class: 'actions' }, button,
          h('button', { type: 'button', class: 'btn btn-secondary', onclick: ctx.restart }, TEXTS.startOver)));
      result.hidden = false;
      button.focus();
    },
  };
  return ui;
}

const pdfFile = (bytes, name) => ({ name, bytes, type: 'application/pdf' });

/**
 * One PDF: the chooser, then the file's name, pages and size, and the
 * tool's own options (made by `build(file)`).
 */
function oneFile(ctx, ui, build) {
  const area = h('div', { class: 'options' });
  const info = h('p', { class: 'file-info', hidden: true });
  const choose = picker({
    kind: 'pdf',
    multiple: false,
    label: TEXTS.pickPdf,
    onPick: async (files) => {
      ui.clear();
      ui.say(TEXTS.reading);
      try {
        const [file] = await readPdfs(files, { max: 1 });
        ctx.cleanup();
        info.textContent = `${file.name} · ${TEXTS.pages(file.pages)} · ${formatSize(file.bytes.length)}`;
        info.hidden = false;
        choose.setLabel(TEXTS.changeFile);
        area.replaceChildren(...[build(file)].flat());
      } catch (error) {
        ui.fail(error);
      } finally {
        ui.say('');
      }
    },
  });
  return [choose.el, info, area];
}

// ------------------------------------------------------------ tools --------
function mergeTool(tool, ctx, ui) {
  const items = [];
  const action = h('button', { type: 'button', class: 'btn', onclick: () => ui.run(action, run) }, tool.action);
  const choose = picker({
    kind: 'pdf',
    multiple: true,
    label: TEXTS.pickPdfs,
    onPick: async (files) => {
      ui.clear();
      ui.say(TEXTS.reading);
      try {
        const already = items.reduce((sum, it) => sum + it.bytes.length, 0);
        if (items.length + files.length > LIMITS.mergeFiles) throw new Shown(ERRORS.tooManyPdf(LIMITS.mergeFiles));
        items.push(...await readPdfs(files, { max: LIMITS.mergeFiles, already }));
        list.draw();
      } catch (error) {
        ui.fail(error);
      } finally {
        ui.say('');
      }
    },
  });
  const list = orderedList(items, (it) => `${TEXTS.pages(it.pages)} · ${formatSize(it.bytes.length)}`, () => {
    choose.setLabel(items.length ? TEXTS.addMore : TEXTS.pickPdfs);
  });
  async function run() {
    if (items.length < 2) throw new Shown(ERRORS.needTwo);
    const { merge } = await ops();
    const bytes = await merge(items.map((it) => it.bytes));
    await ui.done([pdfFile(bytes, `${baseName(items[0].name)}-gabungan.pdf`)]);
  }
  return [choose.el, list.el, h('div', { class: 'actions' }, action)];
}

function splitTool(tool, ctx, ui) {
  return oneFile(ctx, ui, (file) => {
    const ranges = field(TEXTS.rangesLabel, { type: 'text', inputmode: 'numeric', autocomplete: 'off', spellcheck: 'false', disabled: true }, TEXTS.rangesHelp);
    const mode = radios(TEXTS.chooseMode, [['every', TEXTS.splitEvery], ['ranges', TEXTS.splitRanges]], 'every', (v) => {
      ranges.input.disabled = v !== 'ranges';
      if (v === 'ranges') ranges.input.focus();
    });
    const action = h('button', { type: 'button', class: 'btn', onclick: () => ui.run(action, run) }, tool.action);
    async function run() {
      let list;
      if (mode.get() === 'every') {
        list = Array.from({ length: file.pages }, (_, i) => [i + 1, i + 1]);
      } else {
        const parsed = parseRanges(ranges.input.value, file.pages);
        ranges.error(parsed.error ?? '');
        if (parsed.error) return;
        list = parsed.ranges;
      }
      const { split } = await ops();
      const parts = await split(file.bytes, list);
      const base = baseName(file.name);
      await ui.done(parts.map((bytes, i) => {
        const [from, to] = list[i];
        return pdfFile(bytes, `${base}-hal-${from}${to === from ? '' : `-${to}`}.pdf`);
      }), `${base}-pisah.zip`);
    }
    return [mode.el, ranges.el, h('p', { class: 'help' }, TEXTS.zipHelp), h('div', { class: 'actions' }, action)];
  });
}

function organizeTool(tool, ctx, ui) {
  return oneFile(ctx, ui, (file) => {
    const items = Array.from({ length: file.pages }, (_, index) => ({ index, turn: 0, removed: false }));
    const thumbs = new Map(); // original page index -> canvas holder
    const grid = h('ol', { class: 'pages' });
    let view = null;
    let observer = null;
    const queue = [];
    let drawing = false;

    async function drawNext() {
      if (drawing) return;
      drawing = true;
      try {
        while (queue.length && view) {
          const index = queue.shift();
          const holder = thumbs.get(index);
          if (holder.dataset.drawn) continue;
          holder.dataset.drawn = 'yes';
          try {
            const { drawThumb } = await render();
            const canvas = await drawThumb(view, index + 1, file.pages > 100 ? 80 : 120);
            canvas.setAttribute('aria-hidden', 'true');
            holder.replaceChildren(canvas);
            turnThumb(index);
          } catch {
            // the page number alone stays as the card's picture
          }
        }
      } finally {
        drawing = false;
      }
    }

    function turnThumb(index) {
      const canvas = thumbs.get(index).firstElementChild;
      const item = items.find((it) => it.index === index);
      if (canvas) canvas.style.transform = item.turn ? `rotate(${item.turn}deg)` : '';
    }

    function holderFor(index) {
      if (!thumbs.has(index)) {
        const holder = h('div', { class: 'thumb' });
        thumbs.set(index, holder);
        observer?.observe(holder);
      }
      return thumbs.get(index);
    }

    let dragFrom = null;
    function draw(focus) {
      grid.replaceChildren(...items.map((item, i) => {
        const label = TEXTS.page(item.index + 1);
        const card = h('li', { class: item.removed ? 'page page-removed' : 'page', draggable: 'true' },
          holderFor(item.index),
          h('p', { class: 'page-name' }, label),
          item.removed ? h('p', { class: 'page-note' }, TEXTS.removed) : null,
          h('div', { class: 'page-actions' },
            h('button', { type: 'button', class: 'btn btn-tertiary', 'data-act': 'turn', 'aria-label': `${TEXTS.rotate}: ${label}`, onclick: () => { item.turn = (item.turn + 90) % 360; turnThumb(item.index); } }, TEXTS.rotate),
            h('button', { type: 'button', class: 'btn btn-tertiary', 'data-act': 'up', disabled: i === 0, 'aria-label': `${TEXTS.up}: ${label}`, onclick: () => move(i, i - 1, 'up') }, TEXTS.up),
            h('button', { type: 'button', class: 'btn btn-tertiary', 'data-act': 'down', disabled: i === items.length - 1, 'aria-label': `${TEXTS.down}: ${label}`, onclick: () => move(i, i + 1, 'down') }, TEXTS.down),
            h('button', {
              type: 'button',
              class: 'btn btn-tertiary',
              'data-act': 'remove',
              'aria-label': `${item.removed ? TEXTS.restore : TEXTS.remove}: ${label}`,
              onclick: () => { item.removed = !item.removed; draw({ index: i, act: 'remove' }); },
            }, item.removed ? TEXTS.restore : TEXTS.remove)));
        card.addEventListener('dragstart', (event) => { dragFrom = i; event.dataTransfer.effectAllowed = 'move'; });
        card.addEventListener('dragover', (event) => { event.preventDefault(); });
        card.addEventListener('drop', (event) => {
          event.preventDefault();
          if (dragFrom !== null && dragFrom !== i) move(dragFrom, i, null);
          dragFrom = null;
        });
        return card;
      }));
      for (const item of items) turnThumb(item.index);
      if (focus) {
        const row = grid.children[focus.index];
        (row?.querySelector(`[data-act="${focus.act}"]:not(:disabled)`) ?? row?.querySelector('button:not(:disabled)'))?.focus();
      }
    }
    function move(from, to, act) {
      const [item] = items.splice(from, 1);
      items.splice(to, 0, item);
      draw(act ? { index: to, act } : null);
    }

    const keep = field(TEXTS.keepLabel, { type: 'text', inputmode: 'numeric', autocomplete: 'off', spellcheck: 'false' }, TEXTS.keepHelp);
    const apply = h('button', {
      type: 'button',
      class: 'btn btn-secondary',
      onclick: () => {
        const parsed = parseRanges(keep.input.value, file.pages);
        keep.error(parsed.error ?? '');
        if (parsed.error) return;
        const wanted = new Set(pagesOf(parsed.ranges).map((p) => p - 1));
        for (const item of items) item.removed = !wanted.has(item.index);
        draw();
      },
    }, TEXTS.keepApply);
    const action = h('button', { type: 'button', class: 'btn', onclick: () => ui.run(action, run) }, tool.action);
    async function run() {
      const { organize } = await ops();
      const bytes = await organize(file.bytes, items.filter((it) => !it.removed).map(({ index, turn }) => ({ index, turn })));
      await ui.done([pdfFile(bytes, `${baseName(file.name)}-diatur.pdf`)]);
    }

    // Thumbnails are drawn when they come into view, one at a time.
    observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        const index = [...thumbs].find(([, el]) => el === entry.target)?.[0];
        if (index !== undefined) queue.push(index);
      }
      drawNext();
    }, { rootMargin: '200px' });
    draw();
    let closed = false;
    let closeView = () => {};
    ctx.onClose(() => { closed = true; closeView(view); view = null; observer.disconnect(); });
    render().then((pdfjs) => { closeView = pdfjs.closeView; return pdfjs.openView(file.bytes); }).then((opened) => {
      if (closed) {
        closeView(opened);
        return;
      }
      view = opened;
      drawNext();
    }).catch(() => {});
    return [
      h('p', { class: 'help' }, TEXTS.organizeHelp),
      grid,
      keep.el,
      h('div', { class: 'actions' }, apply),
      h('div', { class: 'actions' }, action),
    ];
  });
}

function imagesTool(tool, ctx, ui) {
  const items = [];
  const size = radios(TEXTS.pageSize, [['image', TEXTS.sizeImage], ['a4', TEXTS.sizeA4]], 'image');
  const action = h('button', { type: 'button', class: 'btn', onclick: () => ui.run(action, run) }, tool.action);
  const choose = picker({
    kind: 'image',
    multiple: true,
    label: TEXTS.pickImages,
    onPick: async (files) => {
      ui.clear();
      ui.say(TEXTS.reading);
      try {
        const already = items.reduce((sum, it) => sum + it.bytes.length, 0);
        if (items.length + files.length > LIMITS.images) throw new Shown(ERRORS.tooManyImages(LIMITS.images));
        items.push(...await readImages(files, { max: LIMITS.images, already }));
        list.draw();
      } catch (error) {
        ui.fail(error);
      } finally {
        ui.say('');
      }
    },
  });
  const list = orderedList(items, (it) => `${it.kind === 'jpeg' ? 'JPG' : 'PNG'} · ${formatSize(it.bytes.length)}`, () => {
    choose.setLabel(items.length ? TEXTS.addMore : TEXTS.pickImages);
  });
  async function run() {
    if (items.length === 0) throw new Shown(ERRORS.needFile);
    const { imagesToPdf } = await ops();
    const bytes = await imagesToPdf(items, size.get());
    await ui.done([pdfFile(bytes, `${baseName(items[0].name)}.pdf`)]);
  }
  return [choose.el, list.el, size.el, h('div', { class: 'actions' }, action)];
}

function pngTool(tool, ctx, ui) {
  return oneFile(ctx, ui, (file) => {
    const dpi = radios(TEXTS.quality, [['72', TEXTS.dpi72], ['150', TEXTS.dpi150], ['300', TEXTS.dpi300]], '150');
    const ranges = field(TEXTS.rangesLabel, { type: 'text', inputmode: 'numeric', autocomplete: 'off', spellcheck: 'false', disabled: true }, TEXTS.pngPagesHelp);
    const which = radios(TEXTS.whichPages, [['all', TEXTS.allPages], ['some', TEXTS.somePages]], 'all', (v) => {
      ranges.input.disabled = v !== 'some';
      if (v === 'some') ranges.input.focus();
    });
    const action = h('button', { type: 'button', class: 'btn', onclick: () => ui.run(action, run) }, tool.action);
    async function run() {
      let pages;
      if (which.get() === 'all') {
        pages = Array.from({ length: file.pages }, (_, i) => i + 1);
      } else {
        const parsed = parseRanges(ranges.input.value, file.pages);
        ranges.error(parsed.error ?? '');
        if (parsed.error) return;
        pages = pagesOf(parsed.ranges);
      }
      if (pages.length > LIMITS.pngPages) throw new Shown(ERRORS.pngTooManyPages(LIMITS.pngPages));
      const { closeView, openView, pagePng } = await render();
      const view = await openView(file.bytes);
      const base = baseName(file.name);
      const out = [];
      try {
        for (const [i, page] of pages.entries()) {
          ui.say(TEXTS.pageOf(i + 1, pages.length));
          out.push({ name: `${base}-hal-${page}.png`, bytes: await pagePng(view, page, Number(dpi.get())), type: 'image/png' });
        }
      } finally {
        closeView(view);
      }
      await ui.done(out, `${base}-png.zip`);
    }
    return [dpi.el, which.el, ranges.el, h('p', { class: 'help' }, TEXTS.bigPageHelp), h('p', { class: 'help' }, TEXTS.zipHelp), h('div', { class: 'actions' }, action)];
  });
}

function numbersTool(tool, ctx, ui) {
  return oneFile(ctx, ui, (file) => {
    const position = select(TEXTS.position, [
      ['bottom-center', TEXTS.posBottomCenter], ['bottom-right', TEXTS.posBottomRight], ['bottom-left', TEXTS.posBottomLeft],
      ['top-center', TEXTS.posTopCenter], ['top-right', TEXTS.posTopRight], ['top-left', TEXTS.posTopLeft],
    ], 'bottom-center');
    const format = radios(TEXTS.format, [['plain', TEXTS.formatPlain], ['total', TEXTS.formatTotal]], 'plain');
    const start = field(TEXTS.startAt, { type: 'text', inputmode: 'numeric', autocomplete: 'off', value: '1', maxlength: '4' });
    const skip = checkbox(TEXTS.skipFirst, TEXTS.skipFirstHelp);
    const action = h('button', { type: 'button', class: 'btn', onclick: () => ui.run(action, run) }, tool.action);
    async function run() {
      const text = start.input.value.trim();
      const n = /^\d{1,4}$/.test(text) ? Number(text) : 0;
      const bad = n < 1 || n > LIMITS.startNumber;
      start.error(bad ? ERRORS.startNumber : '');
      if (bad) return;
      const { addPageNumbers } = await ops();
      const bytes = await addPageNumbers(file.bytes, {
        position: position.input.value, format: format.get(), start: n, skipFirst: skip.input.checked,
      });
      await ui.done([pdfFile(bytes, `${baseName(file.name)}-bernomor.pdf`)]);
    }
    return [position.el, format.el, start.el, skip.el, h('div', { class: 'actions' }, action)];
  });
}

function watermarkTool(tool, ctx, ui) {
  return oneFile(ctx, ui, (file) => {
    const text = field(TEXTS.watermarkText, { type: 'text', autocomplete: 'off', maxlength: String(LIMITS.watermark) }, TEXTS.watermarkHelp);
    const size = radios(TEXTS.textSize, [['small', TEXTS.sizeSmall], ['medium', TEXTS.sizeMedium], ['large', TEXTS.sizeLarge]], 'medium');
    const opacityId = uid('opacity');
    const shown = h('output', { for: opacityId }, '25%');
    const opacity = h('input', {
      id: opacityId, type: 'range', min: '10', max: '60', step: '5', value: '25', class: 'range',
      oninput: () => { shown.textContent = `${opacity.value}%`; },
    });
    const direction = radios(TEXTS.direction, [['diagonal', TEXTS.diagonal], ['straight', TEXTS.straight]], 'diagonal');
    const action = h('button', { type: 'button', class: 'btn', onclick: () => ui.run(action, run) }, tool.action);
    async function run() {
      const value = text.input.value.trim();
      const { addWatermark, latinOnly } = await ops();
      const problem = value === '' ? ERRORS.watermarkEmpty : (await latinOnly(value)) ? '' : ERRORS.watermarkLatin;
      text.error(problem);
      if (problem) return;
      const bytes = await addWatermark(file.bytes, {
        text: value, size: size.get(), opacity: Number(opacity.value) / 100, diagonal: direction.get() === 'diagonal',
      });
      await ui.done([pdfFile(bytes, `${baseName(file.name)}-watermark.pdf`)]);
    }
    return [
      text.el,
      size.el,
      h('div', { class: 'field' }, h('label', { for: opacityId }, TEXTS.opacity), h('div', { class: 'range-row' }, opacity, shown)),
      direction.el,
      h('div', { class: 'actions' }, action),
    ];
  });
}

function compressTool(tool, ctx, ui) {
  return oneFile(ctx, ui, (file) => {
    const action = h('button', { type: 'button', class: 'btn', onclick: () => ui.run(action, run) }, tool.action);
    async function run() {
      const [{ compress }, { reencode }] = await Promise.all([ops(), render()]);
      const { bytes } = await compress(file.bytes, reencode);
      const saved = Math.max(1, Math.round((1 - bytes.length / file.bytes.length) * 100));
      await ui.done([pdfFile(bytes, `${baseName(file.name)}-kecil.pdf`)], '',
        TEXTS.sizes(formatSize(file.bytes.length), formatSize(bytes.length), saved));
    }
    return [h('p', { class: 'help' }, TEXTS.compressHelp), h('div', { class: 'actions' }, action)];
  });
}

// "Tanda tangan": draw, then place. The drawing is kept only in this
// tab's memory while the tool is open.
// Colours from the guideline's palette (section 3.1), the same in both
// themes: white paper, deep-teal ink, the mid-teal outline of the box.
const INK = '#1C3A42';
const PAPER = '#FFFFFF';
const OUTLINE = '#397F8B';

function signTool(tool, ctx, ui) {
  return oneFile(ctx, ui, (file) => {
    // ---- the drawing pad: strokes in CSS pixels, drawn on white paper.
    const strokes = [];
    const pad = h('canvas', { class: 'pad', role: 'img', 'aria-label': TEXTS.drawHere });
    const padContext = () => pad.getContext('2d');
    function paint(context, scale, offsetX = 0, offsetY = 0, paper = true) {
      const { canvas } = context;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, canvas.width, canvas.height);
      if (paper) {
        context.fillStyle = PAPER;
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      context.setTransform(scale, 0, 0, scale, -offsetX * scale, -offsetY * scale);
      context.strokeStyle = INK;
      context.lineWidth = 2.5;
      context.lineCap = 'round';
      context.lineJoin = 'round';
      for (const stroke of strokes) {
        context.beginPath();
        context.moveTo(stroke[0].x, stroke[0].y);
        for (const p of stroke.slice(1)) context.lineTo(p.x, p.y);
        if (stroke.length === 1) context.lineTo(stroke[0].x + 0.1, stroke[0].y);
        context.stroke();
      }
    }
    function sizePad() {
      const ratio = Math.min(window.devicePixelRatio || 1, 3);
      pad.width = Math.max(1, Math.round(pad.clientWidth * ratio));
      pad.height = Math.max(1, Math.round(pad.clientHeight * ratio));
      paint(padContext(), ratio);
    }
    const point = (event) => {
      const box = pad.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    let drawingStroke = null;
    pad.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      pad.setPointerCapture(event.pointerId);
      drawingStroke = [point(event)];
      strokes.push(drawingStroke);
      paint(padContext(), pad.width / pad.clientWidth);
    });
    pad.addEventListener('pointermove', (event) => {
      if (!drawingStroke) return;
      drawingStroke.push(point(event));
      paint(padContext(), pad.width / pad.clientWidth);
    });
    const endStroke = () => { drawingStroke = null; };
    pad.addEventListener('pointerup', endStroke);
    pad.addEventListener('pointercancel', endStroke);
    const resize = new ResizeObserver(() => sizePad());
    resize.observe(pad);
    ctx.onClose(() => resize.disconnect());

    /** The drawing cut to its edges, on a clear background, 3x sharp. */
    async function signaturePng() {
      const all = strokes.flat();
      const pad2 = 4;
      const minX = Math.min(...all.map((p) => p.x)) - pad2;
      const minY = Math.min(...all.map((p) => p.y)) - pad2;
      const width = Math.max(...all.map((p) => p.x)) + pad2 - minX;
      const height = Math.max(...all.map((p) => p.y)) + pad2 - minY;
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(width * 3);
      canvas.height = Math.ceil(height * 3);
      paint(canvas.getContext('2d'), 3, minX, minY, false);
      const { blobBytes, canvasBlob } = await render();
      return { canvas, png: await blobBytes(await canvasBlob(canvas)), ratio: height / width };
    }

    // ---- placing it on a page.
    const place = h('div', { class: 'place', hidden: true });
    const preview = h('canvas', { class: 'preview', role: 'img' });
    let view = null;
    let pageBitmap = null;
    let pageSize = null; // visual points
    let signature = null; // { canvas, png, ratio }
    let box = null; // { u, v, w, h } in visual points
    let pageNumber = 1;

    function drawPreview() {
      if (!pageBitmap || !signature) return;
      preview.width = pageBitmap.width;
      preview.height = pageBitmap.height;
      const context = preview.getContext('2d');
      context.drawImage(pageBitmap, 0, 0);
      const k = preview.width / pageSize.width;
      context.drawImage(signature.canvas, box.u * k, box.v * k, box.w * k, box.h * k);
      context.setLineDash([6, 4]);
      context.lineWidth = Math.max(1, k);
      context.strokeStyle = OUTLINE;
      context.strokeRect(box.u * k, box.v * k, box.w * k, box.h * k);
    }
    const clamp = () => {
      box.w = Math.min(box.w, pageSize.width);
      box.h = box.w * signature.ratio;
      if (box.h > pageSize.height) {
        box.h = pageSize.height;
        box.w = box.h / signature.ratio;
      }
      box.u = Math.min(Math.max(0, box.u), pageSize.width - box.w);
      box.v = Math.min(Math.max(0, box.v), pageSize.height - box.h);
    };
    async function showPage(number) {
      pageNumber = number;
      const { drawPage } = await render();
      const page = await view.getPage(number);
      const base = page.getViewport({ scale: 1 });
      pageSize = { width: base.width, height: base.height };
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      pageBitmap = await drawPage(view, number, (Math.min(place.clientWidth || 600, 600) * ratio) / base.width);
      preview.setAttribute('aria-label', TEXTS.pageOf(number, file.pages));
      const w = pageSize.width * 0.3;
      box = { u: pageSize.width - w - pageSize.width * 0.08, v: pageSize.height * 0.92 - w * signature.ratio, w, h: w * signature.ratio };
      clamp();
      drawPreview();
    }

    let drag = null;
    const toPoints = (event) => {
      const rect = preview.getBoundingClientRect();
      return { u: ((event.clientX - rect.left) / rect.width) * pageSize.width, v: ((event.clientY - rect.top) / rect.height) * pageSize.height };
    };
    preview.addEventListener('pointerdown', (event) => {
      if (!box) return;
      const p = toPoints(event);
      if (p.u < box.u || p.u > box.u + box.w || p.v < box.v || p.v > box.v + box.h) return;
      event.preventDefault();
      preview.setPointerCapture(event.pointerId);
      drag = { du: p.u - box.u, dv: p.v - box.v };
    });
    preview.addEventListener('pointermove', (event) => {
      if (!drag) return;
      const p = toPoints(event);
      box.u = p.u - drag.du;
      box.v = p.v - drag.dv;
      clamp();
      drawPreview();
    });
    const endDrag = () => { drag = null; };
    preview.addEventListener('pointerup', endDrag);
    preview.addEventListener('pointercancel', endDrag);

    const nudge = (du, dv) => () => {
      box.u += du * pageSize.width;
      box.v += dv * pageSize.height;
      clamp();
      drawPreview();
    };
    const grow = (factor) => () => {
      const cu = box.u + box.w / 2;
      const cv = box.v + box.h / 2;
      box.w = Math.max(24, box.w * factor);
      box.h = box.w * signature.ratio;
      box.u = cu - box.w / 2;
      box.v = cv - box.h / 2;
      clamp();
      drawPreview();
    };
    const pages = file.pages > 1
      ? select(TEXTS.signPage, Array.from({ length: file.pages }, (_, i) => [String(i + 1), TEXTS.page(i + 1)]), '1')
      : null;
    pages?.input.addEventListener('change', () => { showPage(Number(pages.input.value)).catch((error) => ui.fail(error)); });
    const action = h('button', { type: 'button', class: 'btn', onclick: () => ui.run(action, run) }, tool.action);
    async function run() {
      const { placeSignature } = await ops();
      const bytes = await placeSignature(file.bytes, { index: pageNumber - 1, png: signature.png, box: { ...box } });
      await ui.done([pdfFile(bytes, `${baseName(file.name)}-ditandatangani.pdf`)]);
    }
    const small = (text, onclick) => h('button', { type: 'button', class: 'btn btn-secondary', onclick }, text);
    place.append(
      pages ? pages.el : null,
      h('p', { class: 'help' }, TEXTS.placeHelp),
      preview,
      h('div', { class: 'nudge' },
        small(TEXTS.moveLeft, nudge(-0.02, 0)), small(TEXTS.moveRight, nudge(0.02, 0)),
        small(TEXTS.moveUp, nudge(0, -0.02)), small(TEXTS.moveDown, nudge(0, 0.02)),
        small(TEXTS.bigger, grow(1.15)), small(TEXTS.smaller, grow(1 / 1.15))),
      h('div', { class: 'actions' }, action),
    );

    const use = h('button', {
      type: 'button',
      class: 'btn btn-secondary',
      onclick: () => ui.run(use, async () => {
        if (strokes.length === 0) throw new Shown(ERRORS.noSignature);
        signature = await signaturePng();
        if (!view) {
          const { closeView, openView } = await render();
          view = await openView(file.bytes);
          ctx.onClose(() => { closeView(view); view = null; });
        }
        place.hidden = false;
        await showPage(pageNumber);
        (pages ? pages.input : action).focus();
      }),
    }, TEXTS.useSignature);
    const clear = h('button', {
      type: 'button',
      class: 'btn btn-secondary',
      onclick: () => { strokes.length = 0; paint(padContext(), pad.width / Math.max(1, pad.clientWidth)); },
    }, TEXTS.clearDrawing);

    return [
      alertBox('info', TEXTS.signHint, { role: 'note' }),
      h('p', { class: 'help' }, TEXTS.signNotStored),
      h('p', { class: 'pad-label' }, TEXTS.drawHere),
      pad,
      h('div', { class: 'actions' }, clear, use),
      place,
    ];
  });
}

const BUILDERS = Object.freeze({
  merge: mergeTool,
  split: splitTool,
  organize: organizeTool,
  images: imagesTool,
  png: pngTool,
  numbers: numbersTool,
  watermark: watermarkTool,
  compress: compressTool,
  sign: signTool,
});

let closers = [];

/** Closes the open tool: drops its files and stops its workers. */
export function closeTool() {
  for (const close of closers) {
    try {
      close();
    } catch {
      // already closed
    }
  }
  closers = [];
}

/** Shows `tool` (an entry of TOOLS) in `root`. */
export function openTool(tool, root) {
  closeTool();
  const ctx = {
    restart: () => { openTool(tool, root); root.querySelector('button')?.focus(); },
    onClose: (fn) => { closers.push(fn); },
    // A new file in the same tool: close what the old file opened.
    cleanup: () => closeTool(),
  };
  const ui = frame(ctx);
  const parts = BUILDERS[tool.id](tool, ctx, ui);
  root.replaceChildren(...parts, ui.message, ui.status, ui.result);
}
