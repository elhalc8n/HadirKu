/**
 * Organization Management Service (Branches, Shifts, Employees, Tenant Settings)
 * with SaaS quota enforcement.
 */
const OrgSvc = {
  // =========================
  // BRANCHES / LOCATIONS
  // =========================
  listBranches(ctx) {
    return DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.BRANCHES).map((b) => ({
      branch_id: b.branch_id,
      name: b.name,
      address: b.address || '',
      latitude: Number(b.latitude),
      longitude: Number(b.longitude),
      radius_meters: Number(b.radius_meters) || 100,
      is_active: Utils.toBool(b.is_active),
      created_at: b.created_at,
    }));
  },

  saveBranch(ctx, payload) {
    const name = String(payload.name || '').trim();
    const lat = Number(payload.latitude);
    const lng = Number(payload.longitude);
    const radius = Math.max(10, Number(payload.radius_meters) || 100);

    if (!name) throw new Error('Nama cabang wajib diisi.');
    if (Number.isNaN(lat) || Number.isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      throw new Error('Koordinat latitude/longitude tidak valid.');
    }

    return DB.withLock(() => {
      const branches = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.BRANCHES);
      const branchId = String(payload.branch_id || '').trim();

      if (branchId) {
        const existing = branches.find((b) => b.branch_id === branchId);
        if (!existing) throw new Error('Cabang tidak ditemukan.');
        return DB.updateByField(
          ctx.tenantSs,
          CONFIG.TENANT_SHEETS.BRANCHES,
          'branch_id',
          branchId,
          {
            name: name,
            address: String(payload.address || '').trim(),
            latitude: lat,
            longitude: lng,
            radius_meters: radius,
            is_active:
              payload.is_active !== undefined ? Utils.toBool(payload.is_active) : true,
          }
        );
      }

      // Enforce SaaS branch quota
      const activeCount = branches.filter((b) => Utils.toBool(b.is_active)).length;
      const maxBranches = Number(ctx.tenant.max_branches) || 1;
      if (activeCount >= maxBranches) {
        throw new Error(
          `Kuota cabang paket Anda (${maxBranches} cabang) sudah penuh. Silakan upgrade paket.`
        );
      }

      const record = {
        branch_id: Utils.generateId('BRN'),
        name: name,
        address: String(payload.address || '').trim(),
        latitude: lat,
        longitude: lng,
        radius_meters: radius,
        is_active: true,
        created_at: Utils.nowIso(),
      };
      return DB.insert(ctx.tenantSs, CONFIG.TENANT_SHEETS.BRANCHES, record);
    });
  },

  deleteBranch(ctx, branchId) {
    if (!branchId) throw new Error('branch_id wajib diisi.');
    return DB.withLock(() => {
      const branches = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.BRANCHES);
      if (branches.length <= 1) {
        throw new Error('Minimal harus ada 1 cabang aktif.');
      }
      const ok = DB.deleteByField(
        ctx.tenantSs,
        CONFIG.TENANT_SHEETS.BRANCHES,
        'branch_id',
        branchId
      );
      if (!ok) throw new Error('Cabang tidak ditemukan.');
      return { deleted: true };
    });
  },

  // =========================
  // SHIFTS / SCHEDULES
  // =========================
  listShifts(ctx) {
    return DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.SHIFTS).map((s) => ({
      shift_id: s.shift_id,
      name: s.name,
      start_time: String(s.start_time || '09:00').substring(0, 5),
      end_time: String(s.end_time || '17:00').substring(0, 5),
      late_tolerance_min: Number(s.late_tolerance_min) || 0,
      work_days: String(s.work_days || '1,2,3,4,5'),
      is_active: Utils.toBool(s.is_active),
      created_at: s.created_at,
    }));
  },

  saveShift(ctx, payload) {
    const name = String(payload.name || '').trim();
    const startTime = String(payload.start_time || '').trim();
    const endTime = String(payload.end_time || '').trim();
    const tolerance = Math.max(0, Number(payload.late_tolerance_min) || 0);
    const workDays = String(payload.work_days || '1,2,3,4,5').trim();

    if (!name) throw new Error('Nama shift wajib diisi.');
    if (Utils.timeToMinutes(startTime) === null || Utils.timeToMinutes(endTime) === null) {
      throw new Error('Format jam masuk/pulang harus HH:mm (contoh: 08:00).');
    }

    return DB.withLock(() => {
      const shiftId = String(payload.shift_id || '').trim();
      if (shiftId) {
        const updated = DB.updateByField(
          ctx.tenantSs,
          CONFIG.TENANT_SHEETS.SHIFTS,
          'shift_id',
          shiftId,
          {
            name: name,
            start_time: startTime,
            end_time: endTime,
            late_tolerance_min: tolerance,
            work_days: workDays,
            is_active:
              payload.is_active !== undefined ? Utils.toBool(payload.is_active) : true,
          }
        );
        if (!updated) throw new Error('Shift tidak ditemukan.');
        return updated;
      }

      const record = {
        shift_id: Utils.generateId('SHF'),
        name: name,
        start_time: startTime,
        end_time: endTime,
        late_tolerance_min: tolerance,
        work_days: workDays,
        is_active: true,
        created_at: Utils.nowIso(),
      };
      return DB.insert(ctx.tenantSs, CONFIG.TENANT_SHEETS.SHIFTS, record);
    });
  },

  deleteShift(ctx, shiftId) {
    if (!shiftId) throw new Error('shift_id wajib diisi.');
    return DB.withLock(() => {
      const shifts = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.SHIFTS);
      if (shifts.length <= 1) {
        throw new Error('Minimal harus ada 1 shift.');
      }
      const ok = DB.deleteByField(
        ctx.tenantSs,
        CONFIG.TENANT_SHEETS.SHIFTS,
        'shift_id',
        shiftId
      );
      if (!ok) throw new Error('Shift tidak ditemukan.');
      return { deleted: true };
    });
  },

  // =========================
  // EMPLOYEES
  // =========================
  listEmployees(ctx) {
    const employees = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.EMPLOYEES);
    const branches = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.BRANCHES);
    const shifts = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.SHIFTS);
    const master = DB.getMasterSpreadsheet();
    const users = DB.findWhere(
      master,
      CONFIG.MASTER_SHEETS.USERS,
      (u) => u.tenant_id === ctx.tenant.tenant_id
    );

    const branchMap = {};
    branches.forEach((b) => {
      branchMap[b.branch_id] = b.name;
    });
    const shiftMap = {};
    shifts.forEach((s) => {
      shiftMap[s.shift_id] = `${s.name} (${s.start_time}-${s.end_time})`;
    });
    const roleMap = {};
    users.forEach((u) => {
      roleMap[u.user_id] = u.role;
    });

    return employees.map((e) => ({
      employee_id: e.employee_id,
      employee_code: e.employee_code,
      user_id: e.user_id,
      full_name: e.full_name,
      email: e.email,
      phone: e.phone || '',
      department: e.department || '',
      position: e.position || '',
      branch_id: e.branch_id || '',
      branch_name: branchMap[e.branch_id] || '-',
      shift_id: e.shift_id || '',
      shift_name: shiftMap[e.shift_id] || '-',
      role: roleMap[e.user_id] || CONFIG.ROLES.EMPLOYEE,
      status: e.status || 'active',
      joined_at: e.joined_at || '',
    }));
  },

  createEmployee(ctx, payload) {
    const fullName = String(payload.full_name || '').trim();
    const email = String(payload.email || '').trim().toLowerCase();
    const password = String(payload.password || 'Karyawan123!');
    const role = payload.role === CONFIG.ROLES.HR ? CONFIG.ROLES.HR : CONFIG.ROLES.EMPLOYEE;

    if (!fullName) throw new Error('Nama karyawan wajib diisi.');
    if (!Utils.isValidEmail(email)) throw new Error('Format email karyawan tidak valid.');
    if (password.length < 6) throw new Error('Password minimal 6 karakter.');

    return DB.withLock(() => {
      const employees = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.EMPLOYEES);
      const activeEmployees = employees.filter((e) => e.status === 'active').length;
      const maxEmp = Number(ctx.tenant.max_employees) || 10;

      if (activeEmployees >= maxEmp) {
        throw new Error(
          `Kuota karyawan paket Anda (${maxEmp} karyawan) sudah tercapai. Silakan upgrade paket.`
        );
      }

      const master = DB.getMasterSpreadsheet();
      const existingUser = DB.findOne(master, CONFIG.MASTER_SHEETS.USERS, 'email', email);
      if (existingUser) {
        throw new Error('Email sudah digunakan oleh akun lain.');
      }

      const branches = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.BRANCHES);
      const shifts = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.SHIFTS);
      const branchId = payload.branch_id || (branches[0] ? branches[0].branch_id : '');
      const shiftId = payload.shift_id || (shifts[0] ? shifts[0].shift_id : '');

      const now = Utils.nowIso();
      const userId = Utils.generateId('USR');
      const employeeId = Utils.generateId('EMP');
      const nextNum = String(employees.length + 1).padStart(3, '0');
      const employeeCode = String(payload.employee_code || `EMP-${nextNum}`).trim();

      const salt = Utils.generateToken().substring(0, 24);
      const passwordHash = Utils.hashPassword(password, salt, DB.getAppSecret());

      DB.insert(master, CONFIG.MASTER_SHEETS.USERS, {
        user_id: userId,
        email: email,
        password_hash: passwordHash,
        salt: salt,
        full_name: fullName,
        role: role,
        tenant_id: ctx.tenant.tenant_id,
        employee_id: employeeId,
        is_active: true,
        last_login: '',
        created_at: now,
      });

      const empRecord = {
        employee_id: employeeId,
        employee_code: employeeCode,
        user_id: userId,
        full_name: fullName,
        email: email,
        phone: String(payload.phone || '').trim(),
        department: String(payload.department || '').trim(),
        position: String(payload.position || '').trim(),
        branch_id: branchId,
        shift_id: shiftId,
        status: 'active',
        joined_at: payload.joined_at || Utils.formatDate(new Date()),
        created_at: now,
      };
      DB.insert(ctx.tenantSs, CONFIG.TENANT_SHEETS.EMPLOYEES, empRecord);

      return empRecord;
    });
  },

  updateEmployee(ctx, payload) {
    const employeeId = String(payload.employee_id || '').trim();
    if (!employeeId) throw new Error('employee_id wajib diisi.');

    return DB.withLock(() => {
      const existing = DB.findOne(
        ctx.tenantSs,
        CONFIG.TENANT_SHEETS.EMPLOYEES,
        'employee_id',
        employeeId
      );
      if (!existing) throw new Error('Karyawan tidak ditemukan.');

      const updates = {};
      if (payload.full_name !== undefined) updates.full_name = String(payload.full_name).trim();
      if (payload.employee_code !== undefined)
        updates.employee_code = String(payload.employee_code).trim();
      if (payload.phone !== undefined) updates.phone = String(payload.phone).trim();
      if (payload.department !== undefined) updates.department = String(payload.department).trim();
      if (payload.position !== undefined) updates.position = String(payload.position).trim();
      if (payload.branch_id !== undefined) updates.branch_id = String(payload.branch_id).trim();
      if (payload.shift_id !== undefined) updates.shift_id = String(payload.shift_id).trim();

      if (payload.status !== undefined) {
        const newStatus = payload.status === 'inactive' ? 'inactive' : 'active';
        if (newStatus === 'active' && existing.status !== 'active') {
          const activeCount = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.EMPLOYEES).filter(
            (e) => e.status === 'active'
          ).length;
          if (activeCount >= Number(ctx.tenant.max_employees)) {
            throw new Error('Kuota karyawan aktif sudah penuh.');
          }
        }
        updates.status = newStatus;
      }

      const updatedEmp = DB.updateByField(
        ctx.tenantSs,
        CONFIG.TENANT_SHEETS.EMPLOYEES,
        'employee_id',
        employeeId,
        updates
      );

      // Sync changes to Master Users
      const master = DB.getMasterSpreadsheet();
      const userUpdates = {};
      if (updates.full_name) userUpdates.full_name = updates.full_name;
      if (updates.status) userUpdates.is_active = updates.status === 'active';
      if (
        payload.role &&
        existing.user_id !== ctx.user.user_id &&
        [CONFIG.ROLES.HR, CONFIG.ROLES.EMPLOYEE].indexOf(payload.role) !== -1
      ) {
        userUpdates.role = payload.role;
      }
      if (payload.new_password && String(payload.new_password).length >= 6) {
        const newSalt = Utils.generateToken().substring(0, 24);
        userUpdates.salt = newSalt;
        userUpdates.password_hash = Utils.hashPassword(
          String(payload.new_password),
          newSalt,
          DB.getAppSecret()
        );
      }

      if (Object.keys(userUpdates).length > 0 && existing.user_id) {
        DB.updateByField(
          master,
          CONFIG.MASTER_SHEETS.USERS,
          'user_id',
          existing.user_id,
          userUpdates
        );
      }

      return updatedEmp;
    });
  },

  // =========================
  // TENANT SETTINGS
  // =========================
  getSettings(ctx) {
    return DB.getTenantSettings(ctx.tenantSs);
  },

  updateSettings(ctx, payload) {
    return DB.withLock(() => {
      if (payload.require_selfie !== undefined) {
        DB.setTenantSetting(ctx.tenantSs, 'require_selfie', Utils.toBool(payload.require_selfie));
      }
      if (payload.require_geofence !== undefined) {
        DB.setTenantSetting(
          ctx.tenantSs,
          'require_geofence',
          Utils.toBool(payload.require_geofence)
        );
      }
      if (payload.allow_any_branch !== undefined) {
        DB.setTenantSetting(
          ctx.tenantSs,
          'allow_any_branch',
          Utils.toBool(payload.allow_any_branch)
        );
      }
      if (payload.timezone) {
        DB.setTenantSetting(ctx.tenantSs, 'timezone', String(payload.timezone).trim());
      }
      return DB.getTenantSettings(ctx.tenantSs);
    });
  },
};
