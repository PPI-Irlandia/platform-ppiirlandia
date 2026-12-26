// Every word the QR page shows (Bahasa Indonesia). The texts below were
// approved by the IT lead on 23 Dec 2026 (task #qr), and "logo" on 24 Dec
// 2026 (task #qr, PR #37); change them only with a new approval. MESSAGES reuses the platform's approved texts
// (apps/platform/web/common.js and index.html) for sign-in and errors.

export const TEXTS = Object.freeze({
  title: 'Buat Kode QR',
  link: 'Link',
  name: 'Nama QR (opsional)',
  nameHelp: 'Maks. 60 karakter. Kosong = nama domain link.',
  logo: 'Logo PPI di tengah',
  make: 'Buat QR',
  png: 'Unduh PNG',
  svg: 'Unduh SVG',
  share: 'Bagikan',
  back: 'Kembali ke platform',
  signOut: 'Keluar',
  history: 'Riwayat',
  search: 'Cari nama atau link',
  rename: 'Ganti nama',
  remove: 'Hapus',
  clear: 'Hapus riwayat',
  clearConfirm: 'Hapus semua riwayat di perangkat ini?',
  empty: 'Belum ada riwayat.',
  deviceOnly: 'Riwayat hanya disimpan di perangkat ini.',
});

export const ERRORS = Object.freeze({
  empty: 'Masukkan link.',
  scheme: 'Link harus diawali http:// atau https://.',
  tooLong: 'Link terlalu panjang (maks. 500 karakter). Coba pakai link yang lebih pendek.',
  credentials: 'Link tidak boleh berisi nama pengguna atau kata sandi.',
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
});
