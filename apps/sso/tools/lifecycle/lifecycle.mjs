#!/usr/bin/env node
// PPI Irlandia: the daily lifecycle job (docs/member-data.md section 5). Run
// by the GitHub workflow sso-lifecycle, from main only. How it works and how
// to run it: README.md here.
//
//   node lifecycle.mjs        # mode from PPI_LIFECYCLE_MODE: dry-run (default) or apply
//
// Dry run (the default): reads Logto and Neon, prints what it would do as
// counts, and checks the Neon changes inside a transaction that it rolls
// back. Nothing is saved, no customData is written, no account is deleted.
// Apply: saves the Neon changes in one transaction, then fixes customData,
// then changes students whose graduation month is over to alumni, then
// deletes accounts in Logto. More than BRAKE (5) deletions in one run:
// nothing at all is changed until a person starts the run with that number
// in PPI_LIFECYCLE_CONFIRM_DELETIONS.
//
// Prints counts only: never a name, an email, a user ID or any other value.
//
// Settings (environment only, never on the command line):
//   PPI_LIFECYCLE_APP_ID, PPI_LIFECYCLE_APP_SECRET  Logto machine-to-machine app ppi-lifecycle-ci
//   PPI_LIFECYCLE_DB_URL                            Neon, role ppi_lifecycle (sql/lifecycle-role.sql)
//   PPI_LIFECYCLE_MODE                              "dry-run" (default) or "apply"
//   PPI_LIFECYCLE_CONFIRM_DELETIONS                 the number of deletions a person allowed (brake)
//   LOGTO_ENDPOINT (default https://sso.ppiirlandia.com), PPI_PSQL (path of psql)

import { fileURLToPath } from 'node:url';
import {
  BRAKE, DEFAULT_ENDPOINT, LifecycleError, UNVERIFIED_MONTHS, Logto, Neon, changeToAlumni, fixCustomData, institutionList, pgEnv, plan,
  sameStudyParts,
} from './lib.mjs';

