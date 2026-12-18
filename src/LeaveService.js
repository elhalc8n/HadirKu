/**
 * Leave / Permission / Sick Request & Approval Service.
 */
const LeaveSvc = {
  /**
   * Employee submits a new leave request (izin / cuti / sakit).
   */
  submitLeave(ctx, payload) {
    const type = String(payload.type || '').trim().toLowerCase();
    const startDate = String(payload.start_date || '').trim();
    const endDate = String(payload.end_date || '').trim();
    const reason = String(payload.reason || '').trim();

    if (CONFIG.LEAVE_TYPES.indexOf(type) === -1) {
      throw new Error('Jenis pengajuan harus salah satu dari: izin, cuti, atau sakit.');
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      throw new Error('Format tanggal harus YYYY-MM-DD.');
    }
    const totalDays = Utils.calculateInclusiveDays(startDate, endDate);
    if (totalDays <= 0) {
      throw new Error('Tanggal selesai tidak boleh sebelum tanggal mulai.');
    }
    if (!reason || reason.length < 3) {
      throw new Error('Alasan pengajuan wajib diisi.');
    }

    return DB.withLock(() => {
      const employee = AttendanceSvc._getEmployeeProfile(ctx);
      let attachmentUrl = '';
      if (payload.attachment_base64) {
        attachmentUrl = DriveSvc.saveAttachment(
          ctx.tenant.drive_folder_id,
          employee.employee_code || employee.employee_id,
          payload.attachment_name || 'bukti.jpg',
          payload.attachment_base64
        );
      }

      const record = {
        leave_id: Utils.generateId('LVR'),
        employee_id: employee.employee_id,
        employee_name: employee.full_name,
        type: type,
        start_date: startDate,
        end_date: endDate,
        total_days: totalDays,
        reason: reason,
        attachment_url: attachmentUrl,
        status: CONFIG.LEAVE_STATUS.PENDING,
        reviewed_by: '',
        reviewed_at: '',
        review_note: '',
        created_at: Utils.nowIso(),
      };

      return DB.insert(ctx.tenantSs, CONFIG.TENANT_SHEETS.LEAVE_REQUESTS, record);
    });
  },

  /**
   * List leave requests.
   * Employees only see their own; Tenant Admin / HR see all (or filtered by status).
   */
  listLeaves(ctx, payload) {
    const opts = payload || {};
    let rows = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.LEAVE_REQUESTS);

    const isAdminOrHr =
      ctx.user.role === CONFIG.ROLES.TENANT_ADMIN || ctx.user.role === CONFIG.ROLES.HR;

    if (!isAdminOrHr || opts.mine_only) {
      rows = rows.filter((r) => r.employee_id === ctx.user.employee_id);
    }

    if (opts.status && opts.status !== 'all') {
      rows = rows.filter((r) => r.status === opts.status);
    }

    if (opts.month) {
      rows = rows.filter(
        (r) =>
          String(r.start_date).substring(0, 7) === opts.month ||
          String(r.end_date).substring(0, 7) === opts.month
      );
    }

    rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    return rows;
  },

  /**
   * Admin / HR approves or rejects a leave request.
   */
  reviewLeave(ctx, payload) {
    const leaveId = String(payload.leave_id || '').trim();
    const decision = String(payload.status || '').trim().toLowerCase();
    const reviewNote = String(payload.review_note || '').trim();

    if (!leaveId) throw new Error('leave_id wajib diisi.');
    if ([CONFIG.LEAVE_STATUS.APPROVED, CONFIG.LEAVE_STATUS.REJECTED].indexOf(decision) === -1) {
      throw new Error('Keputusan harus approved atau rejected.');
    }

    return DB.withLock(() => {
      const existing = DB.findOne(
        ctx.tenantSs,
        CONFIG.TENANT_SHEETS.LEAVE_REQUESTS,
        'leave_id',
        leaveId
      );
      if (!existing) throw new Error('Pengajuan tidak ditemukan.');
      if (existing.status !== CONFIG.LEAVE_STATUS.PENDING) {
        throw new Error(`Pengajuan ini sudah berstatus ${existing.status}.`);
      }

      return DB.updateByField(
        ctx.tenantSs,
        CONFIG.TENANT_SHEETS.LEAVE_REQUESTS,
        'leave_id',
        leaveId,
        {
          status: decision,
          reviewed_by: ctx.user.full_name || ctx.user.email,
          reviewed_at: Utils.nowIso(),
          review_note: reviewNote,
        }
      );
    });
  },
};
