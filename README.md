# Futures Screener Pro — Revisi 12 Device Mode

Revisi ini dibuat untuk request:

> running di device masing-masing

Artinya:

- Project bisa deploy ke Vercel.
- Tidak perlu VPS worker.
- Setiap user/browser menjalankan scanner sendiri di device masing-masing.
- Data tidak dibagi antar user.
- Tab browser harus tetap terbuka agar scan tetap jalan.

## Cara kerja

```text
Vercel UI
↓
browser user fetch Binance candle history
↓
browser user buka WebSocket Binance
↓
browser user membuat pinned message sendiri
↓
tampilan web = pinned Telegram message yang diedit terus
```

## Kelebihan

- Bisa upload ke Vercel langsung.
- Tidak butuh server worker 24 jam.
- Setiap device pakai IP masing-masing, bukan satu IP Vercel/VPS.
- Harga dan funding tetap live WebSocket.

## Kekurangan

- Scan berhenti kalau tab/browser ditutup.
- First load butuh waktu karena browser ambil candle history.
- Kalau Binance CORS/rate-limit jaringan user bermasalah, scan bisa error.
- Jangan buka banyak tab sekaligus karena setiap tab akan scan sendiri.

## Jalankan lokal

```bash
npm install
npm run dev
```

## Deploy Vercel

Upload repo/project ini ke GitHub, lalu import ke Vercel.  
Tidak perlu `npm run scanner`.

## Format

Format pinned message mengikuti konsep bot Telegram:
- Streak pinned seperti `botbuy.py`
- Funding pinned seperti `funding.py`
- TradingView style versi 2


## Revisi 13

Fix error:

```text
Text content does not match server-rendered HTML
```

Penyebabnya timestamp `Last Update` dibuat saat render awal, jadi server dan client beda detik.  
Sekarang render awal memakai timestamp statis `-`, lalu setelah browser aktif baru update waktu realtime.
"# trend" 
