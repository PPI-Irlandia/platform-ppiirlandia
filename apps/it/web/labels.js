// Words the IT panel shows (Bahasa Indonesia, approved by the IT lead in
// #it-panel, 23 Dec 2026; the short-link words, marked "#shortlink", were
// approved in #shortlink; the tree words, marked "#tree", are a draft and
// wait for the IT lead's approval in the pull request). Pure functions only, so the unit tests can check
// them without a browser. The server decides everything; these only name
// what it answered.

export const MAX_CHANGES = 10;

export const MESSAGES = Object.freeze({
  denied: 'Akses ditolak. Panel ini hanya untuk tim IT PPI Irlandia.',
  backToPlatform: 'Kembali ke platform',
  mfa: 'Verifikasi dua langkah diperlukan. Panel ini hanya dapat dibuka setelah Anda masuk dengan kode dari aplikasi authenticator.',
  signInAgain: 'Masuk ulang',
  lostPhone: 'HP hilang atau ganti HP? Hubungi IT lead untuk mengatur ulang verifikasi dua langkah.',
  sessionEnded: 'Sesi Anda berakhir. Masuk lagi untuk melanjutkan.',
  error: 'Terjadi kesalahan. Muat ulang halaman untuk mencoba lagi.',
  signIn: 'Masuk',
  loading: 'Memuat…',
  // Logto sleeps and starts on demand (signin.js onWait, SignInUnavailable).
  wakingUp: 'Sedang dimulai, mohon tunggu sebentar…',
  wakingUpLong: 'Ini bisa memakan waktu sampai 1 menit.',
  unavailable: 'Layanan masuk sedang tidak tersedia. Coba lagi nanti.',
  tryAgain: 'Coba lagi',
  saved: 'Tersimpan.',
  tooMany: `Maksimal ${MAX_CHANGES} perubahan sekaligus.`,
  stale: 'Data sudah berubah sejak halaman dimuat. Muat ulang dan coba lagi.',
  notSaved: 'Data belum tersimpan. Coba lagi nanti.',
  ownAccount: 'Anda tidak dapat mengubah akun Anda sendiri.',
  alumniLocked: 'Jaringan Alumni hanya bisa dipilih jika anggota sudah memberi persetujuan.',
  protectedRoles: 'Peran Tim IT dan BPH hanya diatur oleh IT lead di konsol Logto.',
  // The email after an approval (IT lead, #it-panel, 30 Dec 2026).
  emailAlready: 'Email sudah terkirim atau sedang dikirim.',
  emailUncertainConfirm: 'Email mungkin sudah terkirim. Kirim lagi?',
  campusEmail: 'Koreksi email kampus dilakukan oleh IT lead, tidak di panel ini.',
  manualNote: 'Jenis yang diatur manual tidak lagi diubah otomatis oleh sistem untuk akun ini.',
  deletedAccount: '(akun sudah dihapus)',
  // #shortlink
  linkGone: 'Link tidak ditemukan. Mungkin sudah dihapus oleh pembuatnya.',
  reasonNeeded: 'Tulis alasan penonaktifan (1–200 karakter).',
  yesApprove: 'Ya, setujui',
  cancel: 'Batal',
  // #tree
  pageGone: 'Halaman tidak ditemukan. Mungkin sudah dihapus oleh pemiliknya.',
  hideReasonNeeded: 'Tulis alasan penyembunyian (1–200 karakter).',
  nameGone: 'Nama tidak ditemukan. Muat ulang dan coba lagi.',
  nameTaken: 'Nama ini sudah dipakai atau dicadangkan.',
  systemName: 'Nama sistem tidak dapat diubah atau dihapus.',
  hasPage: 'Nama ini masih dipakai halaman organisasi. Hapus halamannya dulu.',
  noRole: 'Nama hanya dapat diberikan kepada akun dengan peran Pelajar, Alumni, Jaringan Alumni, Tim IT, atau BPH.',
  badName: 'Nama harus 3–30 karakter: huruf kecil a–z, angka 0–9 dan tanda "-" (tidak di awal atau akhir).',
});

export const TABS = Object.freeze({
  pending: 'Menunggu verifikasi',
  members: 'Anggota',
  corrections: 'Koreksi',
  changes: 'Catatan perubahan',
  links: 'Link pendek', // #shortlink
  treePages: 'Halaman tree', // #tree
  treeNames: 'Nama dicadangkan', // #tree
});

