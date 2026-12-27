// Every word the Tulis Artikel page shows (Bahasa Indonesia). Approved by
// the IT lead in task #artikel (26 Dec 2026): the app name, the status
// labels, the three name options and their notes, the three tick boxes, the
// two website notices, the draft warning and the categories (APPROVED
// below). The rest are new and wait for approval in the pull request;
// change an approved text only with a new approval. MESSAGES reuses the
// platform's approved texts (apps/platform/web/common.js) for sign-in and
// errors.

import { LIMITS } from './content.js';

/** Approved texts, word for word (tests/unit/web.test.js). */
export const APPROVED = Object.freeze({
  statuses: Object.freeze({
    draft: 'Draf',
    submitted: 'Menunggu tinjauan',
    revision: 'Perlu revisi',
    rejected: 'Ditolak',
    approved: 'Disetujui',
    live: 'Tayang',
  }),
  categories: Object.freeze({
    berita: 'Berita',
    opini: 'Opini',
    'pengalaman-studi': 'Pengalaman Studi',
    'tips-info': 'Tips & Info',
    budaya: 'Budaya',
    acara: 'Acara',
  }),
  bylines: Object.freeze({
    name: 'Nama saja',
    full: 'Nama, universitas, dan jenjang studi',
    anon: 'Anonim',
  }),
  anonName: 'Anggota PPI Irlandia',
  anonNote: 'Nama Anda tidak ditampilkan kepada pembaca. Pengurus PPI Irlandia yang meninjau artikel tetap dapat melihatnya.',
  revealNote: 'Ingat, isi tulisan dan foto juga dapat menunjukkan siapa Anda.',
  fullOffBefore: 'Universitas atau jenjang studi Anda belum ada. Lengkapi di ',
  fullOffLink: 'Pengaturan',
  fullOffAfter: '.',
  ownWork: 'Artikel ini adalah tulisan saya sendiri.',
  photoRights: 'Saya berhak memakai semua foto di artikel ini.',
  peopleAgree: 'Orang yang tampak di foto sudah setuju fotonya ditampilkan.',
  websiteNotLive: 'Artikel ini akan tayang di website PPI Irlandia, yang saat ini masih dalam tahap pengembangan. Artikel akan tayang setelah website selesai dan artikel lulus tinjauan pengurus PPI Irlandia.',
  websiteLive: 'Artikel ini akan tayang setelah lulus tinjauan pengurus PPI Irlandia.',
  // The typo-fix form (task #artikel, live test of 27 Dec 2026).
  fixOnly: 'Hanya untuk memperbaiki salah ketik. Untuk perubahan besar, kirim kembali ke penulis.',
  fixWarning: 'Ini hanya untuk perbaikan kecil. Untuk menambah baris, mengubah format, atau perubahan besar, harap kirim kembali ke penulis.',
  fixSendBack: 'Kirim kembali ke penulis',
  deleteWarning: (date) => `Draf ini akan dihapus pada ${date} karena tidak diubah selama hampir 12 bulan.`,
});

export const SETTINGS_URL = 'https://platform.ppiirlandia.com/akun/pengaturan';

