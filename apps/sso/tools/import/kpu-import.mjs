#!/usr/bin/env node
// PPI Irlandia: imports verified members from the KPU verification data
// (MEM-13). Run ONLY by the IT lead, on their own computer; the file never
// goes to the bots, GitHub, CI or any server. How to: README.md here.
//
//   node kpu-import.mjs --file members.csv            # dry run: changes nothing
//   node kpu-import.mjs --file members.csv --apply    # asks you to type a confirmation
//
// Takes exactly five columns (name, campus_email, university, study_level,
// expected_graduation) and stops on anything else, so phone and county can
// never come in. Matches existing accounts by email (Logto sign-in email and
// ppi.member_emails) and updates them instead of making duplicates. Imported
// accounts are verified: role student, or alumni once the expected graduation
// has passed. Last, it writes the member's own display copy of the study
// details into their Logto customData (docs/member-data.md): what their
// pendataan form shows. Neon stays the official record. Prints counts and
// line numbers only, never a value.
//
// Needs: Node 22 or newer, psql, and these settings in the environment (never
// on the command line): PPI_IMPORT_APP_ID, PPI_IMPORT_APP_SECRET (a temporary
// Logto machine-to-machine app) and PPI_IMPORT_DB_URL (role ppi_member_data).
// Optional: LOGTO_ENDPOINT (default https://sso.ppiirlandia.com), PPI_PSQL.

import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { DEFAULT_ENDPOINT, ImportError, Logto, Neon, institutionList, pgEnv, plan, readRows, withDisplay } from './lib.mjs';

const USAGE = 'Usage: node kpu-import.mjs --file <members.csv> [--apply]';

