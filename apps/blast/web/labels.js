// Every word the Blast Mail page shows (Bahasa Indonesia). Decided by the IT
// lead in task #blastmail (26 Dec 2026): the app name, the note under the
// editor about attachments, "Terkirim = diterima server pengirim…", the
// consent tick box and "Kuota hari ini habis, lanjutkan besok". The rest were
// approved in the pull request (26 Dec 2026), and nameNote, recipientsFormat,
// pickMembers, sampleCsv and insertName in task #blastmail (30 Dec 2026);
// change any of them only with a new approval. MESSAGES reuses the platform's approved texts
// (apps/platform/web/common.js) for sign-in and errors.

export const TEXTS = Object.freeze({
  title: 'Blast Mail',
  back: 'Kembali ke platform',
  // Home.
  hello: (name) => (name ? `Halo, ${name}` : 'Halo'),
  quotaTitle: 'Kuota hari ini',
  quota: (used, limit) => `${used} dari ${limit} email terpakai (semua pengurus bersama-sama). Kuota baru mulai pukul 00.00 waktu Irlandia.`,
  quotaNote: 'Daftar yang lebih besar dari sisa kuota dilanjutkan besok.',
  newBlast: 'Buat email baru',
  stopList: 'Daftar berhenti',
  history: 'Riwayat',
  noBlasts: 'Belum ada email.',
  open: 'Buka',
  statusDraft: 'Draf',
  statusSending: 'Belum selesai',
  statusDone: 'Selesai',
  by: (name) => `oleh ${name || 'pengurus'}`,
  updated: (when) => `diubah ${when}`,
  started: (when) => `dikirim ${when}`,
  totals: (c) => [
    `${c.sent} terkirim`, `${c.failed} gagal`, `${c.uncertain} belum pasti`, `${c.waiting + c.sending} menunggu`,
    ...(c.skipped ? [`${c.skipped} dilewati`] : []), ...(c.stopped ? [`${c.stopped} di daftar berhenti`] : []),
  ].join(', ') + `, dari ${c.total}`,
  draftTotal: (n) => `${n} penerima`,
  addressesGone: 'Alamat penerima sudah dihapus (30 hari).',
  // Compose.
  allBlasts: 'Kembali ke riwayat',
  composeTitle: 'Tulis email',
  subject: 'Subjek',
  template: 'Tampilan',
  templatePpi: 'Template PPI',
  templates: Object.freeze({
    announcement: 'Opsi 1',
    event: 'Opsi 2',
    newsletter: 'Opsi 3',
    plain: 'Polos',
  }),
  content: 'Isi email',
  toolbar: 'Format teks',
  bold: 'Tebal',
  italic: 'Miring',
  blockStyle: 'Gaya paragraf',
  styleNormal: 'Teks biasa',
  heading: 'Judul',
  bullets: 'Daftar poin',
  numbers: 'Daftar nomor',
  quote: 'Kutipan',
  link: 'Tautan',
  unlink: 'Hapus tautan',
  undo: 'Urungkan',
  redo: 'Ulangi',
  linkPrompt: 'Alamat tautan (https://…)',
  linkBad: 'Tautan harus diawali https://, http://, atau mailto:.',
  // Decided text (task #blastmail); "Link Pendek" links to s.ppiirlandia.com.
  attachBefore: "Blast Mail tidak mendukung lampiran. Unggah file ke Google Drive, atur akses ke 'Siapa saja yang memiliki link', lalu tempel link-nya di sini. Agar lebih rapi, pendekkan dulu dengan ",
  attachLink: 'Link Pendek',
  attachAfter: '.',
  // {nama} (task #blastmail, 30 Dec 2026).
  insertName: 'Sisipkan nama',
  insertNameTitle: 'Sisipkan {nama} di posisi kursor',
  nameNote: 'Tulis {nama} untuk menyapa penerima dengan namanya, misalnya: Halo {nama}. Jika nama tidak ada, akan tertulis Sahabat PPI.',
  tagsUnknown: (tags) => `${tags} akan terkirim seperti tertulis. Hanya {nama} yang diganti dengan nama penerima.`,
  tagsSubject: (tags) => `${tags} di subjek akan terkirim seperti tertulis. {nama} hanya berfungsi di isi email.`,
  tagsLinks: (tags) => `${tags} di dalam tautan akan terkirim seperti tertulis.`,
  recipients: 'Penerima',
  recipientsHelp: 'Tempel alamat email (satu per baris, atau dipisah koma), atau pilih file CSV. Paling banyak 2000 alamat. Setiap orang menerima emailnya sendiri; penerima lain tidak dapat melihat alamatnya.',
  // Decided text (task #blastmail, 30 Dec 2026).
  recipientsFormat: 'Format: Nama Lengkap <email>, pisahkan dengan koma. Contoh: Budi Santoso <budi@gmail.com>, Siti Aminah <siti@tcd.ie>',
  pickMembers: 'Pilih dari Anggota Aktif',
  pickCsv: 'Pilih file CSV',
  sampleCsv: 'Unduh contoh CSV',
  sampleCsvFile: 'contoh-penerima.csv',
  recipientsCount: (n) => `${n} alamat siap dikirimi.`,
  duplicates: (n) => `${n} alamat ganda dihapus.`,
  invalidTitle: (n) => `${n} penerima tidak bisa dipakai:`,
  invalidLine: (line, text, reason) => `Baris ${line}: ${text} (${{
    name: 'nama lebih dari 128 karakter atau berisi karakter yang tidak didukung',
    example: 'alamat contoh, bukan alamat sungguhan',
  }[reason] ?? 'bukan alamat email'})`,
  invalidComma: 'Nama yang berisi koma harus diapit tanda kutip, misalnya: "Santoso, Budi".',
  invalidMore: (n) => `…dan ${n} baris lagi.`,
  tooMany: (max) => `Lebih dari ${max} alamat. Bagi daftarnya menjadi beberapa email.`,
  // "Pilih dari Anggota Aktif".
  pickerLoading: 'Memuat daftar anggota…',
  pickerSearch: 'Cari nama atau email',
  pickerKinds: 'Tampilkan',
  pickerEveryone: 'Semua',
  pickerStudents: 'Mahasiswa',
  pickerAlumni: 'Alumni',
  pickerAll: 'Pilih semua',
  pickerList: 'Anggota aktif',
  pickerNoName: 'Tanpa nama',
  pickerEmpty: 'Belum ada anggota aktif yang bisa dipilih.',
  pickerNothing: 'Tidak ada anggota yang cocok. Ubah pencarian atau pilih Semua.',
  pickerCount: (picked, shown) => `${picked} dipilih, ${shown} ditampilkan.`,
  pickerAdd: 'Tambahkan ke Penerima',
  pickerClose: 'Tutup',
  pickerPickOne: 'Pilih minimal satu anggota.',
  pickerAdded: (added, already) => `${added} anggota ditambahkan.${already ? ` ${already} sudah ada di Penerima.` : ''}`,
  stoppedInDraft: (n) => `${n} alamat ada di daftar berhenti dan tidak akan dikirimi.`,
  save: 'Simpan draf',
  saved: 'Draf tersimpan.',
  preview: 'Pratinjau',
  previewTitle: 'Pratinjau email',
  previewDark: 'Mode gelap',
  previewPhone: 'Lebar HP',
  previewText: 'Versi teks biasa',
  previewFrame: 'Pratinjau email',
  test: 'Kirim email tes ke saya',
  testSent: (to) => `Email tes terkirim ke ${to}. Email tes memakai 1 dari kuota hari ini.`,
  testNote: 'Email tes dikirim ke alamat email akun PPI Anda dan memakai 1 dari kuota hari ini.',
  next: 'Lanjut ke pengiriman',
  deleteDraft: 'Hapus draf',
  deleteConfirm: 'Hapus draf ini beserta daftar penerimanya?',
  deleteYes: 'Hapus',
  cancel: 'Batal',
  unsaved: 'Ada perubahan yang belum disimpan.',
  // Confirm.
  confirmTitle: 'Kirim email',
  confirmSummary: (subject, n) => `"${subject}" akan dikirim ke ${n} orang, satu email untuk setiap orang.`,
  confirmStopped: (n) => `${n} alamat di daftar berhenti dilewati.`,
  confirmQuota: (left, count) => `Sisa kuota hari ini: ${left} email.${count > left ? ' Sisanya dilanjutkan besok.' : ''}`,
  // Decided text (task #blastmail).
  agree: 'Semua penerima adalah anggota, alumni, atau kontak yang setuju menerima email PPI',
  typeCount: (n) => `Ketik ${n} untuk mengonfirmasi jumlah penerima`,
  start: 'Mulai kirim',
  // Progress.
  progressTitle: 'Pengiriman',
  // Decided text (task #blastmail).
  sentMeans: 'Terkirim = diterima server pengirim, namun belum tentu sampai di kotak masuk',
  percent: (p) => `${p}% selesai`,
  countSent: 'Terkirim',
  countFailed: 'Gagal',
  countUncertain: 'Belum pasti',
  countWaiting: 'Menunggu',
  countSkipped: 'Dilewati',
  countStopped: 'Daftar berhenti',
  pause: 'Jeda',
  resume: 'Lanjutkan',
  sending: 'Sedang mengirim… Biarkan halaman ini terbuka.',
  notFinished: 'Pengiriman belum selesai. Tekan Lanjutkan untuk meneruskan.',
  paused: 'Dijeda. Tekan Lanjutkan untuk meneruskan.',
  // Decided text (task #blastmail).
  quotaOut: 'Kuota hari ini habis, lanjutkan besok',
  finished: 'Selesai. Semua penerima sudah diproses.',
  retry: 'Coba lagi yang gagal',
  skipFailed: 'Lewati yang gagal',
  skipUncertain: 'Lewati yang belum pasti',
  uncertainHelp: 'Belum pasti: server Brevo tidak menjawab, jadi email mungkin sudah terkirim. Agar tidak ada yang menerima dua kali, alamat ini tidak dikirimi lagi; Anda hanya bisa melewatinya.',
  failedHelp: 'Gagal: server Brevo menolak email ini. Anda bisa mencoba lagi atau melewatinya.',
  problems: 'Alamat yang gagal atau belum pasti',
  problemLine: (address, status, error) => `${address}: ${status === 'failed' ? 'gagal' : 'belum pasti'}${error ? ` (${error})` : ''}`,
  leaveWarning: 'Pengiriman sedang berjalan.',
  sentContent: 'Isi email',
  // Stop list.
  stopTitle: 'Daftar berhenti',
  stopHelp: 'Masukkan alamat orang yang membalas BERHENTI. Alamat itu tidak akan dikirimi Blast Mail lagi. Yang disimpan hanya sidik kunci (hash) alamatnya, bukan alamatnya.',
  stopCount: (n) => `${n} alamat di daftar berhenti.`,
  stopAddress: 'Alamat email',
  stopAdd: 'Tambahkan',
  stopRemove: 'Hapus dari daftar',
  stopCheck: 'Periksa',
  stopAdded: 'Alamat ditambahkan ke daftar berhenti.',
  stopAlready: 'Alamat ini sudah ada di daftar berhenti.',
  stopRemoved: 'Alamat dihapus dari daftar berhenti.',
  stopNotListed: 'Alamat ini tidak ada di daftar berhenti.',
  stopListed: 'Alamat ini ada di daftar berhenti.',
});

