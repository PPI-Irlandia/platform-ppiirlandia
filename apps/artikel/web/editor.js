// The article editor: Tiptap 3 with the schema in web/schema.js, and its
// Word-like toolbar. The document is Tiptap's JSON (checked again by
// web/content.js on the server); it never becomes HTML here.
//
//   - Tiptap's CSS injection is off (the page's policy is style-src 'self');
//     the rules it needs are in web/style.css.
//   - Photos are figure nodes drawn by figureView(): the file comes from the
//     app with the member's token (photo(id) gives a blob: URL), with the
//     alt text and caption under it, and buttons to change or remove it.
//   - The toolbar is one tab stop; the arrow keys move inside it (as in
//     Blast Mail). Toggle buttons say their state with aria-pressed.
//   - Table buttons (add or delete a row or column, delete the table) show
//     while the cursor is in a table, within LIMITS.columns and LIMITS.rows.

import { Editor } from '@tiptap/core';

import { LIMITS } from './content.js';
import { allowedHref, extensions } from './schema.js';

/** Makes an element with text children only. */
function el(doc, tag, props = {}, ...children) {
  const node = doc.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === 'string' ? doc.createTextNode(child) : child);
  }
  return node;
}

/** The table around the cursor: { rows, columns } or null. */
export function tableAt(state) {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth);
    if (node.type.name === 'table') return { rows: node.childCount, columns: node.firstChild?.childCount ?? 0 };
  }
  return null;
}

/** The images a document uses, in order, each once. */
export function figureIds(doc) {
  const ids = [];
  const walk = (node) => {
    if (node?.type === 'figure' && typeof node.attrs?.id === 'string' && !ids.includes(node.attrs.id)) ids.push(node.attrs.id);
    (node?.content ?? []).forEach(walk);
  };
  walk(doc);
  return ids;
}

/**
 * @param {object} options
 * @param {HTMLElement} options.element      where the editor goes
 * @param {object} options.content           Tiptap JSON (checked)
 * @param {boolean} [options.editable]
 * @param {boolean} [options.textOnly]       a typo fix: words only, no photo buttons,
 *   no automatic links or Markdown-style shortcuts, pasted as plain text
 * @param {(id: string) => Promise<string>} options.photo   a blob: URL for a photo
 * @param {object} options.texts             TEXTS from labels.js
 * @param {() => void} [options.onChange]    the content changed (by the member)
 * @param {() => void} [options.onState]     the selection or content changed
 * @param {(attrs: object, done: (attrs: object) => void) => void} [options.onEditPhoto]
 * @param {(files: File[]) => void} [options.onFiles] photos pasted or dropped in
 * @param {object} [options.attributes]     ARIA attributes for the text box
 *   (Tiptap makes it, with role="textbox", inside `element`)
 */