export const INTROS = Object.freeze({
  pending: 'Akun yang mendaftar sendiri dan belum diverifikasi. Verifikasi dilakukan secara tatap muka atau video call: anggota menunjukkan kartu pelajar atau LoA, atau ijazah atau transkrip bagi alumni. Jangan meminta, memfoto, atau menyimpan dokumen.',
  corrections: 'Perubahan data studi yang memengaruhi jenis keanggotaan (AD Pasal 18) dan menunggu keputusan tim IT.',
  changes: 'Setiap perubahan melalui panel ini dicatat dan disimpan 1 tahun, lalu dihapus.',
  // #shortlink
  links: 'Semua link pendek s.ppiirlandia.com yang masih ada. Nonaktifkan link yang disalahgunakan; setiap penonaktifan dan pengaktifan kembali dicatat.',
  // #tree
  treePages: 'Semua halaman tree.ppiirlandia.com, pribadi dan organisasi. Sembunyikan halaman yang disalahgunakan; setiap penyembunyian dan penampilan kembali dicatat.',
  treeNames: 'Nama yang dicadangkan untuk halaman organisasi, dan nama sistem aplikasi yang tidak dapat diubah. Nama dicadangkan dapat diberikan kepada satu anggota sebagai pengelola halamannya; tanpa pengelola, nama hanya diblokir. Setiap perubahan dicatat.',
});

export const EMPTY = Object.freeze({
  pending: 'Tidak ada akun yang menunggu verifikasi.',
  corrections: 'Tidak ada koreksi yang menunggu.',
  links: 'Tidak ada link.', // #shortlink
  treePages: 'Tidak ada halaman.', // #tree
  treeNames: 'Tidak ada nama.', // #tree
});

export const COLUMNS = Object.freeze({
  pending: ['Nama', 'Email', 'Status', 'Program studi', 'Mendaftar', 'Batas verifikasi'],
  members: ['Nama', 'Email masuk', 'Peran', 'Universitas', 'Jenjang', 'Perkiraan lulus', 'Lama program studi', 'Jenis keanggotaan', 'Status'],
  corrections: ['Nama', 'Data', 'Sekarang', 'Diminta', 'Tanggal permintaan'],
  changes: ['Waktu', 'Oleh', 'Tindakan', 'Anggota', 'Data', 'Sebelumnya', 'Sesudahnya'],
  links: ['Kode', 'Link tujuan', 'Dibuat', 'Klik', 'Pembuat', 'Status'], // #shortlink
  treePages: ['Nama', 'Nama tampilan', 'Jenis', 'Pemilik / pengelola', 'Jumlah link', 'Dibuat', 'Status'], // #tree
  treeNames: ['Nama', 'Jenis', 'Pengelola', 'Halaman', 'Dicadangkan'], // #tree
});

export const BUTTONS = Object.freeze({
  approveStudent: 'Setujui sebagai Pelajar',
  approveAlumni: 'Setujui sebagai Alumni',
  search: 'Cari',
  searchPlaceholder: 'Cari nama atau email',
  save: 'Simpan',
  saveManual: 'Simpan (diatur manual)',
  backToAuto: 'Kembalikan ke otomatis',
  accept: 'Terima',
  refuse: 'Tolak',
  signOut: 'Keluar',
  resendEmail: 'Kirim ulang',
  // #shortlink
  searchLinks: 'Cari kode atau link',
  disableLink: 'Nonaktifkan',
  enableLink: 'Aktifkan lagi',
  // #tree
  searchPages: 'Cari nama atau nama tampilan',
  hidePage: 'Sembunyikan',
  unhidePage: 'Tampilkan lagi',
  searchNames: 'Cari nama',
  reserveName: 'Cadangkan nama',
  changeAssignee: 'Ubah pengelola',
  unreserveName: 'Hapus',
  searchAssignees: 'Cari nama atau email anggota',
});

export const HEADINGS = Object.freeze({
  changeRole: 'Ubah peran',
  membershipType: 'Jenis keanggotaan',
  filterMember: 'Anggota',
  filterActor: 'Dilakukan oleh',
  reason: 'Alasan penonaktifan (maks. 200 karakter)', // #shortlink
  // #tree
  hideReason: 'Alasan penyembunyian (maks. 200 karakter)',
  newName: 'Cadangkan nama baru',
  name: 'Nama',
  assignee: 'Pengelola',
});

export const OUTSIDE_LIST = '⚠ Email di luar daftar universitas';
/** What a waiting sign-up says they are (from the graduation month). */
export const SIGNUP_STATUS_LABELS = Object.freeze({ student: 'Mahasiswa', alumni: 'Alumni' });
/** "Oleh" for a change the daily job made; SYSTEM_ACTOR in server/panel.js. */
export const SYSTEM_ACTOR = 'sistem';
export const MANUAL_BADGE = 'Diatur manual';
export const ALL = 'Semua';

