// Every word the tree app shows (Bahasa Indonesia), in the editor and on the
// public pages (server/render.js).
// - CONSENT, HINT and the 404 page (web/not-found.html) are the wording the
//   IT lead approved with privacy notice v1.8 (task #tree).
// - ERRORS.empty, scheme, tooLong and credentials are the QR app's approved
//   texts (apps/qr/web/labels.js), as in the link shortener.
// - MESSAGES reuses the platform's approved texts (apps/platform/web) for
//   sign-in and errors.
// - Everything else is a draft for the IT lead's approval in the PR (task
//   #tree); change it only with a new approval once approved.

export const TEXTS = Object.freeze({
  title: 'Pohon Link', // the app's name, from the IT lead (task #tree)
  which: 'Halaman yang diedit',
  personal: 'Halaman pribadi',
  handle: 'Handle',
  handleHelp: '3-30 karakter: huruf kecil, angka, dan tanda hubung (-). Bisa diganti paling sering sekali dalam 30 hari.',
  displayName: 'Nama tampilan',
  bio: 'Bio (opsional)',
  logo: 'Logo',
  links: 'Link',
  linkTitle: 'Judul',
  linkUrl: 'Alamat link',
  addLink: 'Tambah link',
  up: 'Naik',
  down: 'Turun',
  removeLink: 'Hapus link',
  save: 'Simpan',
  saved: 'Tersimpan.',
  view: 'Lihat halaman',
  copy: 'Salin link',
  copied: 'Tersalin.',
  changeHandle: 'Ganti handle',
  newHandle: 'Handle baru',
  deletePage: 'Hapus halaman',
  deleteOrg: 'Hapus isi halaman',
  deleteYes: 'Hapus',
  deleted: 'Halaman dihapus.',
  oldHandles: 'Handle lama Anda',
  export: 'Unduh data (JSON)',
  orgNote: 'Halaman ini milik PPI Irlandia. Anda mengelolanya atas nama PPI.',
  back: 'Kembali ke platform',
  signOut: 'Keluar',
});

/** Approved with notice v1.8: the consent box before the first save of a
 * personal page (unticked), then a link to the privacy notice
 * (NOTICE_LINK). "<handle>" becomes the handle the member typed. */
export const CONSENT = 'Saya setuju nama tampilan, bio, dan link yang saya isi ditampilkan untuk publik di tree.ppiirlandia.com/<handle>. Saya dapat menghapus halaman ini kapan saja.';
/** Approved with notice v1.8: under the form. */
export const HINT = 'Halaman ini publik. Jangan masukkan nomor HP, alamat, atau data pribadi orang lain.';
export const NOTICE_LINK = 'Pemberitahuan Privasi';
export const PRIVACY_URL = 'https://sso.ppiirlandia.com/ppi/privacy';

/** The consent text with the member's handle in place of "<handle>". */
export function consentText(handle) {
  return CONSENT.replace('<handle>', handle || '<handle>');
}

/** Words on the public pages (server/render.js). Drafts (#tree). */
export const PUBLIC = Object.freeze({
  report: 'Laporkan',
  reportSubject: 'Laporkan halaman',
  official: 'Halaman resmi PPI Irlandia',
  makeYours: 'Anggota PPI? Buat halaman Anda',
});

/** "Halaman organisasi: ppi-dublin" in the page list. */
export function orgOption(name) {
  return `Halaman organisasi: ${name}`;
}

/** Under a link in the editor: "12 klik". */
export function clicks(n) {
  return `${n} klik`;
}

/** Shown in the editor when IT hid the page. */
export function hiddenNotice(reason) {
  return `Halaman ini disembunyikan oleh tim IT dan tidak tampil untuk publik. Alasan: ${reason}`;
}

/** Under the handle while it cannot change yet. */
export function handleWait(date) {
  return `Handle dapat diganti lagi mulai ${date}.`;
}

/** One of the member's old handles. */
export function oldHandle(name, date) {
  return `${name}: dicadangkan untuk Anda dan diarahkan ke handle baru sampai ${date}`;
}

/** The question before the handle changes. */
export function changeConfirm(from, to) {
  return `Ganti handle ${from} menjadi ${to}? Handle lama dicadangkan untuk Anda selama 90 hari dan diarahkan ke handle baru. Handle baru dapat diganti lagi setelah 30 hari.`;
}

/** The question before a page is deleted. */
export function deleteConfirm(address, org) {
  return org
    ? `Hapus isi halaman ${address}? Nama halaman tetap dicadangkan untuk PPI Irlandia.`
    : `Hapus halaman ${address}? Semua isi dan link dihapus, persetujuan Anda dicabut, dan handle dapat langsung dipakai orang lain.`;
}

/** Keys: web/rules.js error names and the API's error codes. */
export const ERRORS = Object.freeze({
  empty: 'Masukkan link.',
  scheme: 'Link harus diawali http:// atau https://.',
  tooLong: 'Link terlalu panjang (maks. 500 karakter). Coba pakai link yang lebih pendek.',
  credentials: 'Link tidak boleh berisi nama pengguna atau kata sandi.',
  ownDomain: 'Link tidak boleh mengarah ke tree.ppiirlandia.com.',
  nameFormat: 'Handle harus 3-30 karakter: huruf kecil, angka, dan tanda hubung (-), tidak diawali atau diakhiri tanda hubung.',
  name_system: 'Nama ini tidak dapat dipakai. Pilih nama lain.',
  name_taken: 'Nama ini sudah dipakai. Pilih nama lain.',
  too_soon: 'Handle hanya dapat diganti sekali dalam 30 hari.',
  consent_missing: 'Centang persetujuan di atas untuk membuat halaman.',
  has_page: 'Anda sudah punya halaman pribadi. Muat ulang halaman ini.',
  too_many_links: 'Maks. 20 link.',
  tooManyLinks: 'Maks. 20 link.',
  displayNameEmpty: 'Masukkan nama tampilan.',
  displayNameTooLong: 'Nama tampilan maks. 50 karakter.',
  bioTooLong: 'Bio maks. 160 karakter.',
  titleEmpty: 'Masukkan judul link.',
  titleTooLong: 'Judul link maks. 80 karakter.',
  control: 'Teks berisi karakter yang tidak diizinkan.',
  logo: 'Pilih logo.',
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
  // Draft (PR): before the admin has set TREE_APP_ID.
  notReady: 'Layanan halaman tree belum siap. Coba lagi nanti.',
});

/** The logo colours' names in the picker (the files' names). */
export const LOGO_NAMES = Object.freeze({
  coral: 'Koral',
  tangerine: 'Jingga',
  sunshine: 'Kuning',
  lime: 'Hijau limau',
  mint: 'Mint',
  teal: 'Hijau toska',
  indigo: 'Nila',
  violet: 'Ungu',
  magenta: 'Magenta',
  pink: 'Merah muda',
});

const dateFormat = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Dublin' });

/** "24 Des 2026", Dublin time; "–" for a missing or bad date. */
export function formatDate(value) {
  const d = new Date(value ?? '');
  return Number.isNaN(d.getTime()) ? '–' : dateFormat.format(d);
}
