# HadirKu SaaS — Sistem Absensi Multi-Tenant (Google Apps Script)

Aplikasi **SaaS Absensi Multi-Tenant** lengkap yang dibangun 100% di atas ekosistem **Google Workspace** (**Google Apps Script**, **Google Sheets**, dan **Google Drive**), siap dikembangkan dan di-deploy menggunakan `clasp`.

## Arsitektur Multi-Tenant (Database per Tenant)

Setiap perusahaan (tenant) yang mendaftar akan otomatis dibuatkan:
1. **1 Google Spreadsheet terisolasi** (`DB - <Nama Perusahaan>`) lengkap dengan skema tabel:
   - `Branches` (Cabang & koordinat GPS Geofencing)
   - `Shifts` (Jadwal jam kerja, toleransi terlambat, hari kerja)
   - `Employees` (Data karyawan & penempatan cabang/shift)
   - `Attendances` (Log check-in/out, koordinat, jarak meter, link selfie Drive, durasi kerja)
   - `LeaveRequests` (Pengajuan Izin, Cuti, Sakit & status approval)
   - `Settings` (Kebijakan absensi per perusahaan)
2. **1 Folder Google Drive terisolasi** (`AbsensiSaaS_Data/<Nama Perusahaan>/`):
   - `Selfies/YYYY-MM/` — Foto selfie check-in & check-out
   - `Attachments/YYYY-MM/` — Lampiran surat dokter/bukti izin
   - `Exports/` — Arsip otomatis laporan bulanan PDF & CSV

Semua tenant dikelola terpusat oleh **Master Spreadsheet** (`AbsensiSaaS_MasterDB`) yang berisi sheet `Tenants`, `Plans`, `Users`, `Sessions`, dan `BillingLogs`.

## Fitur Utama (MVP)

- **Multi-Tenant Onboarding**: Daftar perusahaan baru langsung dari halaman awal + pilih paket (`FREE`, `PRO`, `ENTERPRISE`), workspace siap pakai otomatis.
- **Absensi GPS Geofencing + Selfie**: Validasi jarak Haversine terhadap koordinat cabang dan kompresi foto kamera langsung ke Google Drive.
- **Manajemen Organisasi**: Kelola Cabang (termasuk tombol ambil GPS lokasi saat ini), Shift kerja, Karyawan, dan kebijakan absensi.
- **Pengajuan Izin, Cuti & Sakit**: Karyawan bisa unggah lampiran bukti; Admin/HR bisa menyetujui atau menolak dengan catatan.
- **Dashboard & Laporan Bulanan**: KPI harian, grafik tren 7 hari, monitor kehadiran harian, rekap bulanan, serta **Export CSV & PDF** langsung ke browser dan Google Drive.
- **Konsol Super Admin & Paket Langganan**: Pantau total tenant, estimasi MRR, kelola paket/harga/kuota, perpanjang masa aktif, atau tangguhkan (suspend) tenant.
- **Automated Daily Trigger**: Cek otomatis tenant expired & pembersihan sesi kedaluwarsa tiap hari pukul 01:00 WIB.
- **Dual Mode**: Web App (`HtmlService` + Tailwind CSS) sekaligus mendukung endpoint JSON REST API via `doPost`.

---

## Cara Setup & Deploy ke Google Apps Script

### 1. Persiapan Lokal
Pastikan Node.js (>= 18) terpasang, lalu jalankan di folder project ini:

```bash
cd absensi-saas-gas
npm install
```

### 2. Login & Buat Project Apps Script dengan `clasp`
Pastikan Google Apps Script API sudah aktif di akun Google Anda: https://script.google.com/home/usersettings

```bash
# Login ke akun Google Anda
npm run clasp:login

# Buat project Web App Google Apps Script baru (otomatis membuat .clasp.json)
npm run clasp:create

# Push seluruh kode dari folder src/ ke Google Apps Script
npm run clasp:push
```