/** API error codes (server/server.js, server/blasts.js) as messages. */
export const ERRORS = Object.freeze({
  bad_content: 'Isi email belum bisa disimpan. Periksa subjek (paling banyak 150 karakter) dan isinya.',
  empty: 'Tulis isi email dulu.',
  subject: 'Isi subjek (paling banyak 150 karakter).',
  link: 'Ada tautan yang tidak valid. Tautan harus diawali https://, http://, atau mailto:.',
  too_long: 'Isi email terlalu panjang.',
  bad_recipients: 'Daftar penerima tidak valid. Tempel ulang daftarnya.',
  no_recipients: 'Tambahkan minimal satu penerima.',
  bad_address: 'Alamat email tidak valid.',
  changed: 'Draf ini baru saja diubah di tempat lain. Muat ulang halaman untuk melihat versi terbaru.',
  wrong_state: 'Email ini sudah mulai dikirim dan tidak bisa diubah lagi.',
  count_mismatch: 'Jumlah yang diketik tidak sama dengan jumlah penerima.',
  quota: 'Kuota hari ini habis, lanjutkan besok',
  no_email: 'Akun PPI Anda belum punya alamat email, jadi email tes tidak bisa dikirim.',
  no_account: 'Akun Anda tidak ditemukan. Keluar, lalu masuk kembali.',
  smtp_unavailable: 'Server email Brevo sedang tidak bisa dihubungi. Coba lagi beberapa menit lagi.',
  smtp_refused: 'Server email Brevo menolak email ini.',
  smtp_uncertain: 'Server email Brevo tidak menjawab. Email mungkin sudah terkirim; periksa kotak masuk sebelum mencoba lagi.',
  busy: 'Pengiriman email ini sedang berjalan di tab atau perangkat lain.',
  too_large: 'Isi email atau daftar penerima terlalu besar.',
  not_found: 'Email ini tidak ditemukan. Mungkin sudah dihapus.',
  forbidden: 'Aplikasi ini belum tersedia untuk akun Anda.',
  agree: 'Centang pernyataan tentang penerima dulu.',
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
  notReady: 'Blast Mail belum siap. Coba lagi nanti.',
});

const dateFormat = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Dublin',
});

/** A time from the server as "26 Des 2026, 14.05" (Irish time). */
export function formatTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : dateFormat.format(date);
}

/** The message for an API answer { error, reason }. */
export function errorText(body) {
  const known = (key) => typeof key === 'string' && Object.hasOwn(ERRORS, key);
  if (body?.error === 'bad_content' && known(body.reason)) return ERRORS[body.reason];
  return known(body?.error) ? ERRORS[body.error] : ERRORS.failed;
}
