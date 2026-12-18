/**
 * Multi-tenant Google Sheets Database Abstraction Layer.
 * Architecture: 1 Master Spreadsheet + 1 dedicated Spreadsheet per Tenant.
 */
const DB = {
  _masterSsCache: null,
  _tenantSsCache: {},

  /**
   * Execute a write callback safely under Google Apps Script LockService.
   */
  withLock(fn, timeoutMs) {
    const lock = LockService.getScriptLock();
    const acquired = lock.tryLock(timeoutMs || 15000);
    if (!acquired) {
      throw new Error('Server sedang sibuk memproses permintaan lain. Silakan coba lagi.');
    }
    try {
      return fn();
    } finally {
      lock.releaseLock();
    }
  },

  /**
   * Get app secret pepper stored in ScriptProperties (auto-generated on first use).
   */
  getAppSecret() {
    const props = PropertiesService.getScriptProperties();
    let secret = props.getProperty(CONFIG.PROP_KEYS.APP_SECRET);
    if (!secret) {
      secret = Utils.generateToken();
      props.setProperty(CONFIG.PROP_KEYS.APP_SECRET, secret);
    }
    return secret;
  },

  /**
   * Open or initialize the Master Spreadsheet.
   */
  getMasterSpreadsheet() {
    if (DB._masterSsCache) return DB._masterSsCache;
    const props = PropertiesService.getScriptProperties();
    const masterId = props.getProperty(CONFIG.PROP_KEYS.MASTER_SPREADSHEET_ID);
    if (masterId) {
      DB._masterSsCache = SpreadsheetApp.openById(masterId);
      return DB._masterSsCache;
    }
    return DB.setupMasterDatabase().spreadsheet;
  },

  /**
   * Provision Master Spreadsheet, sheets, schemas, default plans, and default Super Admin.
   */
  setupMasterDatabase(superAdminEmail, superAdminPassword) {
    return DB.withLock(() => {
      const props = PropertiesService.getScriptProperties();
      let masterId = props.getProperty(CONFIG.PROP_KEYS.MASTER_SPREADSHEET_ID);
      let ss;

      if (masterId) {
        try {
          ss = SpreadsheetApp.openById(masterId);
        } catch (e) {
          masterId = null;
        }
      }

      if (!masterId) {
        const rootFolder = DriveSvc.getRootFolder();
        ss = SpreadsheetApp.create(CONFIG.MASTER_SPREADSHEET_NAME);
        ss.setSpreadsheetTimeZone(CONFIG.TIMEZONE);
        DriveSvc.moveFileToFolder(ss.getId(), rootFolder);
        props.setProperty(CONFIG.PROP_KEYS.MASTER_SPREADSHEET_ID, ss.getId());
      }

      DB._masterSsCache = ss;
      DB._ensureSchemas(ss, CONFIG.MASTER_SCHEMAS);

      // Seed default plans if empty
      const existingPlans = DB.getAll(ss, CONFIG.MASTER_SHEETS.PLANS);
      if (existingPlans.length === 0) {
        CONFIG.DEFAULT_PLANS.forEach((plan) => {
          DB.insert(ss, CONFIG.MASTER_SHEETS.PLANS, plan);
        });
      }

      // Seed default Super Admin if no super_admin exists
      const users = DB.getAll(ss, CONFIG.MASTER_SHEETS.USERS);
      const hasSuperAdmin = users.some((u) => u.role === CONFIG.ROLES.SUPER_ADMIN);
      let createdSuperAdmin = null;
      if (!hasSuperAdmin) {
        const email = (superAdminEmail || 'superadmin@hadirku.saas').toLowerCase();
        const password = superAdminPassword || 'Admin123!';
        const salt = Utils.generateToken().substring(0, 24);
        const hash = Utils.hashPassword(password, salt, DB.getAppSecret());
        createdSuperAdmin = {
          user_id: Utils.generateId('USR'),
          email: email,
          password_hash: hash,
          salt: salt,
          full_name: 'Super Administrator',
          role: CONFIG.ROLES.SUPER_ADMIN,
          tenant_id: '',
          employee_id: '',
          is_active: true,
          last_login: '',
          created_at: Utils.nowIso(),
        };
        DB.insert(ss, CONFIG.MASTER_SHEETS.USERS, createdSuperAdmin);
      }

      return {
        spreadsheet: ss,
        spreadsheetId: ss.getId(),
        spreadsheetUrl: ss.getUrl(),
        createdSuperAdmin: createdSuperAdmin
          ? { email: createdSuperAdmin.email, defaultPassword: superAdminPassword || 'Admin123!' }
          : null,
      };
    });
  },

  /**
   * Create a new isolated Spreadsheet + Drive folder for a Tenant and seed defaults.
   */
  provisionTenantDatabase(tenantId, companyName) {
    const tenantFolder = DriveSvc.createTenantFolder(tenantId, companyName);
    const ss = SpreadsheetApp.create(`DB - ${companyName} (${tenantId})`);
    ss.setSpreadsheetTimeZone(CONFIG.TIMEZONE);
    DriveSvc.moveFileToFolder(ss.getId(), tenantFolder);
    DB._ensureSchemas(ss, CONFIG.TENANT_SCHEMAS);

    const now = Utils.nowIso();

    // Default Head Office branch (Jakarta center coordinates as placeholder)
    const defaultBranchId = Utils.generateId('BRN');
    DB.insert(ss, CONFIG.TENANT_SHEETS.BRANCHES, {
      branch_id: defaultBranchId,
      name: 'Kantor Pusat',
      address: 'Alamat Kantor Pusat (ubah di menu Cabang)',
      latitude: -6.2088,
      longitude: 106.8456,
      radius_meters: 150,
      is_active: true,
      created_at: now,
    });

    // Default Regular Shift (09:00 - 17:00, tolerance 15 min)
    const defaultShiftId = Utils.generateId('SHF');
    DB.insert(ss, CONFIG.TENANT_SHEETS.SHIFTS, {
      shift_id: defaultShiftId,
      name: 'Shift Reguler',
      start_time: '09:00',
      end_time: '17:00',
      late_tolerance_min: 15,
      work_days: '1,2,3,4,5',
      is_active: true,
      created_at: now,
    });

    // Default Tenant Settings
    const defaultSettings = [
      { key: 'require_selfie', value: 'true', updated_at: now },
      { key: 'require_geofence', value: 'true', updated_at: now },
      { key: 'allow_any_branch', value: 'false', updated_at: now },
      { key: 'timezone', value: CONFIG.TIMEZONE, updated_at: now },
    ];
    defaultSettings.forEach((s) => DB.insert(ss, CONFIG.TENANT_SHEETS.SETTINGS, s));

    DB._tenantSsCache[tenantId] = ss;

    return {
      spreadsheetId: ss.getId(),
      spreadsheetUrl: ss.getUrl(),
      driveFolderId: tenantFolder.getId(),
      defaultBranchId: defaultBranchId,
      defaultShiftId: defaultShiftId,
    };
  },

  /**
   * Open a Tenant's Spreadsheet by tenantId (looks up spreadsheet_id in Master Tenants).
   */
  getTenantSpreadsheet(tenantId) {
    if (!tenantId) throw new Error('tenant_id wajib diisi.');
    if (DB._tenantSsCache[tenantId]) {
      return DB._tenantSsCache[tenantId];
    }
    const master = DB.getMasterSpreadsheet();
    const tenant = DB.findOne(master, CONFIG.MASTER_SHEETS.TENANTS, 'tenant_id', tenantId);
    if (!tenant || !tenant.spreadsheet_id) {
      throw new Error('Database perusahaan (tenant) tidak ditemukan.');
    }
    const ss = SpreadsheetApp.openById(tenant.spreadsheet_id);
    DB._tenantSsCache[tenantId] = ss;
    return ss;
  },

  /**
   * Ensure all schema sheets and header columns exist in a Spreadsheet.
   */
  _ensureSchemas(ss, schemasMap) {
    const names = Object.keys(schemasMap);
    names.forEach((sheetName) => {
      const headers = schemasMap[sheetName];
      let sheet = ss.getSheetByName(sheetName);
      if (!sheet) {
        sheet = ss.insertSheet(sheetName);
      }
      const lastCol = sheet.getLastColumn();
      if (sheet.getLastRow() === 0 || lastCol === 0) {
        sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
        sheet.setFrozenRows(1);
        sheet
          .getRange(1, 1, 1, headers.length)
          .setFontWeight('bold')
          .setBackground('#EEF2FF');
      }
    });

    // Remove default empty "Sheet1" if schemas were created
    const defaultSheet = ss.getSheetByName('Sheet1');
    if (defaultSheet && ss.getSheets().length > 1 && defaultSheet.getLastRow() === 0) {
      ss.deleteSheet(defaultSheet);
    }
  },

  /**
   * Read all rows of a sheet as an array of plain objects.
   */
  getAll(ss, sheetName) {
    const sheet = ss.getSheetByName(sheetName);
    if (!sheet) throw new Error(`Sheet tidak ditemukan: ${sheetName}`);
    const lastRow = sheet.getLastRow();
    const lastCol = sheet.getLastColumn();
    if (lastRow <= 1 || lastCol === 0) return [];

    const values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
    const headers = values[0].map((h) => String(h).trim());
    const result = [];

    for (let r = 1; r < values.length; r += 1) {
      const row = values[r];
      const obj = { _rowNumber: r + 1 };
      let hasData = false;
      for (let c = 0; c < headers.length; c += 1) {
        const key = headers[c];
        if (!key) continue;
        const val = Utils.normalizeCell(row[c]);
        if (val !== '' && val !== null && val !== undefined) hasData = true;
        obj[key] = val;
      }
      if (hasData) result.push(obj);
    }
    return result;
  },

  /**
   * Find first matching row by field value.
   */
  findOne(ss, sheetName, field, value) {
    const rows = DB.getAll(ss, sheetName);
    return rows.find((r) => String(r[field]) === String(value)) || null;
  },

  /**
   * Find all matching rows using predicate function.
   */
  findWhere(ss, sheetName, predicate) {
    return DB.getAll(ss, sheetName).filter(predicate);
  },

  /**
   * Insert a new row object aligned to the sheet's header order.
   */
  insert(ss, sheetName, record) {
    const sheet = ss.getSheetByName(sheetName);
    if (!sheet) throw new Error(`Sheet tidak ditemukan: ${sheetName}`);
    const headers = sheet
      .getRange(1, 1, 1, sheet.getLastColumn())
      .getValues()[0]
      .map((h) => String(h).trim());
    const rowValues = headers.map((h) => {
      const v = record[h];
      return v === undefined || v === null ? '' : v;
    });
    sheet.appendRow(rowValues);
    return record;
  },

  /**
   * Update a row by matching keyField === keyValue with partial updates.
   */
  updateByField(ss, sheetName, keyField, keyValue, updates) {
    const sheet = ss.getSheetByName(sheetName);
    if (!sheet) throw new Error(`Sheet tidak ditemukan: ${sheetName}`);
    const lastRow = sheet.getLastRow();
    const lastCol = sheet.getLastColumn();
    if (lastRow <= 1) return null;

    const values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
    const headers = values[0].map((h) => String(h).trim());
    const keyIdx = headers.indexOf(keyField);
    if (keyIdx === -1) throw new Error(`Kolom ${keyField} tidak ada di ${sheetName}`);

    for (let r = 1; r < values.length; r += 1) {
      if (String(values[r][keyIdx]) === String(keyValue)) {
        const updatedRow = headers.map((h, idx) => {
          if (Object.prototype.hasOwnProperty.call(updates, h)) {
            return updates[h] === undefined || updates[h] === null ? '' : updates[h];
          }
          return values[r][idx];
        });
        sheet.getRange(r + 1, 1, 1, headers.length).setValues([updatedRow]);
        const merged = {};
        headers.forEach((h, idx) => {
          merged[h] = Utils.normalizeCell(updatedRow[idx]);
        });
        return merged;
      }
    }
    return null;
  },

  /**
   * Delete a row by matching keyField === keyValue.
   */
  deleteByField(ss, sheetName, keyField, keyValue) {
    const sheet = ss.getSheetByName(sheetName);
    if (!sheet) throw new Error(`Sheet tidak ditemukan: ${sheetName}`);
    const lastRow = sheet.getLastRow();
    const lastCol = sheet.getLastColumn();
    if (lastRow <= 1) return false;

    const values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
    const headers = values[0].map((h) => String(h).trim());
    const keyIdx = headers.indexOf(keyField);
    if (keyIdx === -1) return false;

    for (let r = values.length - 1; r >= 1; r -= 1) {
      if (String(values[r][keyIdx]) === String(keyValue)) {
        sheet.deleteRow(r + 1);
        return true;
      }
    }
    return false;
  },

  /**
   * Read tenant Settings sheet as key-value map.
   */
  getTenantSettings(tenantSs) {
    const rows = DB.getAll(tenantSs, CONFIG.TENANT_SHEETS.SETTINGS);
    const map = {};
    rows.forEach((r) => {
      map[r.key] = r.value;
    });
    return {
      require_selfie: Utils.toBool(map.require_selfie !== undefined ? map.require_selfie : true),
      require_geofence: Utils.toBool(
        map.require_geofence !== undefined ? map.require_geofence : true
      ),
      allow_any_branch: Utils.toBool(map.allow_any_branch),
      timezone: map.timezone || CONFIG.TIMEZONE,
    };
  },

  /**
   * Upsert a key-value pair in tenant Settings sheet.
   */
  setTenantSetting(tenantSs, key, value) {
    const existing = DB.findOne(tenantSs, CONFIG.TENANT_SHEETS.SETTINGS, 'key', key);
    const now = Utils.nowIso();
    if (existing) {
      DB.updateByField(tenantSs, CONFIG.TENANT_SHEETS.SETTINGS, 'key', key, {
        value: String(value),
        updated_at: now,
      });
    } else {
      DB.insert(tenantSs, CONFIG.TENANT_SHEETS.SETTINGS, {
        key: key,
        value: String(value),
        updated_at: now,
      });
    }
  },
};
