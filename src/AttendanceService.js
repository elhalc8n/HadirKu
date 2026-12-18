/**
 * Attendance Service: GPS Geofencing, Selfie Upload to Google Drive,
 * Check-in / Check-out, Shift Lateness Calculation, and Live Monitoring.
 */
const AttendanceSvc = {
  /**
   * Get logged-in employee's today attendance status, branch geofence, shift, and settings.
   */
  getTodayStatus(ctx) {
    const employee = AttendanceSvc._getEmployeeProfile(ctx);
    const settings = DB.getTenantSettings(ctx.tenantSs);
    const tz = settings.timezone || CONFIG.TIMEZONE;
    const today = Utils.formatDate(new Date(), tz);

    const branches = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.BRANCHES);
    const shifts = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.SHIFTS);

    const branch =
      branches.find((b) => b.branch_id === employee.branch_id) || branches[0] || null;
    const shift = shifts.find((s) => s.shift_id === employee.shift_id) || shifts[0] || null;

    const todayRecord =
      DB.findWhere(
        ctx.tenantSs,
        CONFIG.TENANT_SHEETS.ATTENDANCES,
        (a) => a.employee_id === employee.employee_id && String(a.date).substring(0, 10) === today
      )[0] || null;

    return {
      today: today,
      server_time: Utils.formatTime(new Date(), tz),
      timezone: tz,
      employee: {
        employee_id: employee.employee_id,
        employee_code: employee.employee_code,
        full_name: employee.full_name,
        department: employee.department,
        position: employee.position,
      },
      branch: branch
        ? {
            branch_id: branch.branch_id,
            name: branch.name,
            address: branch.address,
            latitude: Number(branch.latitude),
            longitude: Number(branch.longitude),
            radius_meters: Number(branch.radius_meters) || 100,
          }
        : null,
      shift: shift
        ? {
            shift_id: shift.shift_id,
            name: shift.name,
            start_time: String(shift.start_time).substring(0, 5),
            end_time: String(shift.end_time).substring(0, 5),
            late_tolerance_min: Number(shift.late_tolerance_min) || 0,
          }
        : null,
      settings: {
        require_selfie:
          settings.require_selfie && (!ctx.plan || Utils.toBool(ctx.plan.allow_selfie)),
        require_geofence:
          settings.require_geofence && (!ctx.plan || Utils.toBool(ctx.plan.allow_geofence)),
        allow_any_branch: settings.allow_any_branch,
      },
      attendance: todayRecord,
    };
  },

  /**
   * Perform employee Check-in with Geofence validation & optional Selfie upload.
   */
  checkIn(ctx, payload) {
    return DB.withLock(() => {
      const employee = AttendanceSvc._getEmployeeProfile(ctx);
      const settings = DB.getTenantSettings(ctx.tenantSs);
      const tz = settings.timezone || CONFIG.TIMEZONE;
      const now = new Date();
      const today = Utils.formatDate(now, tz);
      const nowTime = Utils.formatTime(now, tz);

      // Prevent duplicate check-in
      const existing = DB.findWhere(
        ctx.tenantSs,
        CONFIG.TENANT_SHEETS.ATTENDANCES,
        (a) => a.employee_id === employee.employee_id && String(a.date).substring(0, 10) === today
      )[0];
      if (existing) {
        throw new Error(`Anda sudah melakukan absen masuk hari ini pada pukul ${existing.check_in_time}.`);
      }

      const requireGeofence =
        settings.require_geofence && (!ctx.plan || Utils.toBool(ctx.plan.allow_geofence));
      const requireSelfie =
        settings.require_selfie && (!ctx.plan || Utils.toBool(ctx.plan.allow_selfie));

      // Validate Geofence
      const geo = AttendanceSvc._validateGeofence(
        ctx.tenantSs,
        employee,
        payload.latitude,
        payload.longitude,
        requireGeofence,
        settings.allow_any_branch
      );

      // Validate & Upload Selfie
      if (requireSelfie && !payload.selfie_base64) {
        throw new Error('Foto selfie wajib diambil untuk melakukan absen masuk.');
      }
      let selfieUrl = '';
      if (payload.selfie_base64) {
        selfieUrl = DriveSvc.saveSelfie(
          ctx.tenant.drive_folder_id,
          employee.employee_code || employee.employee_id,
          'IN',
          payload.selfie_base64
        );
      }

      // Evaluate Lateness
      const shifts = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.SHIFTS);
      const shift = shifts.find((s) => s.shift_id === employee.shift_id) || shifts[0] || null;
      const lateness = shift
        ? Utils.evaluateLateness(nowTime, shift.start_time, shift.late_tolerance_min)
        : { status: 'on_time', lateMinutes: 0 };

      const record = {
        attendance_id: Utils.generateId('ATT'),
        employee_id: employee.employee_id,
        employee_name: employee.full_name,
        date: today,
        shift_id: shift ? shift.shift_id : '',
        branch_id: geo.branch ? geo.branch.branch_id : employee.branch_id || '',
        check_in_time: nowTime,
        check_in_lat: payload.latitude !== undefined ? Number(payload.latitude) : '',
        check_in_lng: payload.longitude !== undefined ? Number(payload.longitude) : '',
        check_in_distance_m: geo.distanceMeters !== null ? geo.distanceMeters : '',
        check_in_selfie_url: selfieUrl,
        check_in_status: lateness.status,
        late_minutes: lateness.lateMinutes,
        check_out_time: '',
        check_out_lat: '',
        check_out_lng: '',
        check_out_distance_m: '',
        check_out_selfie_url: '',
        work_duration_min: 0,
        notes: String(payload.notes || '').trim(),
        created_at: Utils.nowIso(),
      };

      DB.insert(ctx.tenantSs, CONFIG.TENANT_SHEETS.ATTENDANCES, record);
      return record;
    });
  },

  /**
   * Perform employee Check-out with Geofence validation & optional Selfie upload.
   */
  checkOut(ctx, payload) {
    return DB.withLock(() => {
      const employee = AttendanceSvc._getEmployeeProfile(ctx);
      const settings = DB.getTenantSettings(ctx.tenantSs);
      const tz = settings.timezone || CONFIG.TIMEZONE;
      const now = new Date();
      const today = Utils.formatDate(now, tz);
      const nowTime = Utils.formatTime(now, tz);

      const existing = DB.findWhere(
        ctx.tenantSs,
        CONFIG.TENANT_SHEETS.ATTENDANCES,
        (a) => a.employee_id === employee.employee_id && String(a.date).substring(0, 10) === today
      )[0];

      if (!existing) {
        throw new Error('Anda belum melakukan absen masuk hari ini.');
      }
      if (existing.check_out_time) {
        throw new Error(`Anda sudah melakukan absen pulang pada pukul ${existing.check_out_time}.`);
      }

      const requireGeofence =
        settings.require_geofence && (!ctx.plan || Utils.toBool(ctx.plan.allow_geofence));
      const requireSelfie =
        settings.require_selfie && (!ctx.plan || Utils.toBool(ctx.plan.allow_selfie));

      const geo = AttendanceSvc._validateGeofence(
        ctx.tenantSs,
        employee,
        payload.latitude,
        payload.longitude,
        requireGeofence,
        settings.allow_any_branch
      );

      if (requireSelfie && !payload.selfie_base64) {
        throw new Error('Foto selfie wajib diambil untuk melakukan absen pulang.');
      }
      let selfieUrl = '';
      if (payload.selfie_base64) {
        selfieUrl = DriveSvc.saveSelfie(
          ctx.tenant.drive_folder_id,
          employee.employee_code || employee.employee_id,
          'OUT',
          payload.selfie_base64
        );
      }

      const durationMin = Utils.calculateWorkDurationMinutes(existing.check_in_time, nowTime);
      const combinedNotes = [existing.notes, String(payload.notes || '').trim()]
        .filter(Boolean)
        .join(' | ');

      return DB.updateByField(
        ctx.tenantSs,
        CONFIG.TENANT_SHEETS.ATTENDANCES,
        'attendance_id',
        existing.attendance_id,
        {
          check_out_time: nowTime,
          check_out_lat: payload.latitude !== undefined ? Number(payload.latitude) : '',
          check_out_lng: payload.longitude !== undefined ? Number(payload.longitude) : '',
          check_out_distance_m: geo.distanceMeters !== null ? geo.distanceMeters : '',
          check_out_selfie_url: selfieUrl,
          work_duration_min: durationMin,
          notes: combinedNotes,
        }
      );
    });
  },

  /**
   * Employee attendance history for a month (YYYY-MM).
   */
  getMyHistory(ctx, payload) {
    const employee = AttendanceSvc._getEmployeeProfile(ctx);
    const month =
      (payload && payload.month) || Utils.formatDate(new Date()).substring(0, 7);

    const rows = DB.findWhere(
      ctx.tenantSs,
      CONFIG.TENANT_SHEETS.ATTENDANCES,
      (a) =>
        a.employee_id === employee.employee_id &&
        String(a.date).substring(0, 7) === month
    );

    rows.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    return { month: month, records: rows };
  },

  /**
   * Admin / HR daily live attendance monitor across all active employees.
   */
  getDailyMonitor(ctx, payload) {
    const settings = DB.getTenantSettings(ctx.tenantSs);
    const date = (payload && payload.date) || Utils.formatDate(new Date(), settings.timezone);

    const employees = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.EMPLOYEES).filter(
      (e) => e.status === 'active'
    );
    const branches = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.BRANCHES);
    const shifts = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.SHIFTS);
    const attendances = DB.findWhere(
      ctx.tenantSs,
      CONFIG.TENANT_SHEETS.ATTENDANCES,
      (a) => String(a.date).substring(0, 10) === date
    );
    const approvedLeaves = DB.findWhere(
      ctx.tenantSs,
      CONFIG.TENANT_SHEETS.LEAVE_REQUESTS,
      (l) =>
        l.status === CONFIG.LEAVE_STATUS.APPROVED &&
        String(l.start_date).substring(0, 10) <= date &&
        String(l.end_date).substring(0, 10) >= date
    );

    const branchMap = {};
    branches.forEach((b) => {
      branchMap[b.branch_id] = b.name;
    });
    const shiftMap = {};
    shifts.forEach((s) => {
      shiftMap[s.shift_id] = s.name;
    });
    const attMap = {};
    attendances.forEach((a) => {
      attMap[a.employee_id] = a;
    });
    const leaveMap = {};
    approvedLeaves.forEach((l) => {
      leaveMap[l.employee_id] = l;
    });

    const items = employees.map((emp) => {
      const att = attMap[emp.employee_id] || null;
      const lv = leaveMap[emp.employee_id] || null;
      let statusLabel = 'belum_absen';
      if (att) {
        statusLabel = att.check_in_status === 'late' ? 'terlambat' : 'hadir';
      } else if (lv) {
        statusLabel = lv.type; // izin / cuti / sakit
      }

      return {
        employee_id: emp.employee_id,
        employee_code: emp.employee_code,
        full_name: emp.full_name,
        department: emp.department || '-',
        branch_name: branchMap[emp.branch_id] || '-',
        shift_name: shiftMap[emp.shift_id] || '-',
        status: statusLabel,
        check_in_time: att ? att.check_in_time : '',
        check_out_time: att ? att.check_out_time : '',
        late_minutes: att ? Number(att.late_minutes) || 0 : 0,
        check_in_distance_m: att ? att.check_in_distance_m : '',
        check_in_selfie_url: att ? att.check_in_selfie_url : '',
        check_out_selfie_url: att ? att.check_out_selfie_url : '',
        work_duration_min: att ? Number(att.work_duration_min) || 0 : 0,
        notes: att ? att.notes : lv ? lv.reason : '',
      };
    });

    return { date: date, items: items };
  },

  _getEmployeeProfile(ctx) {
    const employees = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.EMPLOYEES);
    const emp =
      employees.find((e) => e.employee_id === ctx.user.employee_id) ||
      employees.find((e) => e.user_id === ctx.user.user_id);
    if (!emp) {
      throw new Error('Profil karyawan tidak ditemukan. Hubungi Admin/HR perusahaan Anda.');
    }
    if (emp.status !== 'active') {
      throw new Error('Status karyawan Anda tidak aktif.');
    }
    return emp;
  },

  _validateGeofence(tenantSs, employee, lat, lng, requireGeofence, allowAnyBranch) {
    const branches = DB.getAll(tenantSs, CONFIG.TENANT_SHEETS.BRANCHES).filter((b) =>
      Utils.toBool(b.is_active)
    );
    const assignedBranch =
      branches.find((b) => b.branch_id === employee.branch_id) || branches[0] || null;

    const hasCoords =
      lat !== undefined &&
      lng !== undefined &&
      lat !== '' &&
      lng !== '' &&
      !Number.isNaN(Number(lat)) &&
      !Number.isNaN(Number(lng));

    if (!requireGeofence) {
      const dist =
        hasCoords && assignedBranch
          ? Utils.calculateDistanceMeters(
              lat,
              lng,
              assignedBranch.latitude,
              assignedBranch.longitude
            )
          : null;
      return { branch: assignedBranch, distanceMeters: dist };
    }

    if (!hasCoords) {
      throw new Error('Lokasi GPS wajib aktif untuk melakukan absensi.');
    }
    if (!assignedBranch) {
      throw new Error('Lokasi cabang belum diatur oleh Admin perusahaan.');
    }

    if (allowAnyBranch && branches.length > 0) {
      let closest = null;
      let minDist = Infinity;
      branches.forEach((b) => {
        const d = Utils.calculateDistanceMeters(lat, lng, b.latitude, b.longitude);
        if (d < minDist) {
          minDist = d;
          closest = b;
        }
      });
      const radius = Number(closest.radius_meters) || 100;
      if (minDist > radius) {
        throw new Error(
          `Anda berada di luar radius lokasi kantor terdekat (${closest.name}: ${minDist}m, batas ${radius}m).`
        );
      }
      return { branch: closest, distanceMeters: minDist };
    }

    const dist = Utils.calculateDistanceMeters(
      lat,
      lng,
      assignedBranch.latitude,
      assignedBranch.longitude
    );
    const radius = Number(assignedBranch.radius_meters) || 100;
    if (dist > radius) {
      throw new Error(
        `Anda berada di luar radius cabang ${assignedBranch.name} (jarak ${dist}m, maksimal ${radius}m).`
      );
    }
    return { branch: assignedBranch, distanceMeters: dist };
  },
};