function endpointFrom(value) {
  let u;
  try {
    u = new URL(value);
  } catch {
    throw new ImportError('LOGTO_ENDPOINT is not an address');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new ImportError('LOGTO_ENDPOINT must start with https://');
  return u.origin;
}

async function askConfirm(expected, input, log) {
  log(`\nType "${expected}" to make these changes, anything else to stop:`);
  const rl = createInterface({ input, terminal: false });
  try {
    // The first line typed; the end of input counts as "stop".
    for await (const answer of rl) return answer.trim() === expected;
    return false;
  } finally {
    rl.close();
  }
}

/**
 * Runs the tool. Everything it touches comes in through `deps`, so the tests
 * can run it with a fake Logto and a fake Neon.
 */
export async function main(argv, deps = {}) {
  const env = deps.env ?? process.env;
  const log = deps.log ?? ((s) => process.stdout.write(`${s}\n`));
  const today = deps.today ?? new Date();
  let args;
  try {
    args = parseArgs({ args: argv, options: { file: { type: 'string' }, apply: { type: 'boolean', default: false }, help: { type: 'boolean', default: false } }, strict: true }).values;
  } catch {
    log(USAGE);
    return 2;
  }
  if (args.help || !args.file) {
    log(USAGE);
    return args.help ? 0 : 2;
  }

  // 1. The file, checked whole before anything else.
  let rows;
  try {
    const parsed = readRows(await readFile(args.file, 'utf8'), { today });
    if (parsed.errors.length) {
      log(`The file has ${parsed.errors.length} problem(s); nothing was changed:`);
      for (const e of parsed.errors.slice(0, 50)) log(`  ${e}`);
      if (parsed.errors.length > 50) log(`  ... and ${parsed.errors.length - 50} more`);
      return 2;
    }
    rows = parsed.rows;
  } catch (e) {
    if (e instanceof ImportError) {
      log(`The file cannot be used: ${e.message}`);
      return 2;
    }
    if (e?.code === 'ENOENT' || e?.code === 'EACCES' || e?.code === 'EISDIR') {
      log('The file cannot be read.');
      return 2;
    }
    throw e;
  }
  if (rows.length === 0) {
    log('The file has no rows; nothing to do.');
    return 0;
  }

  // 2. Settings.
  const missing = ['PPI_IMPORT_APP_ID', 'PPI_IMPORT_APP_SECRET', 'PPI_IMPORT_DB_URL'].filter((k) => !env[k]);
  if (missing.length) {
    log(`Set ${missing.join(', ')} in the environment first (README.md). Nothing was changed.`);
    return 2;
  }

  try {
    const endpoint = endpointFrom(env.LOGTO_ENDPOINT || DEFAULT_ENDPOINT);
    const logto = deps.logto ?? new Logto(endpoint);
    const dbEnv = pgEnv(env.PPI_IMPORT_DB_URL); // checked also when a test brings its own Neon
    const neon = deps.neon ?? new Neon(dbEnv, { psql: env.PPI_PSQL || 'psql' });
    const institutions = deps.institutions ?? institutionList.load();

    // 3. What exists already (reads only).
    await logto.signIn(env.PPI_IMPORT_APP_ID, env.PPI_IMPORT_APP_SECRET);
    const roleIds = await logto.memberRoles();
    const emails = rows.map((r) => r.email);
    const logtoByEmail = await logto.usersByEmail(emails);
    const first = await neon.lookup(emails, [...logtoByEmail.values()].map((u) => u.id));
    const logtoById = new Map();
    for (const e of first.emails) {
      if (![...logtoByEmail.values()].some((u) => u.id === e.user_id) && !logtoById.has(e.user_id)) {
        const u = await logto.userById(e.user_id);
        if (u) logtoById.set(u.id, u);
      }
    }
    const lookup = logtoById.size ? await neon.lookup(emails, [...logtoByEmail.values(), ...logtoById.values()].map((u) => u.id)) : first;
    const p = plan(rows, { logtoByEmail, logtoById, lookup, institutions, today });

    // 4. The plan, counts and line numbers only.
    const all = [...p.creates, ...p.updates];
    const count = (list, role) => list.filter((x) => x.role === role).length;
    log(`KPU import${args.apply ? '' : ' (dry run)'}: ${rows.length} row(s) in the file`);
    log(`  New accounts:                 ${p.creates.length}`);
    log(`  Existing accounts updated:    ${p.updates.length}`);
    log(`    name changed:               ${p.updates.filter((u) => u.newName).length}`);
    log(`    member role kept as it is:  ${p.updates.filter((u) => !u.role).length}`);
    log(`  Role given: student ${count(all, 'student')}, alumni ${count(all, 'alumni')}`);
    log(`  Marked verified in Neon:      ${all.length}`);
    log(`  Display copy in customData:   ${all.length}`);
    if (p.outsideList.length) {
      log(`  Campus email on no domain in docs/institutions.json (imported anyway; check): ${p.outsideList.length}`);
      log(`    lines ${p.outsideList.join(', ')}`);
    }
    if (p.unmatched.length) {
      log(`  University not in docs/institutions.json (imported with the university empty): ${p.unmatched.length}`);
      log(`    lines ${p.unmatched.join(', ')}`);
    }
    if (p.skips.length) {
      log(`  Skipped, for IT to check: ${p.skips.length}`);
      for (const s of p.skips) log(`    line ${s.line}: ${s.why}`);
    }
    if (all.length === 0) {
      log('\nNothing to import.');
      return p.skips.length ? 1 : 0;
    }
    if (!args.apply) {
      log('\nDry run: nothing was changed. To make these changes, run again with --apply.');
      return 0;
    }

    // 5. Confirmation, typed.
    const expected = `IMPORT ${all.length}`;
    if (!(await askConfirm(expected, deps.stdin ?? process.stdin, log))) {
      log('Stopped: nothing was changed.');
      return 1;
    }

    // 6. Logto first (the accounts must exist), then Neon in one transaction.
    let done = 0;
    try {
      for (const c of p.creates) {
        c.userId = await logto.createUser(c.email, c.name);
        await logto.addRole(c.userId, roleIds[c.role]);
        done += 1;
      }
      for (const u of p.updates) {
        if (u.newName) await logto.setName(u.userId, u.newName);
        if (u.role) await logto.addRole(u.userId, roleIds[u.role]);
        done += 1;
      }
    } catch (e) {
      if (!(e instanceof ImportError)) throw e;
      log(`Stopped in Logto after ${done} of ${all.length} account(s): ${e.message}`);
      log('Neon was not changed. Fix the cause and run the same file again: it is safe to repeat (done accounts are found and not made twice).');
      return 1;
    }
    log(`Logto: ${p.creates.length} account(s) created, ${p.updates.length} updated.`);
    let result;
    try {
      result = await neon.record(all.map((x) => ({
        user_id: x.userId,
        email: x.email,
        university: x.university,
        study_level: x.studyLevel,
        expected_graduation: x.graduation,
      })));
    } catch (e) {
      log(`Neon was not changed (${e.message}). The Logto changes stay; fix the cause and run the same file again: it is safe to repeat.`);
      return 1;
    }
    log(`Neon: ${result.members_added} member row(s) added, ${result.members_updated} updated; ${result.emails_added} campus email(s) added, ${result.emails_verified} marked verified.`);

    // 7. The member's display copy, after Neon (the official record). Read
    // just before writing: Logto replaces customData whole.
    let shown = 0;
    try {
      for (const x of all) {
        const now = (deps.now ?? (() => new Date()))().toISOString();
        await logto.setCustomData(x.userId, withDisplay(await logto.customData(x.userId), x, now));
        shown += 1;
      }
    } catch (e) {
      if (!(e instanceof ImportError)) throw e;
      log(`Stopped writing the display copy after ${shown} of ${all.length} account(s): ${e.message}`);
      log('Logto accounts and Neon are done. Run the same file again: it is safe to repeat.');
      return 1;
    }
    log(`Display copy written for ${shown} account(s).`);
    log(`Done: ${done} account(s) imported and verified. Delete the file and the temporary Logto app when you have finished (README.md).`);
    return 0;
  } catch (e) {
    if (e instanceof ImportError) {
      log(`Stopped: ${e.message}`);
      return 1;
    }
    throw e;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    () => {
      // No stack trace: it could hold a value from the file.
      process.stdout.write('Stopped: unexpected error. Nothing more was changed.\n');
      process.exit(1);
    },
  );
}