function endpointFrom(value) {
  let u;
  try {
    u = new URL(value);
  } catch {
    throw new LifecycleError('LOGTO_ENDPOINT is not an address');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new LifecycleError('LOGTO_ENDPOINT must start with https://');
  return u.origin;
}

const NOT_READY = 'not set up yet (sql/it-panel.sql, then sql/lifecycle-role.sql)';

/** The plan's counts as the log shows them: counts only. */
function report(c, log, { alumniReady }) {
  const line = (label, value) => log(`  ${`${label}:`.padEnd(58)} ${value}`);
  log(`Read: ${c.accounts} account(s) in Logto, ${c.memberRows} member row(s) in Neon.`);
  log('Accounts and verification');
  line('Member rows added (accounts new to Neon)', c.membersAdded);
  line('Marked verified (IT gave a role)', c.verified);
  log('Emails');
  line('Added', c.emailsAdded);
  line('Marked verified (seen as the sign-in email)', c.emailsVerified);
  line('Removed (not used any more, or now used differently)', c.emailsRemoved);
  line('Not recorded: used by another account (for IT)', c.emailsTaken);
  line('Not recorded: account has an alternative email already', c.emailsNotRecorded);
  log('Consents and notice acknowledgements');
  line('Records added (official time from Logto)', c.consentsRecorded);
  log('Study details');
  line('Accounts with direct changes applied', c.studyApplied);
  line('Corrections queued for IT', c.correctionsQueued);
  line('Requests IT answered (removed from customData)', c.requestsAnswered);
  line('Corrections waiting for IT', c.correctionsWaiting);
  line('Decided corrections deleted (after 30 days)', c.correctionsCleaned);
  log('IT change log');
  line('Rows deleted (older than 1 year)', c.changesCleaned ?? 'table not set up yet (sql/it-panel.sql)');
  log('Membership type');
  line('Set or changed', c.typeSet);
  line('Unknown: no programme length or graduation (for IT)', c.typeUnknown);
  log('Role');
  line('Student to alumni (graduation month over)', alumniReady ? c.studentToAlumni : `${c.studentToAlumni}, ${NOT_READY}`);
  log('customData');
  line('Accounts cleaned or display copy updated', c.customDataFixed);
  line('Phone or county removed (no consent)', c.optionalRemoved);
  line('Accounts with unknown keys removed', c.unknownKeysRemoved);
  line('Values that failed the checks (ignored, for IT)', c.invalid);
  log('Deletion');
  line(`Unverified sign-ups older than ${UNVERIFIED_MONTHS} months`, c.unverifiedDeleted);
  line('Retried (deletion did not finish last time)', c.deleteRetry);
  line('Kept: IT gave a role while deleting (for IT)', c.deletingHasRole);
  line('Anonymous statistics rows', c.statsRows);
  line('  of which without a graduation year', c.statsNoYear);
  log('Counted only, nothing done yet');
  line('Self sign-ups waiting for verification (no role)', c.waiting);
  line('  of them with an email outside the university list', c.waitingOutsideList);
  line('Membership ended: 5 years after graduation (needs B2)', c.endedDue);
  line('Inactivity warning due (3 years without sign-in)', c.inactiveDue);
  line('Yearly "still in Ireland?" due', c.irelandDue);
}

/**
 * Runs the job. Everything it touches comes in through `deps`, so the tests
 * can run it with a fake Logto and a fake Neon.
 */
export async function main(argv, deps = {}) {
  const env = deps.env ?? process.env;
  const log = deps.log ?? ((s) => process.stdout.write(`${s}\n`));
  const today = deps.today ?? new Date();
  const now = deps.now ?? (() => new Date());
  if (argv.includes('--help') || argv.includes('-h')) {
    log('Usage: node lifecycle.mjs (settings in the environment: README.md)');
    return 0;
  }
  if (argv.length) {
    log('lifecycle.mjs takes no arguments; settings come from the environment (README.md).');
    return 2;
  }

  const mode = env.PPI_LIFECYCLE_MODE || 'dry-run';
  if (!['dry-run', 'apply'].includes(mode)) {
    log('PPI_LIFECYCLE_MODE must be "dry-run" or "apply". Nothing was changed.');
    return 2;
  }
  const apply = mode === 'apply';
  const confirm = env.PPI_LIFECYCLE_CONFIRM_DELETIONS || '';
  if (confirm && !/^[0-9]{1,5}$/.test(confirm)) {
    log('PPI_LIFECYCLE_CONFIRM_DELETIONS must be a number. Nothing was changed.');
    return 2;
  }
  const missing = ['PPI_LIFECYCLE_APP_ID', 'PPI_LIFECYCLE_APP_SECRET', 'PPI_LIFECYCLE_DB_URL'].filter((k) => !env[k]);
  if (missing.length) {
    log(`Set ${missing.join(', ')} in the environment first (README.md). Nothing was changed.`);
    return 2;
  }

  try {
    const endpoint = endpointFrom(env.LOGTO_ENDPOINT || DEFAULT_ENDPOINT);
    const dbEnv = pgEnv(env.PPI_LIFECYCLE_DB_URL); // checked also when a test brings its own Neon
    const logto = deps.logto ?? new Logto(endpoint);
    const neon = deps.neon ?? new Neon(dbEnv, { psql: env.PPI_PSQL || 'psql' });
    const institutions = deps.institutions ?? institutionList.load();

    // 1. Read (Logto first: Neon rows of accounts made after this are left
    // for the next run).
    await logto.signIn(env.PPI_LIFECYCLE_APP_ID, env.PPI_LIFECYCLE_APP_SECRET);
    const users = await logto.readAccounts();
    const snapshot = await neon.snapshot();
    const p = plan({ users, neon: snapshot, institutions, today, now: now() });

    log(`PPI lifecycle job (${apply ? 'apply' : 'dry run'}), ${today.toISOString().slice(0, 10)}`);
    const alumniReady = snapshot.alumni_ready === true;
    report(p.counts, log, { alumniReady });

    // 2. The brake.
    const deletions = p.deletes.length;
    const braked = deletions > BRAKE && confirm !== String(deletions);
    if (braked) {
      const why = `${deletions} account(s) would be deleted, more than ${BRAKE}${confirm ? ` (the confirmed number was ${confirm})` : ''}.`;
      if (apply) {
        log(`\nStopped by the brake: ${why} Nothing was changed.`);
        log(`If this is right, start the workflow by hand with confirm_deletions = ${deletions}.`);
        return 3;
      }
      log(`\nBrake: ${why} In apply mode this run would stop and change nothing.`);
    }

    // 3. Neon, one transaction. The dry run rolls it back.
    let saved;
    try {
      saved = await neon.apply(p.neon, { commit: apply });
    } catch (e) {
      if (!(e instanceof LifecycleError)) throw e;
      log(`\nStopped: ${e.message}. Neon was not changed${apply ? ', and nothing was changed in Logto' : ''}.`);
      return 1;
    }
    if (!apply) {
      log('\nNeon: the changes were checked inside a transaction and rolled back.');
      log('Dry run: nothing was changed. IT switches to apply mode (README.md).');
      return 0;
    }
    log(`\nNeon saved: ${Object.entries(saved).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`).join(', ')}.`);

    // 4. customData, read again just before writing (Logto replaces it
    // whole). If the member changed the display copy or the requests since
    // the job read them, only the clean-up is done; the rest waits a day.
    let errors = 0;
    let written = 0;
    let later = 0;
    for (const f of p.fixes) {
      try {
        const fresh = await logto.customData(f.userId);
        const same = sameStudyParts(fresh, f.read);
        if (!same) later += 1;
        const r = fixCustomData(fresh, same ? f : {});
        if (r.changed) {
          await logto.setCustomData(f.userId, r.data);
          written += 1;
        }
      } catch (e) {
        if (!(e instanceof LifecycleError)) throw e;
        errors += 1;
        if (errors === 1) log(`customData: ${e.message}`);
      }
    }
    log(`customData written: ${written} account(s)${later ? `; ${later} changed by the member meanwhile, display copy left for the next run` : ''}.`);

    // 5. Student to alumni (MEM-16), one account at a time; safe to stop
    // anywhere (changeToAlumni). When the change log cannot be written, the
    // other accounts are left for the next run too.
    if (!alumniReady) {
      if (p.toAlumni.length) log(`Student to alumni: ${NOT_READY}. No role was changed.`);
    } else {
      let changed = 0;
      let skipped = 0;
      let failed = 0;
      for (const a of p.toAlumni) {
        try {
          if (await changeToAlumni(a, { logto, neon, today }) === 'changed') changed += 1;
          else skipped += 1;
        } catch (e) {
          if (!(e instanceof LifecycleError)) throw e;
          failed += 1;
          errors += 1;
          if (failed === 1) log(`Student to alumni: ${e.message}`);
          if (e.message.startsWith('Neon:')) break;
        }
      }
      const left = p.toAlumni.length - changed - skipped;
      log(`Student to alumni: ${changed} changed${skipped ? `; ${skipped} not due any more` : ''}${left ? `; ${left} left for the next run` : ''}.`);
    }

    // 6. Deletions in Logto (the ppi rows go with them, on delete cascade).
    // Each account is checked once more: one that got a role meanwhile stays.
    let deleted = 0;
    let kept = 0;
    for (const id of p.deletes) {
      try {
        const roles = await logto.rolesOf(id);
        if (roles !== null && roles.length) {
          kept += 1;
          continue;
        }
        if (roles !== null) await logto.deleteUser(id);
        deleted += 1;
      } catch (e) {
        if (!(e instanceof LifecycleError)) throw e;
        errors += 1;
        if (errors === 1) log(`Deletion: ${e.message}`);
      }
    }
    log(`Accounts deleted: ${deleted}${kept ? `; ${kept} kept (a role was given meanwhile)` : ''}.`);
    if (errors) {
      log(`Done with ${errors} error(s): the next run tries again.`);
      return 1;
    }
    log('Done.');
    return 0;
  } catch (e) {
    if (e instanceof LifecycleError) {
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
      // No stack trace: it could hold a value.
      process.stdout.write('Stopped: unexpected error. The next run tries again.\n');
      process.exit(1);
    },
  );
}