> Jika sudah punya Script ID sendiri, cukup salin `.clasp.json.example` menjadi `.clasp.json` lalu isi `scriptId` Anda, kemudian jalankan `npm run clasp:push`.

### 3. Inisialisasi Master Database (Wajib 1x di Awal)
1. Buka editor Apps Script dengan menjalankan:
   ```bash
   npm run clasp:open
   ```
2. Di editor Apps Script, buka file `Triggers.gs`, pilih fungsi **`setupMasterDatabase`**, lalu klik **Run**.
3. Berikan izin akses (Google Sheets, Google Drive, ScriptApp) saat diminta.
4. Buka **Execution Log** untuk melihat URL Master Spreadsheet dan kredensial Super Admin default:
   - Email: `superadmin@hadirku.saas`
   - Password default: `Admin123!` *(segera ubah setelah login pertama!)*
5. *(Opsional)* Jalankan fungsi **`setupDailyTriggers`** untuk mengaktifkan cron harian.
6. *(Opsional)* Jalankan fungsi **`seedDemoTenant`** jika ingin membuat 1 perusahaan contoh (`admin@contoh.co.id` & `siti@contoh.co.id`, password `Password123!`).

### 4. Deploy sebagai Web App
Di editor Google Apps Script:
1. Klik **Deploy** → **New deployment** → pilih tipe **Web app**.
2. **Execute as**: `Me (akun Anda)`
3. **Who has access**: `Anyone` *(autentikasi ditangani oleh sistem login internal aplikasi)*
4. Klik **Deploy** lalu salin URL `/exec`.

> **Catatan Kamera & GPS**: Buka URL Web App `/exec` secara langsung di browser (Chrome/Safari/Edge mobile maupun desktop) agar izin kamera (`getUserMedia`) dan lokasi (`Geolocation`) berjalan lancar.

---

## Struktur Folder Project

```text
absensi-saas-gas/
├── package.json
├── .clasp.json.example
├── .claspignore
├── src/
│   ├── appsscript.json        # Manifest GAS (V8, Asia/Jakarta, OAuth scopes)
│   ├── Config.js              # Konstanta, skema Master & Tenant Sheet, paket default
│   ├── Utils.js               # Pure helpers (SHA-256, Haversine GPS, telat, CSV, tanggal)
│   ├── DriveService.js        # Folder per tenant, upload selfie, lampiran & export
│   ├── Database.js            # Layer Sheets CRUD + LockService + Auto-provisioning
│   ├── AuthService.js         # Onboarding tenant, login, sesi cache, RBAC
│   ├── TenantService.js       # Super Admin: tenant, paket, billing & statistik SaaS
│   ├── OrgService.js          # Cabang, Shift, Karyawan & validasi kuota paket
│   ├── AttendanceService.js   # Check-in/out, Geofence, Riwayat & Monitor Harian
│   ├── LeaveService.js        # Pengajuan & Approval Izin/Cuti/Sakit
│   ├── ReportService.js       # Dashboard KPI, Rekap Bulanan, Export CSV & PDF
│   ├── Triggers.js            # setupMasterDatabase, setupDailyTriggers, seedDemoTenant
│   ├── Code.js                # doGet, doPost, include, unified apiRequest router
│   ├── Index.html             # Shell Web App (Tailwind CSS)
│   ├── Styles.html            # Custom styling
│   ├── ClientApp.html         # SPA router, Auth UI & google.script.run bridge
│   ├── ViewEmployee.html      # Halaman Karyawan (Absensi GPS+Selfie, Riwayat, Izin)
│   ├── ViewAdmin.html         # Halaman Admin/HR (Dashboard, Monitor, CRUD, Laporan)
│   └── ViewSuperAdmin.html    # Halaman Super Admin (Platform KPI, Tenant, Paket)
└── tests/
    └── utils.test.js          # Unit test Node.js (node --test)
```

## Menjalankan Unit Test Lokal

```bash
npm test
```
