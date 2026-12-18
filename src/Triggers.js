/**
 * Setup entrypoints and automated background triggers (run directly from Apps Script Editor).
 */

/**
 * 1. Run this ONCE after pushing the project to Google Apps Script.
 * Creates the Master Spreadsheet, default SaaS Plans, and default Super Admin account.
 */
function setupMasterDatabase() {
  const result = DB.setupMasterDatabase();
  Logger.log('Master Database siap!');
  Logger.log('Spreadsheet ID: ' + result.spreadsheetId);
  Logger.log('Spreadsheet URL: ' + result.spreadsheetUrl);
  if (result.createdSuperAdmin) {
    Logger.log('Super Admin Email: ' + result.createdSuperAdmin.email);
    Logger.log('Super Admin Password: ' + result.createdSuperAdmin.defaultPassword);
    Logger.log('PENTING: Segera ganti password Super Admin setelah login pertama!');
  }
  return result;
}

/**
 * 2. Install daily maintenance trigger (runs every day at 01:00 WIB).
 */
function setupDailyTriggers() {
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach((t) => {
    if (t.getHandlerFunction() === 'runDailyMaintenance') {
      ScriptApp.deleteTrigger(t);
    }
  });

  ScriptApp.newTrigger('runDailyMaintenance')
    .timeBased()
    .everyDays(1)
    .atHour(1)
    .create();

  Logger.log('Daily maintenance trigger berhasil dipasang.');
}

/**
 * Daily cron job:
 * - Marks active/trial tenants whose expires_at has passed as "expired".
 * - Removes expired session tokens from Master Sessions sheet.
 */
function runDailyMaintenance() {
  DB.withLock(() => {
    const master = DB.getMasterSpreadsheet();
    const nowMs = Date.now();

    // 1. Check expired tenants
    const tenants = DB.getAll(master, CONFIG.MASTER_SHEETS.TENANTS);
    tenants.forEach((t) => {
      if (
        (t.status === CONFIG.TENANT_STATUS.ACTIVE ||
          t.status === CONFIG.TENANT_STATUS.TRIAL) &&
        t.expires_at
      ) {
        const expMs = new Date(t.expires_at).getTime();
        if (!Number.isNaN(expMs) && expMs < nowMs) {
          DB.updateByField(master, CONFIG.MASTER_SHEETS.TENANTS, 'tenant_id', t.tenant_id, {
            status: CONFIG.TENANT_STATUS.EXPIRED,
            updated_at: Utils.nowIso(),
          });
        }
      }
    });

    // 2. Cleanup expired sessions (delete bottom-up)
    const sheet = master.getSheetByName(CONFIG.MASTER_SHEETS.SESSIONS);
    if (sheet && sheet.getLastRow() > 1) {
      const values = sheet.getDataRange().getValues();
      const headers = values[0];
      const expIdx = headers.indexOf('expires_at');
      if (expIdx !== -1) {
        for (let r = values.length - 1; r >= 1; r -= 1) {
          const expMs = new Date(values[r][expIdx]).getTime();
          if (!Number.isNaN(expMs) && expMs < nowMs) {
            sheet.deleteRow(r + 1);
          }
        }
      }
    }
  });
}

/**
 * Optional helper: seed a demo tenant with sample employee for quick testing.
 */
function seedDemoTenant() {
  setupMasterDatabase();
  const res = AuthSvc.registerTenant({
    company_name: 'PT Contoh Nusantara',
    full_name: 'Budi Santoso',
    email: 'admin@contoh.co.id',
    password: 'Password123!',
    plan_code: 'PRO',
  });

  const ctx = AuthSvc.requireAuth(res.token, [CONFIG.ROLES.TENANT_ADMIN]);
  OrgSvc.createEmployee(ctx, {
    full_name: 'Siti Rahmawati',
    email: 'siti@contoh.co.id',
    password: 'Password123!',
    department: 'Operasional',
    position: 'Staff Operasional',
    role: CONFIG.ROLES.EMPLOYEE,
  });

  Logger.log('Demo Tenant siap!');
  Logger.log('Tenant Admin: admin@contoh.co.id / Password123!');
  Logger.log('Karyawan: siti@contoh.co.id / Password123!');
}