export const TEXTS = Object.freeze({
  title: 'Tulis Artikel',
  back: 'Kembali ke platform',
  // Tabs and home.
  tabsLabel: 'Bagian',
  tabMine: 'Artikel saya',
  tabReview: 'Tinjauan',
  hello: (name) => (name ? `Halo, ${name}` : 'Halo'),
  newArticle: 'Tulis artikel baru',
  mine: 'Artikel saya',
  noArticles: 'Belum ada artikel. Mulai dengan "Tulis artikel baru".',
  untitled: 'Tanpa judul',
  updated: (when) => `diubah ${when}`,
  liveSince: (when) => `tayang sejak ${when}`,
  open: 'Buka',
  limits: 'Paling banyak 10 draf dan 3 artikel yang menunggu tinjauan sekaligus.',
  // Editing.
  allArticles: 'Kembali ke daftar',
  editTitle: 'Tulis artikel',
  viewTitle: 'Artikel',
  fieldTitle: 'Judul',
  fieldTitleHelp: `${LIMITS.titleMin} sampai ${LIMITS.titleMax} karakter.`,
  fieldSummary: 'Ringkasan',
  fieldSummaryHelp: `Satu atau dua kalimat untuk daftar artikel, ${LIMITS.summaryMin} sampai ${LIMITS.summaryMax} karakter.`,
  fieldCategory: 'Kategori',
  pickCategory: 'Pilih kategori',
  fieldLanguage: 'Bahasa',
  languages: Object.freeze({ id: 'Bahasa Indonesia', en: 'English' }),
  fieldCover: 'Gambar sampul',
  coverHelp: 'Opsional. JPG, PNG, atau WebP. Foto diperkecil dan data lokasinya dihapus di perangkat Anda sebelum diunggah.',
  coverPick: 'Pilih gambar sampul',
  coverRemove: 'Hapus gambar sampul',
  coverAlt: 'Gambar sampul',
  fieldContent: 'Isi artikel',
  contentHelp: `Paling banyak ${LIMITS.images} foto per artikel, termasuk gambar sampul.`,
  saved: 'Tersimpan',
  unsaved: 'Belum tersimpan',
  saving: 'Menyimpan…',
  lockedSubmitted: 'Artikel ini sedang ditinjau dan tidak bisa diubah. Tarik kembali artikel ini jika ingin mengubahnya.',
  lockedApproved: 'Artikel ini sudah disetujui. Jika Anda mengubahnya, artikel perlu ditinjau lagi.',
  lockedApprovedLive: 'Artikel ini sudah tayang. Jika Anda mengubahnya, versi yang tayang tetap tampil sampai perubahan Anda disetujui.',
  lockedRejected: 'Artikel ini ditolak dan tidak bisa diubah.',
  lockedRejectedLive: 'Perubahan ini ditolak. Versi sebelumnya tetap tayang.',
  reasonRevision: 'Catatan pengurus untuk revisi:',
  reasonRejected: 'Alasan penolakan:',
  reasonTakedown: 'Alasan artikel diturunkan:',
  submit: 'Kirim untuk ditinjau',
  withdraw: 'Tarik kembali',
  reopen: 'Ubah artikel',
  unpublish: 'Turunkan dari website',
  deleteArticle: 'Hapus artikel',
  deleteConfirm: 'Hapus artikel ini beserta semua fotonya? Ini tidak bisa dibatalkan.',
  deleteConfirmLive: 'Hapus artikel ini beserta semua fotonya? Artikel juga hilang dari website. Ini tidak bisa dibatalkan.',
  unpublishConfirm: 'Turunkan artikel ini dari website? Artikel kembali menjadi draf.',
  withdrawn: 'Artikel ditarik kembali dan menjadi draf.',
  submitted: 'Artikel terkirim untuk ditinjau.',
  reopened: 'Artikel bisa diubah lagi. Kirim ulang untuk ditinjau setelah selesai.',
  unpublished: 'Artikel diturunkan dari website.',
  bylineSaved: 'Nama penulis disimpan.',
  yes: 'Ya',
  cancel: 'Batal',
  confirmDelete: 'Hapus',
  // Name card.
  bylineTitle: 'Nama penulis',
  bylineShown: (text) => `Ditampilkan sebagai: ${text}`,
  bylineNone: 'Anda memilih nama penulis saat mengirim artikel untuk ditinjau.',
  bylineChange: 'Ubah nama penulis',
  bylineHelp: 'Hanya Anda yang dapat mengubah pilihan ini, kapan saja. Perubahan berlaku langsung, tanpa tinjauan ulang.',
  // Submit and name dialog.
  submitTitle: 'Kirim untuk ditinjau',
  bylineDialogTitle: 'Nama penulis',
  bylineLegend: 'Nama penulis yang ditampilkan',
  bylineRequired: 'Pilih salah satu.',
  preview: (text) => `Contoh: ${text}`,
  nameOff: 'Nama Anda belum ada di akun PPI. Lengkapi di ',
  nameConsent: 'Saya setuju nama yang saya pilih di atas ditampilkan bersama artikel ini di website PPI Irlandia. Saya dapat mengubah pilihan ini kapan saja, termasuk ke Anonim.',
  ticksLegend: 'Pernyataan',
  send: 'Kirim',
  save: 'Simpan',
  // Review history and fixes, as the writer sees them.
  historyTitle: 'Riwayat tinjauan',
  fixesTitle: 'Perbaikan salah ketik oleh pengurus',
  fixesHelp: 'Pengurus memperbaiki salah ketik kecil. Versi asli Anda tetap disimpan. Yang dihapus dicoret, yang ditambahkan digarisbawahi.',
  fixAt: (when) => `Diperbaiki ${when}`,
  fixField: Object.freeze({ title: 'Judul', summary: 'Ringkasan', content: 'Isi' }),
  removed: 'dihapus',
  added: 'ditambahkan',
  decisions: Object.freeze({
    submitted: 'Dikirim untuk ditinjau',
    withdrawn: 'Ditarik kembali',
    revision: 'Perlu revisi',
    rejected: 'Ditolak',
    approved: 'Disetujui',
    typo_fix: 'Salah ketik diperbaiki',
    published: 'Ditayangkan',
    takedown: 'Diturunkan oleh pengurus',
    unpublished: 'Diturunkan oleh penulis',
  }),
  byYou: 'oleh Anda',
  byBoard: 'oleh pengurus',
  byName: (name) => `oleh ${name}`,
  byGone: 'oleh akun yang sudah dihapus',
  // Editor.
  toolbar: 'Format teks',
  blockStyle: 'Gaya paragraf',
  styleNormal: 'Teks biasa',
  styleH2: 'Judul',
  styleH3: 'Subjudul',
  bold: 'Tebal',
  italic: 'Miring',
  underline: 'Garis bawah',
  bullets: 'Daftar poin',
  numbers: 'Daftar nomor',
  quote: 'Kutipan',
  link: 'Tautan',
  unlink: 'Hapus tautan',
  alignLeft: 'Rata kiri',
  alignCenter: 'Rata tengah',
  alignRight: 'Rata kanan',
  table: 'Tabel',
  image: 'Foto',
  undo: 'Urungkan',
  redo: 'Ulangi',
  tableTools: 'Tabel',
  addRow: 'Tambah baris',
  addColumn: 'Tambah kolom',
  deleteRow: 'Hapus baris',
  deleteColumn: 'Hapus kolom',
  deleteTable: 'Hapus tabel',
  linkPrompt: 'Alamat tautan (https://…)',
  linkBad: 'Tautan harus diawali https://, http://, atau mailto:.',
  photoTitle: 'Foto',
  photoAlt: 'Teks alternatif (wajib)',
  photoAltHelp: 'Jelaskan isi foto untuk pembaca yang tidak dapat melihatnya.',
  photoCaption: 'Keterangan foto (opsional)',
  photoNeedsAlt: 'Isi teks alternatif dulu.',
  photoEdit: 'Ubah keterangan foto',
  photoRemove: 'Hapus foto',
  photoLoading: 'Memuat foto…',
  photoMissing: 'Foto tidak dapat dimuat.',
  preparing: 'Menyiapkan foto…',
  // Review.
  reviewTitle: 'Tinjauan',
  reviewHelp: 'Artikel yang menunggu tinjauan ada di atas. Anda tidak dapat meninjau artikel Anda sendiri.',
  noReview: 'Belum ada artikel untuk ditinjau.',
  allReview: 'Kembali ke tinjauan',
  ownLabel: 'Artikel Anda',
  anonLabel: 'Anonim',
  writer: (name) => `Penulis: ${name}`,
  writerUnknown: 'tanpa nama',
  writerGone: 'Akun penulis sudah dihapus.',
  readerSees: (text) => `Pembaca melihat: ${text}`,
  bylineNotChosen: 'belum dipilih',
  ownReview: 'Ini artikel Anda. Pengurus lain yang meninjaunya.',
  category: (name) => `Kategori: ${name}`,
  language: (name) => `Bahasa: ${name}`,
  sentAt: (when) => `Dikirim ${when}`,
  noVersion: 'Belum ada versi untuk ditinjau.',
  liveVersion: 'Versi yang sedang tayang',
  decideTitle: 'Keputusan',
  decideApprove: 'Setujui',
  decideRevision: 'Perlu revisi',
  decideReject: 'Tolak',
  reasonLabel: `Alasan (wajib untuk revisi dan penolakan, ${LIMITS.reasonMin} sampai ${LIMITS.reasonMax} karakter)`,
  reasonHelp: 'Penulis melihat alasan ini, tetapi tidak melihat nama Anda.',
  decide: 'Kirim keputusan',
  decided: 'Keputusan disimpan.',
  needDecision: 'Pilih keputusan dulu.',
  fix: 'Perbaiki salah ketik',
  fixHelp: `Hanya teks, paling banyak ${LIMITS.fix} karakter. Foto, format, dan susunan tidak dapat diubah. Penulis melihat setiap perubahan.`,
  fixCount: (n) => `${n} dari ${LIMITS.fix} karakter diubah.`,
  fixSave: 'Simpan perbaikan',
  fixSaved: 'Perbaikan disimpan. Penulis dapat melihat perubahannya.',
  publish: 'Tayangkan',
  published: 'Artikel ditayangkan.',
  takedown: 'Turunkan',
  takedownTitle: 'Turunkan artikel',
  takedownReason: `Alasan (${LIMITS.reasonMin} sampai ${LIMITS.reasonMax} karakter)`,
  takedownHelp: 'Artikel hilang dari website dan kembali ke penulis sebagai "Perlu revisi". Penulis melihat alasannya.',
  takenDown: 'Artikel diturunkan.',
  takenDownGone: 'Artikel diturunkan dan dihapus, karena akun penulisnya sudah dihapus.',
});

