// What a board member's typo fix changed, word by word, for the writer
// (and the board) to see. Works on the same text pieces as the server's
// fix check (content.js pieces()): the title, the summary, every text node
// and each photo's alt text and caption. Plain functions, no DOM.

import { pieces } from './content.js';

const tokens = (text) => text.split(/(\s+)/).filter((t) => t !== '');

/** Joins neighbouring parts with the same op. */
function merge(parts) {
  const out = [];
  for (const part of parts) {
    if (part.text === '') continue;
    const last = out.at(-1);
    if (last && last.op === part.op) last.text += part.text;
    else out.push({ ...part });
  }
  return out;
}

/**
 * The word-by-word difference between two texts:
 * [{ op: 'same' | 'del' | 'add', text }]. Spaces count as words, so the
 * parts joined give back each text exactly.
 */
export function wordDiff(before, after) {
  const a = tokens(before);
  const b = tokens(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; }
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  const middle = [];
  if (x.length * y.length > 250_000) {
    // Too long to compare word by word: the whole middle as replaced.
    middle.push({ op: 'del', text: x.join('') }, { op: 'add', text: y.join('') });
  } else {
    // Longest common subsequence of the changed middle.
    const table = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
    for (let i = x.length - 1; i >= 0; i -= 1) {
      for (let j = y.length - 1; j >= 0; j -= 1) {
        table[i][j] = x[i] === y[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) {
        middle.push({ op: 'same', text: x[i] });
        i += 1;
        j += 1;
      } else if (i < x.length && (j === y.length || table[i + 1][j] >= table[i][j + 1])) {
        // Removed words first, then the words that replace them.
        middle.push({ op: 'del', text: x[i] });
        i += 1;
      } else {
        middle.push({ op: 'add', text: y[j] });
        j += 1;
      }
    }
  }
  return merge([
    { op: 'same', text: a.slice(0, start).join('') },
    ...middle,
    { op: 'same', text: a.slice(endA).join('') },
  ]);
}

/**
 * The pieces a fix changed: [{ field: 'title' | 'summary' | 'content',
 * parts }] in reading order, or null when the two copies differ in more
 * than words (the server never allows that for a fix).
 */
export function fixChanges(before, after) {
  const a = pieces(before);
  const b = pieces(after);
  if (a.shape !== b.shape || a.texts.length !== b.texts.length) return null;
  const changes = [];
  a.texts.forEach((text, i) => {
    if (text === b.texts[i]) return;
    const field = i === 0 ? 'title' : i === 1 ? 'summary' : 'content';
    changes.push({ field, parts: wordDiff(text, b.texts[i]) });
  });
  return changes;
}

/** Shortens long unchanged parts to their ends, so a change in a long
 * paragraph shows with a few words around it. */
export function trimSame(parts, keep = 8) {
  return parts.map((part, index) => {
    if (part.op !== 'same') return part;
    const words = tokens(part.text);
    if (words.length <= keep * 2) return part;
    const first = index === 0;
    const last = index === parts.length - 1;
    if (first) return { op: 'same', text: `…${words.slice(-keep).join('')}` };
    if (last) return { op: 'same', text: `${words.slice(0, keep).join('')}…` };
    return { op: 'same', text: `${words.slice(0, keep).join('')} … ${words.slice(-keep).join('')}` };
  });
}
