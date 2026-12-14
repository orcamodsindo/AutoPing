# 📶 Auto Ping Provider

Tool ping berbasis web untuk mengecek lag koneksi internet — semua provider, default **Axis Live.On**. Jalan langsung di browser HP/PC, tanpa install, tanpa build.

## Fitur

- **Auto ping tiap detik** dengan angka ping besar, status lancar/ngelag, grafik, dan statistik lengkap.
- **Target ping:** Cloudflare, Google, 1.1.1.1, Telegram, Discord, Meta, YouTube, Muse.ai, GitHub, Vercel, WhatsApp, dan Supabase — tombol cepatnya tersusun rapi grid 3×3, pilihan target ping-nya juga rata 3 tombol per baris, dan tiap tombol memakai logo brand asli layanannya (logo Telegram, YouTube, Cloudflare, Google, dst.).
- **🩺 Mode Diagnosa** — membandingkan Cloudflare vs Telegram, Discord, Meta, YouTube, Muse.ai, GitHub, Vercel, WhatsApp & Supabase secara otomatis, lalu menyimpulkan apakah masalahnya di jaringan provider atau hanya routing ke layanan tertentu.
- **📶 Panduan APN terbaik sesuai provider** — ganti pilihan provider, panduan APN-nya ikut berubah (Axis Live.On, Telkomsel, XL, Indosat IM3, Tri, Smartfren, by.U, plus setting fiber untuk IndiHome/Biznet/MyRepublic/First Media). Ada tombol salin setting.
- **💾 Save log.txt ke Download** — semua ping dari awal sampai akhir (jam, ms, status), ringkasan statistik, daftar lonjakan/timeout, nama provider, dan kesimpulan diagnosa. Cocok buat bukti komplain ke provider.

## Cara pakai

1. Buka halamannya, ping langsung jalan otomatis.
2. Pilih provider kamu di dropdown (label ini masuk ke log dan menentukan panduan APN).
3. Saat ngelag, jalankan **Mode Diagnosa** dan biarkan sampai selesai.
4. Tap **Save log.txt ke Download**, lalu kirim file-nya ke provider sebagai bukti.

> Catatan jujur: tool ini tidak menyembuhkan lag dari sisi provider. Manfaat utamanya adalah bukti — data ping lengkap yang bisa dikirim saat komplain.

## Deploy ke Vercel / GitHub

Struktur file (semuanya di root repo):

```
index.html   ← markup
style.css    ← tampilan
script.js    ← logika ping
README.md    ← file ini
```

1. Upload semua file ke root repo GitHub.
2. Di Vercel: **Import** repo-nya, framework pilih **Other**, build command kosongkan.
3. Deploy — selesai, langsung online.

Atau jalankan lokal: buka `index.html` di browser (ketiga file harus satu folder).