export const ERRORS = Object.freeze({
  bad_content: 'Artikel belum bisa disimpan. Periksa judul, ringkasan, dan isinya.',
  bad_image: 'Foto ini tidak dapat dipakai. Pilih foto JPG, PNG, atau WebP yang lain.',
  bad_request: 'Permintaan tidak lengkap. Muat ulang halaman, lalu coba lagi.',
  // bad_request reasons
  byline: 'Pilih nama penulis dulu.',
  consent: 'Centang persetujuan nama penulis dulu.',
  ticks: 'Centang ketiga pernyataan dulu.',
  no_change: 'Belum ada yang diubah.',
  decision: 'Pilih keputusan dulu.',
  // bad_content reasons
  title: `Isi judul (${LIMITS.titleMin} sampai ${LIMITS.titleMax} karakter).`,
  summary: `Isi ringkasan (${LIMITS.summaryMin} sampai ${LIMITS.summaryMax} karakter).`,
  category: 'Pilih kategori dulu.',
  language: 'Pilih bahasa artikel.',
  empty: 'Tulis isi artikel dulu.',
  too_long: `Isi artikel terlalu panjang (paling banyak ${LIMITS.text.toLocaleString('id-ID')} karakter).`,
  images: `Paling banyak ${LIMITS.images} foto per artikel, termasuk gambar sampul.`,
  table: `Tabel paling banyak ${LIMITS.columns} kolom dan ${LIMITS.rows} baris.`,
  link: 'Ada tautan yang tidak valid. Tautan harus diawali https://, http://, atau mailto:.',
  alt: 'Setiap foto perlu teks alternatif.',
  caption: `Keterangan foto paling banyak ${LIMITS.caption} karakter.`,
  depth: 'Daftar bertingkat terlalu dalam.',
  reason: `Tulis alasan (${LIMITS.reasonMin} sampai ${LIMITS.reasonMax} karakter).`,
  fix_too_big: 'Perubahan ini lebih dari perbaikan salah ketik. Minta revisi kepada penulis.',
  changed: 'Artikel ini baru saja diubah di tempat lain. Muat ulang halaman untuk melihat versi terbaru.',
  wrong_state: 'Status artikel ini sudah berubah. Muat ulang halaman untuk melihat status terbaru.',
  website_not_live: 'Website PPI Irlandia belum selesai, jadi artikel belum bisa ditayangkan.',
  limit: 'Batas tercapai: paling banyak 10 draf, 3 artikel yang menunggu tinjauan, dan 20 foto yang diunggah per artikel.',
  own_article: 'Anda tidak dapat meninjau artikel Anda sendiri.',
  byline_unavailable: 'Pilihan nama ini belum tersedia karena data keanggotaan Anda belum lengkap.',
  no_account: 'Akun Anda tidak ditemukan. Keluar, lalu masuk kembali.',
  too_large: 'Artikel atau foto terlalu besar.',
  image_only: 'Pilih foto JPG, PNG, atau WebP.',
  too_fast: 'Terlalu banyak penyimpanan dalam waktu singkat. Artikel disimpan lagi sebentar lagi.',
  storage_unavailable: 'Penyimpanan foto sedang tidak bisa dihubungi. Coba lagi beberapa menit lagi.',
  not_found: 'Artikel atau foto ini tidak ditemukan. Mungkin sudah dihapus.',
  forbidden: 'Aplikasi ini belum tersedia untuk akun Anda.',
  // Found in the browser before anything is sent.
  photo_type: 'Pilih foto JPG, PNG, atau WebP.',
  photo_read: 'Foto ini tidak dapat dibaca. Pilih foto yang lain.',
  photo_big: 'Foto ini masih lebih dari 2 MB setelah diperkecil. Pilih foto yang lain.',
  failed: 'Terjadi kesalahan. Coba lagi.',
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
  notReady: 'Tulis Artikel belum siap. Coba lagi nanti.',
});

