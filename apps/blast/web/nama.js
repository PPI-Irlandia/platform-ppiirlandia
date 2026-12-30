// {nama} in an email's text: the recipient's name, filled in on the server for
// each person (server/blasts.js). The browser uses the same rules to warn
// about a {...} that stays as it is. No network and no DOM.
//
// Only the body text is filled in: never the subject, a link or the words of a
// link. The name is put in as plain text before the email's HTML is built, so
// server/email.js escapes it like everything else (SEC-03), and a name that
// itself says {nama} is not filled in again.

export const NAME_TAG = '{nama}';
/** Written for a person without a name (approved wording, #blastmail). */
export const NO_NAME = 'Sahabat PPI';

/** The run lists of a block: its content, or each item of a list. */
const runLists = (block) => (block.items ? block.items : [block.content]);

/** One list of runs with every {nama} outside links replaced. The tag may be
 * split over runs (half of it in bold): the name then looks like its "{". */
function fillRuns(runs, name) {
  const out = [];
  let i = 0;
  while (i < runs.length) {
    if (runs[i].href) {
      out.push(runs[i]);
      i += 1;
      continue;
    }
    let end = i;
    while (end < runs.length && !runs[end].href) end += 1;
    const text = runs.slice(i, end).map((r) => r.text).join('');
    // Where each tag starts in the joined text.
    const tags = [];
    for (let at = text.indexOf(NAME_TAG); at >= 0; at = text.indexOf(NAME_TAG, at + NAME_TAG.length)) tags.push(at);
    let from = 0;
    for (const run of runs.slice(i, end)) {
      const to = from + run.text.length;
      let filled = '';
      let at = from;
      for (const tag of tags) {
        const after = tag + NAME_TAG.length;
        if (after <= at || tag >= to) continue;
        if (tag >= at) filled += text.slice(at, tag) + name;
        at = Math.min(after, to);
      }
      filled += text.slice(at, to);
      if (filled !== '') out.push({ ...run, text: filled });
      from = to;
    }
    i = end;
  }
  return out;
}

/** The checked blocks (blocks.js) with {nama} filled in; without a name: "Sahabat PPI". */
export function fillName(blocks, name) {
  const value = name || NO_NAME;
  return blocks.map((block) => (block.items
    ? { ...block, items: block.items.map((runs) => fillRuns(runs, value)) }
    : { ...block, content: fillRuns(block.content, value) }));
}

const TAG = /\{[^{}\n]{0,60}\}/g;

/**
 * What will be sent as it is written, for the warning on the page:
 * @returns {{ subject: string[], links: string[], unknown: string[] }} the
 *   {...} in the subject, in links (their words or address), and in the body
 *   other than {nama}; each once
 */
export function leftoverTags(subject, blocks) {
  const links = [];
  const unknown = [];
  for (const block of blocks) {
    for (const runs of runLists(block)) {
      // Links split the text, as in fillRuns.
      const words = runs.map((r) => (r.href ? '\n' : r.text)).join('');
      unknown.push(...(words.match(TAG) ?? []).filter((t) => t !== NAME_TAG));
      for (const run of runs) {
        // Browsers write { and } in an address as %7B and %7D.
        if (run.href) links.push(...(`${run.text}\n${run.href.replace(/%7b/gi, '{').replace(/%7d/gi, '}')}`.match(TAG) ?? []));
      }
    }
  }
  const once = (list) => [...new Set(list)];
  return { subject: once(String(subject).match(TAG) ?? []), links: once(links), unknown: once(unknown) };
}
