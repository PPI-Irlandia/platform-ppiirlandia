// Every word the link shortener's page shows (Bahasa Indonesia).
// - NOTICE and the 404 page (web/not-found.html) are the wording the IT lead
//   approved with privacy notice v1.7 (task #shortlink).
// - ERRORS.empty, scheme, tooLong and credentials are the QR app's approved
//   texts (apps/qr/web/labels.js).
// - MESSAGES reuses the platform's approved texts (apps/platform/web) for
//   sign-in and errors.
// - Everything else is a draft for the IT lead's approval in the PR (task
//   #shortlink); change it only with a new approval once approved.

export const TEXTS = Object.freeze({
  title: 'Link Pendek',
  target: 'Link tujuan',
  code: 'Kode khusus (opsional)',
  codeHelp: '3-30 karakter: huruf kecil, angka, dan tanda hubung (-). Kosong = kode acak.',
  make: 'Buat link pendek',
  made: 'Link pendek Anda sudah jadi:',
  copy: 'Salin',
  copied: 'Tersalin.',
  open: 'Buka',
  mine: 'Link saya',
  search: 'Cari kode atau link',
  empty: 'Belum ada link.',
  noMatch: 'Tidak ada link yang cocok.',
  disabled: 'Dinonaktifkan oleh tim IT',
  remove: 'Hapus',
  removeYes: 'Hapus link',
  removed: 'Link dihapus.',
  back: 'Kembali ke platform',
  signOut: 'Keluar',
});

/** Approved with notice v1.7: shown under the form, then a link to the
 * privacy notice (NOTICE_LINK). */
export const NOTICE = 'Link dan akun pembuatnya disimpan oleh PPI. Link pendek bersifat publik, jadi jangan masukkan data pribadi ke dalam link.';
export const NOTICE_LINK = 'Pemberitahuan Privasi';
export const PRIVACY_URL = 'https://sso.ppiirlandia.com/ppi/privacy';

/** "Dibuat 24 Des 2026 · 3 klik". */
export function entryMeta(date, clicks) {
  return `Dibuat ${date} · ${clicks} klik`;
}

/** The question before a link is deleted. */
export function removeConfirm(shortLink) {
  return `Hapus link ${shortLink}? Link ini akan berhenti berfungsi dan kodenya tidak dapat dipakai lagi.`;
}

/** Keys: web/link.js error names and the API's error codes. */
export const ERRORS = Object.freeze({
  empty: 'Masukkan link.',
  scheme: 'Link harus diawali http:// atau https://.',
  tooLong: 'Link terlalu panjang (maks. 500 karakter). Coba pakai link yang lebih pendek.',
  credentials: 'Link tidak boleh berisi nama pengguna atau kata sandi.',
  ownDomain: 'Link tidak boleh mengarah ke s.ppiirlandia.com.',
  codeFormat: 'Kode harus 3-30 karakter: huruf kecil, angka, dan tanda hubung (-), tidak diawali atau diakhiri tanda hubung.',
  reserved: 'Kode ini tidak dapat dipakai. Pilih kode lain.',
  taken: 'Kode ini sudah dipakai. Pilih kode lain.',
  limit: 'Anda sudah membuat 20 link dalam 24 jam terakhir. Coba lagi nanti.',
});

export const MESSAGES = Object.freeze({
  denied: 'Aplikasi ini belum tersedia untuk akun Anda.',
  wakingUp: 'Sedang dimulai, mohon tunggu sebentar…',
  wakingUpLong: 'Ini bisa memakan waktu sampai 1 menit.',
  loading: 'Memuat…',
  signIn: 'Masuk dengan akun PPI',
  sessionEnded: 'Sesi Anda telah berakhir. Silakan masuk kembali.',
  signInFailed: 'Proses masuk tidak selesai. Silakan coba lagi.',
  unavailable: 'Layanan masuk sedang tidak tersedia. Coba lagi nanti.',
  tryAgain: 'Coba lagi',
  error: 'Terjadi kesalahan. Muat ulang halaman untuk mencoba lagi.',
  cancel: 'Batal',
  // Draft (PR): before the admin has set SHORTLINK_APP_ID.
  notReady: 'Layanan link pendek belum siap. Coba lagi nanti.',
});

const dateFormat = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Dublin' });

/** "24 Des 2026", Dublin time; "–" for a missing or bad date. */
export function formatDate(value) {
  const d = new Date(value ?? '');
  return Number.isNaN(d.getTime()) ? '–' : dateFormat.format(d);
}