export const ROLE_LABELS = Object.freeze({
  student: 'Pelajar',
  alumni: 'Alumni',
  'alumni-network': 'Jaringan Alumni',
  board: 'BPH',
  it: 'Tim IT',
});
export const NO_ROLE = 'Belum diverifikasi';
/** Roles the panel may give; it and board only in the Logto console. */
export const PANEL_ROLES = Object.freeze(['student', 'alumni', 'alumni-network']);

export const LEVEL_LABELS = Object.freeze({
  foundation: 'Foundation',
  bachelor: 'Sarjana (S1)',
  master: 'Magister (S2)',
  phd: 'Doktor (S3)',
  other: 'Lainnya',
});

/** Lama program studi: the two choices, word for word from privacy notice
 * v1.5 (B1). */
export const PROGRAMME_LABELS = Object.freeze({
  under_1_year: 'Kurang dari 1 tahun akademik',
  '1_year_or_more': '1 tahun akademik atau lebih',
});

export const TYPE_LABELS = Object.freeze({ biasa: 'Anggota Biasa', luar_biasa: 'Anggota Luar Biasa' });
export const NO_TYPE = 'Belum ditentukan';

export const STATUS_LABELS = Object.freeze({
  active: 'Aktif',
  ended: 'Berakhir',
  alumni_network: 'Jaringan Alumni',
  deleting: 'Akan dihapus',
});

/** The email after an approval (server/approval-email.js). "Terkirim":
 * accepted by the mail server. */
export const EMAIL_LABELS = Object.freeze({
  sent: 'Email pemberitahuan terkirim',
  sending: 'Email sedang dikirim',
  failed: 'Email gagal dikirim',
  uncertain: 'Status email tidak pasti',
});
/** The states with "Kirim ulang". */
export const EMAIL_RESEND = Object.freeze(['failed', 'uncertain']);

export const FIELD_LABELS = Object.freeze({
  study_level: 'Jenjang studi',
  expected_graduation: 'Perkiraan lulus',
  programme_length: 'Lama program studi',
  university: 'Universitas',
  campus_email: 'Email kampus',
  role: 'Peran',
  membership_type: 'Jenis keanggotaan',
});

export const ACTION_LABELS = Object.freeze({
  approve_signup: 'Menyetujui pendaftaran',
  set_role: 'Mengubah peran',
  set_membership_type: 'Mengatur jenis keanggotaan',
  set_automatic: 'Mengembalikan ke otomatis',
  accept_correction: 'Menerima koreksi',
  refuse_correction: 'Menolak koreksi',
  disable_link: 'Menonaktifkan link', // #shortlink
  enable_link: 'Mengaktifkan lagi link', // #shortlink
  // #tree
  hide_page: 'Menyembunyikan halaman tree',
  unhide_page: 'Menampilkan lagi halaman tree',
  reserve_name: 'Mencadangkan nama tree',
  assign_name: 'Mengubah pengelola nama tree',
  unreserve_name: 'Menghapus nama tree yang dicadangkan',
});

const DASH = '—';
const TZ = 'Europe/Dublin';
const dateFormat = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: TZ });
const timeFormat = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: TZ });
const monthFormat = new Intl.DateTimeFormat('id-ID', { month: 'short', year: 'numeric', timeZone: 'UTC' });