export function createEditor({
  element, content, editable = true, textOnly = false, photo, texts,
  onChange = () => {}, onState = () => {}, onEditPhoto = () => {}, onFiles = () => {}, attributes = {},
}) {
  const doc = element.ownerDocument;
  let editor;

  function figureView({ node: first, getPos }) {
    let node = first;
    const img = el(doc, 'img', { alt: node.attrs.alt, class: 'figure-img', hidden: true });
    const wait = el(doc, 'span', { class: 'help figure-wait' }, texts.photoLoading);
    const caption = el(doc, 'figcaption', { class: 'figure-caption' });
    const buttons = el(doc, 'div', { class: 'actions figure-actions' });
    const dom = el(doc, 'figure', { class: 'figure', 'data-image': node.attrs.id }, wait, img, caption, buttons);
    let shown = null;
    const load = () => {
      if (shown === node.attrs.id) return;
      shown = node.attrs.id;
      const id = shown;
      img.hidden = true;
      wait.hidden = false;
      wait.textContent = texts.photoLoading;
      photo(id).then((url) => {
        if (shown !== id) return;
        img.src = url;
        img.hidden = false;
        wait.hidden = true;
      }, () => {
        if (shown === id) wait.textContent = texts.photoMissing;
      });
    };
    const fill = () => {
      img.alt = node.attrs.alt ?? '';
      caption.textContent = node.attrs.caption ?? '';
      caption.hidden = !node.attrs.caption;
      buttons.hidden = !editor?.isEditable || textOnly;
      load();
    };
    const at = () => (typeof getPos === 'function' ? getPos() : null);
    buttons.append(
      el(doc, 'button', {
        type: 'button',
        class: 'btn btn-secondary',
        onclick: () => onEditPhoto({ ...node.attrs }, (attrs) => {
          const pos = at();
          if (pos === null || pos === undefined) return;
          editor.chain().focus().command(({ tr }) => {
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, alt: attrs.alt, caption: attrs.caption || null });
            return true;
          }).run();
        }),
      }, texts.photoEdit),
      el(doc, 'button', {
        type: 'button',
        class: 'btn btn-secondary',
        onclick: () => {
          const pos = at();
          if (pos === null || pos === undefined) return;
          editor.chain().focus().deleteRange({ from: pos, to: pos + node.nodeSize }).run();
        },
      }, texts.photoRemove),
    );
    fill();
    return {
      dom,
      update(next) {
        if (next.type !== node.type) return false;
        node = next;
        fill();
        return true;
      },
      // The buttons work as buttons, not as editor input.
      stopEvent: (event) => Boolean(event.target?.closest?.('button')),
      ignoreMutation: () => true,
      destroy() { shown = null; },
    };
  }

  const fileList = (list) => [...(list ?? [])].filter((file) => file.type.startsWith('image/'));

  editor = new Editor({
    element,
    extensions: extensions({ figureView, textOnly }),
    content,
    editable,
    injectCSS: false,
    // A typo fix changes words only: no "**", "- " or "> " shortcuts.
    enableInputRules: !textOnly,
    enablePasteRules: !textOnly,
    editorProps: {
      attributes: { ...attributes, 'aria-multiline': 'true', 'aria-readonly': String(!editable), class: 'editor-body', spellcheck: 'true' },
      // Photos pasted or dropped in go through the photo dialog (alt text).
      // A typo fix: pasted as plain text (ProseMirror then asks again with
      // plain = true). A pasted line break still becomes a new line, which
      // the typo-fix form warns about.
      handlePaste: (view, event, slice, plain) => {
        if (textOnly) {
          if (plain) return false;
          const text = event.clipboardData?.getData('text/plain') ?? '';
          if (text) view.pasteText(text, event);
          return true;
        }
        const files = fileList(event.clipboardData?.files);
        if (!files.length) return false;
        onFiles(files);
        return true;
      },
      handleDrop: (view, event, slice, moved) => {
        if (moved) return false;
        const files = fileList(event.dataTransfer?.files);
        if (!files.length) return false;
        if (!textOnly) onFiles(files);
        return true;
      },
    },
    onUpdate: () => onChange(),
    onTransaction: () => onState(),
  });

  const chain = () => editor.chain().focus();

  return {
    editor,
    getJSON: () => editor.getJSON(),
    setContent: (json) => editor.commands.setContent(json, { emitUpdate: false }),
    setEditable: (on) => {
      editor.setEditable(on, false);
      onState();
    },
    focus: () => editor.commands.focus(),
    destroy: () => editor.destroy(),
    /** What the toolbar shows: pressed buttons, the paragraph style, the table. */
    state() {
      const align = editor.getAttributes('heading').align ?? editor.getAttributes('paragraph').align ?? null;
      const style = editor.isActive('heading', { level: 2 }) ? 'h2' : editor.isActive('heading', { level: 3 }) ? 'h3' : 'p';
      return {
        pressed: {
          bold: editor.isActive('bold'),
          italic: editor.isActive('italic'),
          underline: editor.isActive('underline'),
          bullets: editor.isActive('bulletList'),
          numbers: editor.isActive('orderedList'),
          quote: editor.isActive('blockquote'),
          'align-left': align === null,
          'align-center': align === 'center',
          'align-right': align === 'right',
        },
        style,
        link: editor.isActive('link') ? editor.getAttributes('link').href ?? '' : null,
        table: tableAt(editor.state),
        canUndo: editor.can().undo(),
        canRedo: editor.can().redo(),
      };
    },
    /** Runs a toolbar command; false if it did nothing. */
    run(command) {
      const table = tableAt(editor.state);
      switch (command) {
        case 'bold': return chain().toggleBold().run();
        case 'italic': return chain().toggleItalic().run();
        case 'underline': return chain().toggleUnderline().run();
        case 'bullets': return chain().toggleBulletList().run();
        case 'numbers': return chain().toggleOrderedList().run();
        case 'quote': return chain().toggleBlockquote().run();
        case 'unlink': return chain().extendMarkRange('link').unsetLink().run();
        case 'align-left': return chain().setAlign(null).run();
        case 'align-center': return chain().setAlign('center').run();
        case 'align-right': return chain().setAlign('right').run();
        case 'p': return chain().setParagraph().run();
        case 'h2': return chain().setHeading({ level: 2 }).run();
        case 'h3': return chain().setHeading({ level: 3 }).run();
        case 'table': return !table && chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
        case 'add-row': return Boolean(table) && table.rows < LIMITS.rows && chain().addRowAfter().run();
        case 'add-column': return Boolean(table) && table.columns < LIMITS.columns && chain().addColumnAfter().run();
        case 'delete-row': return Boolean(table) && chain().deleteRow().run();
        case 'delete-column': return Boolean(table) && chain().deleteColumn().run();
        case 'delete-table': return Boolean(table) && chain().deleteTable().run();
        case 'undo': return chain().undo().run();
        case 'redo': return chain().redo().run();
        default: return false;
      }
    },
    /** Links the selection (or inserts the address as linked text). */
    setLink(href) {
      if (!allowedHref(href)) return false;
      if (editor.state.selection.empty && !editor.isActive('link')) {
        return chain().insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] }).run();
      }
      return chain().extendMarkRange('link').setLink({ href }).run();
    },
    /** Puts a photo of this article at the cursor. */
    insertPhoto({ id, alt, caption }) {
      return chain().insertContent({ type: 'figure', attrs: { id, alt, caption: caption || null } }).run();
    },
  };
}