const timeFormat = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Dublin',
});
const dayFormat = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Dublin',
});

/** A time from the server as "26 Des 2026, 14.05" (Irish time). */
export function formatTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : timeFormat.format(date);
}

/** A day from the server as "26 Desember 2026" (Irish time). */
export function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : dayFormat.format(date);
}

/** The status label of an article: "Tayang" while it is live; an edit of a
 * live article shows both ("Draf · Tayang"). */
export function statusText(item) {
  const state = Object.hasOwn(APPROVED.statuses, item.state) ? APPROVED.statuses[item.state] : '';
  if (!item.live) return state;
  return item.state === 'approved' ? APPROVED.statuses.live : `${state} · ${APPROVED.statuses.live}`;
}

/** How the writer appears to readers for a name choice. */
export function bylineText(mode, { name, university, level } = {}) {
  if (mode === 'anon') return APPROVED.anonName;
  if (mode === 'name' && name) return name;
  if (mode === 'full' && name && university && level) return `${name}, ${university}, ${level}`;
  return '';
}

/** The message for an API answer { error, reason }. */
export function errorText(body) {
  const known = (key) => typeof key === 'string' && Object.hasOwn(ERRORS, key);
  if ((body?.error === 'bad_content' || body?.error === 'bad_request') && known(body.reason)) return ERRORS[body.reason];
  return known(body?.error) ? ERRORS[body.error] : ERRORS.failed;
}
