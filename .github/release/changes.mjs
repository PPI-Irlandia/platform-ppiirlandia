// Decides what a merge to main must release, for .github/workflows/release.yml.
//
// Only files that reach a live service count. Tests, docs, READMEs and CI-only
// files never start a deploy, except files that an image copies in (for
// example apps/sso/docs/institutions.json for the platform and the IT panel).
// The lists below mirror what each Dockerfile, deploy workflow and
// apps/sso/scripts/render_env.sh read; changes.test.mjs checks them against
// the Dockerfiles.
//
// CLI (in the release workflow):
//   git diff --name-only A B | node .github/release/changes.mjs
//   node .github/release/changes.mjs --all     (could not tell what changed)
//   node .github/release/changes.mjs --only qr,it   (Run workflow checkboxes)
// Prints one "<output>=true|false" line per target plus "any=true|false"
// (for $GITHUB_OUTPUT) and, with --summary FILE, appends a short list of the
// targets and the file that picked each one. File paths only, no other data.

import { readFileSync, appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Files whose change means "release everything they can start": the release
// workflow and the code it runs. Their tests do not count.
const RELEASE_ITSELF = [
  '.github/workflows/release.yml',
  '.github/release/changes.mjs',
  '.github/release/wait-for-job.sh',
];

// Order matters only for the summary. `output` is the job output name
// (no hyphen or leading digit, so `needs.changes.outputs.<name>` works).
export const TARGETS = [
  {
    id: 'sso-config',
    output: 'sso_config',
    label: 'Logto settings (sso-config)',
    include: [
      'apps/sso/config/logto.yaml',
      'apps/sso/config/sync.mjs',
      'apps/sso/config/email-templates.mjs', // the code emails' texts
      'apps/sso/config/run-sync.sh',
      'apps/sso/config/package.json',
      'apps/sso/config/package-lock.json',
      '.github/actions/sso-config/**',
    ],
  },
  {
    id: 'sso',
    output: 'sso',
    label: 'SSO (Logto services, sso-deploy)',
    include: [
      'apps/sso/deploy/**',
      'apps/sso/runtime/**',
      'apps/sso/scripts/render_env.sh',
      'assets/brand/ppi-8bit-sky-blue.svg', // sign-in page favicon (render_env.sh)
      'assets/brand/ppi-logo-main.svg', // sign-in page logo (render_env.sh)
      'assets/brand/ppi-logo-main-email.png', // the code emails' logo (render_env.sh)
      'assets/ui/fonts/dm-sans-*.woff2', // sign-in page fonts (render_env.sh)
      'assets/ui/fonts/inter-*.woff2',
      '.github/workflows/sso-deploy.yml',
    ],
  },
  {
    id: 'platform',
    output: 'platform',
    label: 'Platform (platform-deploy)',
    include: [
      'apps/platform/Dockerfile',
      'apps/platform/.dockerignore',
      'apps/platform/package.json',
      'apps/platform/package-lock.json',
      'apps/platform/server/**',
      'apps/platform/web/**',
      'apps/platform/config/**',
      'apps/platform/deploy/**',
      'apps/sso/docs/institutions.json', // university list, built into the account pages
      'assets/brand/ppi-8bit-*.svg', // favicon and placeholder tiles
      'assets/brand/ppi-logo-main.svg', // header logo
      'assets/ui/ppi.css', // design foundation (assets/ui/README.md)
      'assets/ui/theme.js',
      'assets/ui/fonts/*.woff2',
      'assets/ui/icons/*.svg',
      '.github/workflows/platform-deploy.yml',
    ],
  },
  {
    id: 'qr',
    output: 'qr',
    label: 'QR app (qr-deploy)',
    include: [
      'apps/qr/Dockerfile',
      'apps/qr/.dockerignore',
      'apps/qr/package.json',
      'apps/qr/package-lock.json',
      'apps/qr/server/**',
      'apps/qr/web/**',
      'apps/qr/deploy/**',
      'assets/brand/ppi-8bit-*.svg', // favicon and logo colours
      'assets/brand/ppi-logo-main.svg', // header logo
      'assets/ui/ppi.css', // design foundation (assets/ui/README.md)
      'assets/ui/theme.js',
      'assets/ui/fonts/*.woff2',
      'assets/ui/icons/*.svg',
      '.github/workflows/qr-deploy.yml',
    ],
  },
  {
    id: 'it',
    output: 'it',
    label: 'IT panel (it-deploy)',
    include: [
      'apps/it/Dockerfile',
      'apps/it/.dockerignore',
      'apps/it/package.json',
      'apps/it/package-lock.json',
      'apps/it/server/**',
      'apps/it/web/**',
      'apps/it/deploy/**',
      'apps/sso/docs/institutions.json', // copied into the image
      'assets/brand/ppi-8bit-sky-blue.svg', // favicon
      'assets/brand/ppi-8bit-coral.svg', // loading animation
      'assets/brand/ppi-8bit-tangerine.svg',
      'assets/brand/ppi-8bit-sunshine.svg',
      'assets/brand/ppi-8bit-lime.svg',
      'assets/brand/ppi-8bit-mint.svg',
      'assets/brand/ppi-8bit-teal.svg',
      'assets/brand/ppi-8bit-indigo.svg',
      'assets/brand/ppi-8bit-violet.svg',
      'assets/brand/ppi-8bit-magenta.svg',
      'assets/brand/ppi-8bit-pink.svg',
      'assets/brand/ppi-logo-main.svg', // header logo
      'assets/ui/ppi.css', // design foundation (assets/ui/README.md)
      'assets/ui/theme.js',
      'assets/ui/fonts/*.woff2',
      'assets/ui/icons/*.svg',
      '.github/workflows/it-deploy.yml',
    ],
  },
  {
    id: '2fauth',
    output: 'twofauth',
    label: '2FAuth (2fauth-deploy)',
    include: [
      'apps/2fauth/Dockerfile',
      'apps/2fauth/config/**',
      'apps/2fauth/setup.php',
      'apps/2fauth/passport-public-key.php',
      'apps/2fauth/start.sh',
      'apps/2fauth/deploy/**',
      'apps/2fauth/scripts/moved_secrets.sh', // run by the deploy workflow
      'apps/2fauth/scripts/favicons.sh', // renders the favicons at build time
      'assets/brand/ppi-logo-main.svg', // the logo on 2FAuth's pages
      'assets/brand/ppi-8bit-sky-blue.svg', // favicon source
      '.github/workflows/2fauth-deploy.yml',
    ],
  },
  {
    id: 'shortlink',
    output: 'shortlink',
    label: 'Link shortener (shortlink-deploy)',
    include: [
      'apps/shortlink/Dockerfile',
      'apps/shortlink/.dockerignore',
      'apps/shortlink/package.json',
      'apps/shortlink/package-lock.json',
      'apps/shortlink/server/**',
      'apps/shortlink/web/**',
      'apps/shortlink/deploy/**',
      'assets/brand/ppi-8bit-sky-blue.svg', // favicon
      'assets/brand/ppi-8bit-coral.svg', // loading animation
      'assets/brand/ppi-8bit-tangerine.svg',
      'assets/brand/ppi-8bit-sunshine.svg',
      'assets/brand/ppi-8bit-lime.svg',
      'assets/brand/ppi-8bit-mint.svg',
      'assets/brand/ppi-8bit-teal.svg',
      'assets/brand/ppi-8bit-indigo.svg',
      'assets/brand/ppi-8bit-violet.svg',
      'assets/brand/ppi-8bit-magenta.svg',
      'assets/brand/ppi-8bit-pink.svg',
      'assets/brand/ppi-logo-main.svg', // header logo
      'assets/ui/ppi.css', // design foundation (assets/ui/README.md)
      'assets/ui/theme.js',
      'assets/ui/fonts/*.woff2',
      'assets/ui/icons/*.svg',
      '.github/workflows/shortlink-deploy.yml',
    ],
  },
  {
    id: 'tree',
    output: 'tree',
    label: 'Tree pages (tree-deploy)',
    include: [
      'apps/tree/Dockerfile',
      'apps/tree/.dockerignore',
      'apps/tree/package.json',
      'apps/tree/package-lock.json',
      'apps/tree/server/**',
      'apps/tree/web/**',
      'apps/tree/deploy/**',
      'assets/brand/ppi-8bit-sky-blue.svg', // favicon
      // The 10 page logos a member picks from (tile colours).
      'assets/brand/ppi-8bit-coral.svg',
      'assets/brand/ppi-8bit-tangerine.svg',
      'assets/brand/ppi-8bit-sunshine.svg',
      'assets/brand/ppi-8bit-lime.svg',
      'assets/brand/ppi-8bit-mint.svg',
      'assets/brand/ppi-8bit-teal.svg',
      'assets/brand/ppi-8bit-indigo.svg',
      'assets/brand/ppi-8bit-violet.svg',
      'assets/brand/ppi-8bit-magenta.svg',
      'assets/brand/ppi-8bit-pink.svg',
      'assets/brand/ppi-logo-main.svg', // header logo
      'assets/ui/ppi.css', // design foundation (assets/ui/README.md)
      'assets/ui/theme.js',
      'assets/ui/fonts/*.woff2',
      'assets/ui/icons/*.svg',
      '.github/workflows/tree-deploy.yml',
    ],
  },
  {
    id: 'pdf',
    output: 'pdf',
    label: 'PDF Tool (pdf-deploy)',
    include: [
      'apps/pdf/Dockerfile',
      'apps/pdf/.dockerignore',
      'apps/pdf/package.json',
      'apps/pdf/package-lock.json',
      'apps/pdf/server/**',
      'apps/pdf/web/**',
      'apps/pdf/scripts/**', // copies the pdf.js files at build time
      'apps/pdf/deploy/**',
      'assets/brand/ppi-8bit-sky-blue.svg', // favicon
      'assets/brand/ppi-8bit-coral.svg', // loading animation
      'assets/brand/ppi-8bit-tangerine.svg',
      'assets/brand/ppi-8bit-sunshine.svg',
      'assets/brand/ppi-8bit-lime.svg',
      'assets/brand/ppi-8bit-mint.svg',
      'assets/brand/ppi-8bit-teal.svg',
      'assets/brand/ppi-8bit-indigo.svg',
      'assets/brand/ppi-8bit-violet.svg',
      'assets/brand/ppi-8bit-magenta.svg',
      'assets/brand/ppi-8bit-pink.svg',
      'assets/brand/ppi-logo-main.svg', // header logo
      'assets/ui/ppi.css', // design foundation (assets/ui/README.md)
      'assets/ui/theme.js',
      'assets/ui/fonts/*.woff2',
      'assets/ui/icons/*.svg',
      '.github/workflows/pdf-deploy.yml',
    ],
  },
  {
    id: 'blast',
    output: 'blast',
    label: 'Blast Mail (blast-deploy)',
    include: [
      'apps/blast/Dockerfile',
      'apps/blast/.dockerignore',
      'apps/blast/package.json',
      'apps/blast/package-lock.json',
      'apps/blast/server/**',
      'apps/blast/web/**',
      'apps/blast/deploy/**',
      'assets/brand/ppi-8bit-sky-blue.svg', // favicon
      'assets/brand/ppi-8bit-coral.svg', // loading animation
      'assets/brand/ppi-8bit-tangerine.svg',
      'assets/brand/ppi-8bit-sunshine.svg',
      'assets/brand/ppi-8bit-lime.svg',
      'assets/brand/ppi-8bit-mint.svg',
      'assets/brand/ppi-8bit-teal.svg',
      'assets/brand/ppi-8bit-indigo.svg',
      'assets/brand/ppi-8bit-violet.svg',
      'assets/brand/ppi-8bit-magenta.svg',
      'assets/brand/ppi-8bit-pink.svg',
      'assets/brand/ppi-logo-main.svg', // header logo
      'assets/brand/ppi-logo-main-email.png', // the logo in the emails
      'assets/ui/ppi.css', // design foundation (assets/ui/README.md)
      'assets/ui/theme.js',
      'assets/ui/fonts/*.woff2',
      'assets/ui/icons/*.svg',
      '.github/workflows/blast-deploy.yml',
    ],
  },
  {
    id: 'artikel',
    output: 'artikel',
    label: 'Tulis Artikel (artikel-deploy)',
    include: [
      'apps/artikel/Dockerfile',
      'apps/artikel/.dockerignore',
      'apps/artikel/package.json',
      'apps/artikel/package-lock.json',
      'apps/artikel/server/**',
      'apps/artikel/web/**',
      'apps/artikel/deploy/**',
      'assets/brand/ppi-8bit-sky-blue.svg', // favicon
      'assets/brand/ppi-8bit-coral.svg', // loading animation
      'assets/brand/ppi-8bit-tangerine.svg',
      'assets/brand/ppi-8bit-sunshine.svg',
      'assets/brand/ppi-8bit-lime.svg',
      'assets/brand/ppi-8bit-mint.svg',
      'assets/brand/ppi-8bit-teal.svg',
      'assets/brand/ppi-8bit-indigo.svg',
      'assets/brand/ppi-8bit-violet.svg',
      'assets/brand/ppi-8bit-magenta.svg',
      'assets/brand/ppi-8bit-pink.svg',
      'assets/brand/ppi-logo-main.svg', // header logo
      'assets/ui/ppi.css', // design foundation (assets/ui/README.md)
      'assets/ui/theme.js',
      'assets/ui/fonts/*.woff2',
      'assets/ui/icons/*.svg',
      '.github/workflows/artikel-deploy.yml',
    ],
  },  {
    id: 'jastip',
    output: 'jastip',
    label: 'Jastip Market (jastip-deploy)',
    include: [
      'apps/jastip/Dockerfile',
      'apps/jastip/.dockerignore',
      'apps/jastip/package.json',
      'apps/jastip/package-lock.json',
      'apps/jastip/server/**',
      'apps/jastip/web/**',
      'apps/jastip/deploy/**',
      'apps/jastip/data/**', // data/cities.tsv, the city list
      'assets/brand/ppi-8bit-sky-blue.svg', // favicon
      'assets/brand/ppi-8bit-coral.svg', // loading animation
      'assets/brand/ppi-8bit-tangerine.svg',
      'assets/brand/ppi-8bit-sunshine.svg',
      'assets/brand/ppi-8bit-lime.svg',
      'assets/brand/ppi-8bit-mint.svg',
      'assets/brand/ppi-8bit-teal.svg',
      'assets/brand/ppi-8bit-indigo.svg',
      'assets/brand/ppi-8bit-violet.svg',
      'assets/brand/ppi-8bit-magenta.svg',
      'assets/brand/ppi-8bit-pink.svg',
      'assets/brand/ppi-logo-main.svg', // header logo
      'assets/ui/ppi.css', // design foundation (assets/ui/README.md)
      'assets/ui/theme.js',
      'assets/ui/fonts/*.woff2',
      'assets/ui/icons/*.svg',
      '.github/workflows/jastip-deploy.yml',
    ],
  },
];

const IDS = TARGETS.map((t) => t.id);

// Glob with "**" (any number of folders) and "*" (anything but "/").
export function matches(glob, path) {
  let re = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      re += '.*';
      i += 1;
    } else if (c === '*') {
      re += '[^/]*';
    } else {
      re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`).test(path);
}

// files: repo paths. Returns { id: firstMatchingPath | null } for every target.
export function pick(files) {
  const result = Object.fromEntries(IDS.map((id) => [id, null]));
  for (const file of files) {
    if (RELEASE_ITSELF.includes(file)) {
      for (const id of IDS) result[id] ??= file;
      continue;
    }
    for (const target of TARGETS) {
      if (target.include.some((glob) => matches(glob, file))) result[target.id] ??= file;
    }
  }
  return result;
}

// --only "qr,it": the targets ticked in Run workflow. Unknown names fail.
export function only(list) {
  const wanted = list.split(',').map((s) => s.trim()).filter(Boolean);
  for (const id of wanted) {
    if (!IDS.includes(id)) throw new Error(`unknown target: ${id}`);
  }
  return Object.fromEntries(IDS.map((id) => [id, wanted.includes(id) ? 'Run workflow' : null]));
}

export function outputs(result) {
  const lines = TARGETS.map((t) => `${t.output}=${result[t.id] ? 'true' : 'false'}`);
  lines.push(`any=${Object.values(result).some(Boolean) ? 'true' : 'false'}`);
  return `${lines.join('\n')}\n`;
}

// Markdown for the run's summary page. Paths come from git, so keep only
// characters that cannot break the list.
export function summary(result) {
  const safe = (s) => String(s).replace(/[^A-Za-z0-9._\/*@ -]/g, '?');
  const picked = TARGETS.filter((t) => result[t.id]);
  if (picked.length === 0) {
    return '### Release\nNothing to release: no file that reaches a live service changed (tests, docs and READMEs never deploy).\n';
  }
  const lines = picked.map((t) => `- ${t.label}: \`${safe(result[t.id])}\``);
  return `### Release\nThis run releases (first file that picked each one):\n${lines.join('\n')}\n`;
}

function main(argv) {
  let result;
  const summaryAt = argv.indexOf('--summary');
  const summaryFile = summaryAt >= 0 ? argv[summaryAt + 1] : '';
  if (argv.includes('--all')) {
    result = Object.fromEntries(IDS.map((id) => [id, 'could not tell what changed: everything']));
  } else if (argv.includes('--only')) {
    result = only(argv[argv.indexOf('--only') + 1] ?? '');
  } else {
    const files = readFileSync(0, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
    result = pick(files);
  }
  process.stdout.write(outputs(result));
  if (summaryFile) appendFileSync(summaryFile, summary(result));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`changes.mjs: ${err.message}\n`);
    process.exit(2);
  }
}
