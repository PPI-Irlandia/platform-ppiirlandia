// Words the IT panel shows (Bahasa Indonesia, approved by the IT lead in
// #it-panel, 23 Dec 2026). Pure functions only, so the unit tests can check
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
  saved: 'Tersimpan.',
  tooMany: `Maksimal ${MAX_CHANGES} perubahan sekaligus.`,
  stale: 'Data sudah berubah sejak halaman dimuat. Muat ulang dan coba lagi.',
  notSaved: 'Data belum tersimpan. Coba lagi nanti.',
  ownAccount: 'Anda tidak dapat mengubah akun Anda sendiri.',
  alumniLocked: 'Jaringan Alumni hanya bisa dipilih jika anggota sudah memberi persetujuan.',
  protectedRoles: 'Peran Tim IT dan BPH hanya diatur oleh IT lead di konsol Logto.',
  campusEmail: 'Koreksi email kampus dilakukan oleh IT lead, tidak di panel ini.',
  manualNote: 'Jenis yang diatur manual tidak lagi diubah otomatis oleh sistem untuk akun ini.',
  deletedAccount: '(akun sudah dihapus)',
  yesApprove: 'Ya, setujui',
  cancel: 'Batal',
});

export const TABS = Object.freeze({
  pending: 'Menunggu verifikasi',
  members: 'Anggota',
  corrections: 'Koreksi',
  changes: 'Catatan perubahan',
});

export const INTROS = Object.freeze({
  pending: 'Akun yang mendaftar sendiri dan belum diverifikasi. Verifikasi dilakukan secara tatap muka atau video call: anggota menunjukkan kartu pelajar atau LoA. Jangan meminta, memfoto, atau menyimpan dokumen.',
  corrections: 'Perubahan data studi yang memengaruhi jenis keanggotaan (AD Pasal 18) dan menunggu keputusan tim IT.',
  changes: 'Setiap perubahan melalui panel ini dicatat dan disimpan 1 tahun, lalu dihapus.',
});

export const EMPTY = Object.freeze({
  pending: 'Tidak ada akun yang menunggu verifikasi.',
  corrections: 'Tidak ada koreksi yang menunggu.',
});

export const COLUMNS = Object.freeze({
  pending: ['Nama', 'Email', 'Mendaftar', 'Batas verifikasi'],
  members: ['Nama', 'Email masuk', 'Peran', 'Universitas', 'Jenjang', 'Perkiraan lulus', 'Lama program studi', 'Jenis keanggotaan', 'Status'],
  corrections: ['Nama', 'Data', 'Sekarang', 'Diminta', 'Tanggal permintaan'],
  changes: ['Waktu', 'Oleh', 'Tindakan', 'Anggota', 'Data', 'Sebelumnya', 'Sesudahnya'],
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
});

export const HEADINGS = Object.freeze({
  changeRole: 'Ubah peran',
  membershipType: 'Jenis keanggotaan',
  filterMember: 'Anggota',
  filterActor: 'Dilakukan oleh',
});

export const OUTSIDE_LIST = '⚠ Email di luar daftar universitas';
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
export const statusLabel = (status) => STATUS_LABELS[status] ?? String(status ?? DASH);
export const levelLabel = (level) => (level ? LEVEL_LABELS[level] ?? String(level) : DASH);
export const programmeLabel = (length) => (length ? PROGRAMME_LABELS[length] ?? String(length) : DASH);
export const fieldLabel = (field) => FIELD_LABELS[field] ?? String(field ?? DASH);
export const actionLabel = (action) => ACTION_LABELS[action] ?? String(action);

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
  return `Setujui ${n} akun sebagai ${roleLabel(role)}? Pastikan Anda sudah memeriksa kartu pelajar atau LoA setiap orang secara tatap muka atau video call.`;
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
