// The university field of the account pages: a searchable list of the
// higher-education institutions in Ireland, from the one list in the repo
// (apps/sso/docs/institutions.json). Only a name from that list is saved, so
// statistics group correctly; there is no free text (the IT lead's decision,
// 2026-12-22). A campus that is missing is added to the list by pull request.
//
// The list is bundled into dist/akun.js at build time (the Docker build gets
// it as the named build context "lists"); the page loads nothing else.
//
// campusField() is an ARIA 1.2 combobox with a listbox popup: type to filter,
// arrow keys to move, Enter or a tap to choose, Escape to close.

import list from '../../sso/docs/institutions.json' with { type: 'json' };

export const CAMPUS_TEXTS = {
  placeholder: 'Ketik nama kampus, misalnya TCD',
  none: 'Tidak ada kampus yang cocok.',
  error: 'Pilih kampus Anda dari daftar.',
  missing: 'Kampus saya tidak ada di daftar',
};

/** Lowercase, no accents, "&" as "and", no apostrophes or dots, other
 * punctuation as spaces, single spaces, no leading "the". The same rule as
 * apps/sso/tools/institutions.js (a test compares them). */
export function normalize(s) {
  if (typeof s !== 'string') return '';
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['\u2019.]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^the /, '');
}

/** The options: official name, short name, every name it is known by
 * (normalized) and its email domains. Sorted by name. */
export function campusesFrom(data) {
  return data.institutions
    .map((inst) => ({
      name: inst.name,
      short: inst.short ?? null,
      keys: [inst.name, inst.short, ...inst.aliases].filter(Boolean).map(normalize),
      // The first `main` keys are the official name and short name; the rest
      // are aliases (old and Irish names), which rank lower in a search.
      main: inst.short ? 2 : 1,
      domains: inst.domains.map((d) => d.domain),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

export const CAMPUSES = campusesFrom(list);

/** True for an address on an institution's domain or a subdomain of it. The
 * same rule as apps/sso/tools/institutions.js (a test compares them). It
 * only says which address may be called a campus email: IT still checks
 * every account (MEM-14). */
export function isUniversityEmail(email, campuses = CAMPUSES) {
  const at = typeof email === 'string' ? email.lastIndexOf('@') : -1;
  if (at < 1) return false;
  const host = email.slice(at + 1).trim().toLowerCase().replace(/\.$/, '');
  return host !== '' && campuses.some((c) => c.domains.some((d) => host === d || host.endsWith(`.${d}`)));
}

const NAMES = new Set(CAMPUSES.map((c) => c.name));

/** True for an official name on the list, exactly as written there. */
export const isCampus = (value) => typeof value === 'string' && NAMES.has(value);

/** The official name for a name, short name or alias written any way, or
 * null. */
export function exactCampus(text, campuses = CAMPUSES) {
  const key = normalize(text);
  if (!key) return null;
  const found = campuses.find((c) => c.keys.includes(key));
  return found ? found.name : null;
}

/**
 * The options that match what the member typed, best first: every word of
 * the text starts a word of the name, short name or another name (so "tu
 * dub" finds TU Dublin), or the text is (the start of) an email domain, or a
 * whole address on it ("nama@tcd.ie"). An exact match ranks first, then the
 * official name or short name, then old and Irish names, then domains.
 * Empty text: the whole list.
 */
export function searchCampuses(text, campuses = CAMPUSES) {
  const query = normalize(text);
  if (!query) return campuses.slice();
  const words = query.split(' ');
  const host = String(text).trim().toLowerCase().replace(/^.*@/, '');
  const scored = [];
  for (const c of campuses) {
    let score = 0;
    c.keys.forEach((key, i) => {
      const main = i < c.main;
      const keyWords = key.split(' ');
      if (key === query) score = Math.max(score, 6);
      else if (key.startsWith(query)) score = Math.max(score, main ? 5 : 3);
      else if (words.every((w) => keyWords.some((k) => k.startsWith(w)))) score = Math.max(score, main ? 4 : 2);
    });
    if (host.length >= 2 && /^[a-z0-9.-]+$/.test(host)
      && c.domains.some((d) => d.startsWith(host) || host.endsWith(`.${d}`) || host === d)) {
      score = Math.max(score, 1);
    }
    if (score) scored.push({ c, score });
  }
  return scored.sort((a, b) => b.score - a.score).map((s) => s.c);
}

// ------------------------------------------------------------------ DOM --
/**
 * Turns the field's parts into a combobox. Expects, inside `root`: the
 * input (role="combobox"), an empty listbox, a role="status" line, the
 * "Kampus saya tidak ada di daftar" button and its help text.
 * Returns { set(name), value(), missingOpen(), input }.
 */
export function campusField(root) {
  const input = root.querySelector('[role="combobox"]');
  const listbox = root.querySelector('[role="listbox"]');
  const status = root.querySelector('[role="status"]');
  const missing = root.querySelector('[data-campus-missing]');
  const help = root.querySelector('[data-campus-help]');
  const prefix = `${input.id}-option-`;
  let chosen = null;
  let options = [];
  let active = -1;

  function close() {
    listbox.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  }

  function highlight(index) {
    const items = listbox.children;
    if (active >= 0 && items[active]) items[active].setAttribute('aria-selected', 'false');
    active = index;
    if (active >= 0 && items[active]) {
      items[active].setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', items[active].id);
      items[active].scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function open() {
    options = searchCampuses(chosen && input.value === chosen ? '' : input.value);
    listbox.replaceChildren(...options.map((c, i) => {
      const li = document.createElement('li');
      li.id = `${prefix}${i}`;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');
      li.dataset.index = String(i);
      li.textContent = c.name;
      if (c.short) {
        const small = document.createElement('span');
        small.className = 'short';
        small.textContent = ` (${c.short})`;
        li.append(small);
      }
      return li;
    }));
    status.textContent = options.length ? '' : CAMPUS_TEXTS.none;
    listbox.hidden = options.length === 0;
    input.setAttribute('aria-expanded', String(options.length > 0));
    active = -1;
    input.removeAttribute('aria-activedescendant');
  }

  function choose(index) {
    const c = options[index];
    if (!c) return;
    chosen = c.name;
    input.value = c.name;
    close();
  }

  input.setAttribute('aria-expanded', 'false');
  input.addEventListener('input', () => {
    chosen = null;
    open();
  });
  input.addEventListener('focus', () => {
    if (!chosen) open();
  });
  input.addEventListener('click', () => {
    if (listbox.hidden) open();
  });
  input.addEventListener('keydown', (event) => {
    const isOpen = !listbox.hidden;
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        if (!isOpen) open();
        else highlight(active + 1 < options.length ? active + 1 : 0);
        break;
      case 'ArrowUp':
        event.preventDefault();
        if (!isOpen) open();
        else highlight(active > 0 ? active - 1 : options.length - 1);
        break;
      case 'Enter':
        if (isOpen && active >= 0) {
          event.preventDefault();
          choose(active);
        }
        break;
      case 'Escape':
        if (isOpen) {
          event.preventDefault();
          close();
        } else if (!chosen && input.value) {
          event.preventDefault();
          input.value = '';
        }
        break;
      case 'Tab':
        close();
        break;
      default:
    }
  });
  // Keep the focus in the input while an option is pressed (mouse or touch).
  listbox.addEventListener('pointerdown', (event) => event.preventDefault());
  listbox.addEventListener('click', (event) => {
    const li = event.target.closest('[role="option"]');
    if (li) choose(Number(li.dataset.index));
  });
  input.addEventListener('blur', () => {
    close();
    // A whole name, short name or alias typed out counts as choosing it.
    if (!chosen) {
      const name = exactCampus(input.value);
      if (name) {
        chosen = name;
        input.value = name;
      }
    }
    status.textContent = '';
  });
  missing.addEventListener('click', () => {
    const show = help.hidden;
    help.hidden = !show;
    missing.setAttribute('aria-expanded', String(show));
  });

  return {
    input,
    /** Shows a saved name; a name not on the list shows as empty (SEC-03). */
    set(name) {
      chosen = isCampus(name) ? name : null;
      input.value = chosen ?? '';
      close();
    },
    /** The chosen official name, or null. */
    value: () => (chosen !== null && input.value === chosen ? chosen : null),
    /** True when nothing is typed. */
    empty: () => input.value.trim() === '',
    /** True when the member opened "Kampus saya tidak ada di daftar". */
    missingOpen: () => !help.hidden,
  };
}