const validDate = (value) => {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** "23 Des 2026", Dublin time. */
export function formatDate(value) {
  const d = validDate(value);
  return d ? dateFormat.format(d) : DASH;
}

/** "23 Des 2026 14.05", Dublin time. */
export function formatDateTime(value) {
  const d = validDate(value);
  return d ? `${dateFormat.format(d)} ${timeFormat.format(d)}` : DASH;
}

/** "2027-06" as "Jun 2027". */
export function formatMonth(value) {
  if (typeof value !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return value ? String(value) : DASH;
  return monthFormat.format(new Date(`${value}-01T00:00:00Z`));
}

export const roleLabel = (role) => ROLE_LABELS[role] ?? String(role);

/** The roles cell of the members table. */
export function rolesText(roles) {
  if (!Array.isArray(roles) || roles.length === 0) return NO_ROLE;
  return roles.map(roleLabel).join(', ');
}

export const typeLabel = (type) => (type ? TYPE_LABELS[type] ?? String(type) : NO_TYPE);
export const signupStatusLabel = (status) => SIGNUP_STATUS_LABELS[status] ?? DASH;
export const statusLabel = (status) => STATUS_LABELS[status] ?? String(status ?? DASH);
export const levelLabel = (level) => (level ? LEVEL_LABELS[level] ?? String(level) : DASH);
export const programmeLabel = (length) => (length ? PROGRAMME_LABELS[length] ?? String(length) : DASH);
/** The line under the name in the member details (#platform, 31 Dec 2026). */
export const programmeNameText = (name) => `Program studi: ${name ?? DASH}`;
export const fieldLabel = (field) => FIELD_LABELS[field] ?? String(field ?? DASH);
export const actionLabel = (action) => ACTION_LABELS[action] ?? String(action);

/** The approval email's state in words, or null when there is none. */
export const emailLabel = (state) => EMAIL_LABELS[state] ?? null;

/**
 * What the page says about the emails of one action, best news first: one
 * entry per state that occurs, with the accounts it is about.
 * @param {{ userId: string, email?: string }[]} results
 * @returns {{ state: string, userIds: string[] }[]}
 */
export function emailGroups(results) {
  return ['sent', 'already', 'failed', 'uncertain']
    .map((state) => ({ state, userIds: results.filter((r) => r.email === state).map((r) => r.userId) }))
    .filter((group) => group.userIds.length);
}

/** One group's line; the names only when the action had several people. */
export function emailGroupText({ state }, names = []) {
  const text = state === 'already' ? MESSAGES.emailAlready : `${emailLabel(state)}.`;
  return names.length ? `${text.replace(/\.$/, '')}: ${names.join(', ')}` : text;
}

/** A stored value in words, by the field it belongs to. */
export function valueText(field, value) {
  if (value === null || value === undefined || value === '') return DASH;
  switch (field) {
    case 'role': return roleLabel(value);
    case 'membership_type': return typeLabel(value);
    case 'study_level': return levelLabel(value);
    case 'expected_graduation': return formatMonth(value);
    case 'programme_length': return programmeLabel(value);
    default: return String(value);
  }
}

export const selectedText = (n) => `Dipilih: ${n} (maksimal ${MAX_CHANGES})`;
export const bulkRoleText = (n) => `Ubah peran ${n} akun terpilih`;
export const tabText = (name, count) => (typeof count === 'number' ? `${name} (${count})` : name);

export function approveConfirm(n, role) {
  return `Setujui ${n} akun sebagai ${roleLabel(role)}? Pastikan Anda sudah memeriksa kartu pelajar atau LoA (alumni: ijazah atau transkrip) setiap orang secara tatap muka atau video call.`;
}

// ----------------------------------------------------- short links (#shortlink)

/** The short link's host, as members see it. */
export const SHORT_HOST = 's.ppiirlandia.com';
export const MAX_REASON = 200;
export const REASON_HELP = 'Alasan terlihat oleh tim IT. Jangan tulis data pribadi.';
export const LINK_ACTIVE = 'Aktif';

export const shortLink = (code) => `${SHORT_HOST}/${code}`;
/** The member column of the change log for a short-link row. */
export const linkLogText = (code) => `Link: ${code}`;
export const linkStatusText = (link) => (link?.disabled ? `Dinonaktifkan: ${link.disabledReason ?? '—'}` : LINK_ACTIVE);
export const clicksText = (n) => (Number.isSafeInteger(n) && n >= 0 ? String(n) : DASH);

export function disableConfirm(code) {
  return `Nonaktifkan link ${shortLink(code)}? Pengunjung akan melihat halaman "Link tidak ditemukan" sampai link diaktifkan lagi.`;
}

export function enableConfirm(code) {
  return `Aktifkan lagi link ${shortLink(code)}? Link akan kembali mengarah ke link tujuannya.`;
}

/** The reason as the server takes it (1 to MAX_REASON characters, one
 * line), or null. */
export function reasonOk(value) {
  if (typeof value !== 'string') return null;
  const reason = value.trim();
  const length = [...reason].length;
  return length >= 1 && length <= MAX_REASON && !/[\u0000-\u001f\u007f]/.test(reason) ? reason : null;
}

// ---------------------------------------------------------- tree (#tree)

/** The tree pages' host, as visitors see it. */
export const TREE_HOST = 'tree.ppiirlandia.com';
/** A tree name: 3-30 characters (the check in apps/sso/sql/tree.sql). */
export const TREE_NAME = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;
export const PAGE_KIND_LABELS = Object.freeze({ personal: 'Pribadi', org: 'Organisasi' });
export const NAME_KIND_LABELS = Object.freeze({ reserved: 'Dicadangkan', system: 'Sistem' });
export const PAGE_SHOWN = 'Tampil';
export const NO_ASSIGNEE = 'Tanpa pengelola (nama hanya diblokir)';
export const NO_ORG_ASSIGNEE = 'Belum ada pengelola';
export const NOT_APPLICABLE = 'Tidak berlaku';
export const PAGE_EXISTS = 'Sudah ada';
export const NO_PAGE = 'Belum ada';

export const treePage = (name) => `${TREE_HOST}/${name}`;
/** The heading of the form that changes one name's assignee. */
export const assigneeHeading = (name) => `Ubah pengelola ${treePage(name)}`;
/** The member column of the change log for a tree row. */
export const treeLogText = (name, member) => (member ? `Tree: ${name} (${member})` : `Tree: ${name}`);
export const pageKindLabel = (kind) => PAGE_KIND_LABELS[kind] ?? String(kind ?? DASH);
export const pageStatusText = (page) => (page?.hidden ? `Disembunyikan: ${page.hiddenReason ?? DASH}` : PAGE_SHOWN);
/** "Name (email)" for the assignee list. */
export const personText = (person) => (person?.email && person?.name ? `${person.name} (${person.email})` : person?.name || person?.email || DASH);

export function hideConfirm(name) {
  return `Sembunyikan halaman ${treePage(name)}? Pengunjung tidak dapat melihat halaman ini sampai ditampilkan lagi.`;
}

export function unhideConfirm(name) {
  return `Tampilkan lagi halaman ${treePage(name)}? Halaman akan kembali terlihat oleh semua orang.`;
}

export function reserveConfirm(name, who) {
  return who
    ? `Cadangkan ${treePage(name)} dengan ${who} sebagai pengelola? Pengelola dapat membuat dan mengubah halaman organisasi dengan nama ini.`
    : `Cadangkan ${treePage(name)} tanpa pengelola? Nama hanya diblokir sampai diberikan kepada anggota.`;
}

export function assignConfirm(name, who) {
  return who
    ? `Jadikan ${who} pengelola ${treePage(name)}? Pengelola dapat membuat dan mengubah halaman organisasi dengan nama ini.`
    : `Hapus pengelola ${treePage(name)}? Nama tetap dicadangkan, tetapi tidak ada yang dapat mengubah halamannya.`;
}

export function unreserveConfirm(name) {
  return `Hapus nama ${treePage(name)} dari daftar nama dicadangkan? Setelah itu siapa pun dapat memakai nama ini.`;
}

/** A new reserved name as the server takes it (lower case, the tree.sql
 * check), or null. */
export function nameOk(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim().toLowerCase();
  return TREE_NAME.test(name) ? name : null;
}

export const ACCEPT_CONFIRM = 'Terima perubahan ini? Data resmi anggota akan diubah.';
export const REFUSE_CONFIRM = 'Tolak perubahan ini? Data resmi tidak berubah. Jika perlu, beri tahu anggota alasannya melalui email.';

/** One failure word from the server, in words. */
export function failureText(code) {
  switch (code) {
    case 'changed': return MESSAGES.stale;
    case 'own_account': return MESSAGES.ownAccount;
    case 'no_consent': return MESSAGES.alumniLocked;
    case 'too_many': return MESSAGES.tooMany;
    case 'admin_session': return MESSAGES.campusEmail;
    case 'not_found': return MESSAGES.linkGone;
    case 'bad_reason': return MESSAGES.reasonNeeded;
    case 'page_not_found': return MESSAGES.pageGone;
    case 'name_not_found': return MESSAGES.nameGone;
    case 'taken': return MESSAGES.nameTaken;
    case 'system_name': return MESSAGES.systemName;
    case 'has_page': return MESSAGES.hasPage;
    case 'no_role': return MESSAGES.noRole;
    default: return MESSAGES.notSaved;
  }
}

const SAVED = new Set(['ok', 'unchanged']);

/** What a change action's answer means, from {results: [{result}]}. */
export function resultText(results) {
  if (!Array.isArray(results) || results.length === 0) return MESSAGES.notSaved;
  const saved = results.filter((r) => SAVED.has(r?.result)).length;
  const failed = results.length - saved;
  if (failed === 0) return results.length === 1 ? MESSAGES.saved : `${saved} perubahan tersimpan.`;
  if (saved === 0) {
    const codes = new Set(results.map((r) => r?.result));
    return codes.size === 1 ? failureText([...codes][0]) : MESSAGES.notSaved;
  }
  return `${saved} tersimpan, ${failed} gagal. Coba lagi untuk yang gagal.`;
}