/**
 * Wires the toolbar: the paragraph style box, the buttons (one tab stop,
 * arrow keys inside) and the table buttons. `actions.link()` and
 * `actions.image()` open the page's dialogs.
 */
export function bindToolbar({ get, select, toolbar, tableBar, actions, mac = false }) {
  const tools = [...toolbar.querySelectorAll('button')];
  tools.forEach((b, n) => { b.tabIndex = n === 0 ? 0 : -1; });
  if (mac) {
    for (const b of toolbar.querySelectorAll('button[title*="Ctrl+"]')) b.title = b.title.replace('Ctrl+', '⌘');
  }
  toolbar.addEventListener('keydown', (event) => {
    const at = tools.indexOf(toolbar.ownerDocument.activeElement);
    if (at < 0) return;
    const step = { ArrowRight: 1, ArrowLeft: -1, Home: -at, End: tools.length - 1 - at }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = tools[(at + step + tools.length) % tools.length];
    tools[at].tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  });
  toolbar.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-command]');
    const current = get();
    if (!button || !current) return;
    const command = button.dataset.command;
    if (command === 'link') actions.link();
    else if (command === 'image') actions.image();
    else current.run(command);
  });
  tableBar.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-command]');
    if (button) get()?.run(button.dataset.command);
  });
  select.addEventListener('change', () => { get()?.run(select.value); });

  /** Shows the editor's state on the toolbar. */
  return function update() {
    const current = get();
    if (!current) return;
    const s = current.state();
    for (const [command, on] of Object.entries(s.pressed)) {
      toolbar.querySelector(`[data-command="${command}"]`)?.setAttribute('aria-pressed', String(on));
    }
    select.value = s.style;
    // Toolbar buttons stay focusable (arrow keys); a button that cannot act
    // does nothing. The table buttons are a row of their own.
    tableBar.hidden = !s.table;
    if (s.table) {
      tableBar.querySelector('[data-command="add-row"]').disabled = s.table.rows >= LIMITS.rows;
      tableBar.querySelector('[data-command="add-column"]').disabled = s.table.columns >= LIMITS.columns;
    }
  };
}
