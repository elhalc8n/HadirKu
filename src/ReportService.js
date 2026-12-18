/**
 * Dashboard KPIs, Monthly Attendance Recap, CSV Export, and PDF Report Generation.
 */
const ReportSvc = {
  /**
   * Admin / HR Dashboard Overview KPIs + 7-day attendance trend.
   */
  getAdminDashboard(ctx) {
    const settings = DB.getTenantSettings(ctx.tenantSs);
    const tz = settings.timezone || CONFIG.TIMEZONE;
    const today = Utils.formatDate(new Date(), tz);

    const employees = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.EMPLOYEES).filter(
      (e) => e.status === 'active'
    );
    const branches = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.BRANCHES).filter((b) =>
      Utils.toBool(b.is_active)
    );
    const attendances = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.ATTENDANCES);
    const leaves = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.LEAVE_REQUESTS);

    const todayAtt = attendances.filter((a) => String(a.date).substring(0, 10) === today);
    const presentToday = todayAtt.length;
    const lateToday = todayAtt.filter((a) => a.check_in_status === 'late').length;
    const onTimeToday = presentToday - lateToday;

    const approvedLeaveToday = leaves.filter(
      (l) =>
        l.status === CONFIG.LEAVE_STATUS.APPROVED &&
        String(l.start_date).substring(0, 10) <= today &&
        String(l.end_date).substring(0, 10) >= today
    ).length;

    const pendingLeaves = leaves.filter((l) => l.status === CONFIG.LEAVE_STATUS.PENDING).length;

    // 7-day trend
    const trend = [];
    for (let i = 6; i >= 0; i -= 1) {
      const d = new Date(Date.now() - i * 24 * 60 * 60 * 1000);
      const dateStr = Utils.formatDate(d, tz);
      const dayRows = attendances.filter((a) => String(a.date).substring(0, 10) === dateStr);
      const late = dayRows.filter((a) => a.check_in_status === 'late').length;
      trend.push({
        date: dateStr,
        present: dayRows.length,
        on_time: dayRows.length - late,
        late: late,
      });
    }

    return {
      today: today,
      kpi: {
        total_employees: employees.length,
        max_employees: Number(ctx.tenant.max_employees) || 10,
        total_branches: branches.length,
        max_branches: Number(ctx.tenant.max_branches) || 1,
        present_today: presentToday,
        on_time_today: onTimeToday,
        late_today: lateToday,
        leave_today: approvedLeaveToday,
        absent_today: Math.max(0, employees.length - presentToday - approvedLeaveToday),
        pending_leaves: pendingLeaves,
      },
      trend: trend,
    };
  },

  /**
   * Build monthly attendance recap per employee for YYYY-MM.
   */
  getMonthlyRecap(ctx, payload) {
    const settings = DB.getTenantSettings(ctx.tenantSs);
    const month =
      (payload && payload.month) ||
      Utils.formatDate(new Date(), settings.timezone).substring(0, 7);

    if (!/^\d{4}-\d{2}$/.test(month)) {
      throw new Error('Format bulan harus YYYY-MM (contoh: 2026-12).');
    }

    const employees = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.EMPLOYEES);
    const shifts = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.SHIFTS);
    const branches = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.BRANCHES);

    const attendances = DB.findWhere(
      ctx.tenantSs,
      CONFIG.TENANT_SHEETS.ATTENDANCES,
      (a) => String(a.date).substring(0, 7) === month
    );

    const monthStart = `${month}-01`;
    const [y, m] = month.split('-').map(Number);
    const lastDayNum = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const monthEnd = `${month}-${String(lastDayNum).padStart(2, '0')}`;

    const approvedLeaves = DB.findWhere(
      ctx.tenantSs,
      CONFIG.TENANT_SHEETS.LEAVE_REQUESTS,
      (l) =>
        l.status === CONFIG.LEAVE_STATUS.APPROVED &&
        String(l.start_date).substring(0, 10) <= monthEnd &&
        String(l.end_date).substring(0, 10) >= monthStart
    );

    const shiftMap = {};
    shifts.forEach((s) => {
      shiftMap[s.shift_id] = s;
    });
    const branchMap = {};
    branches.forEach((b) => {
      branchMap[b.branch_id] = b.name;
    });

    const recap = employees.map((emp) => {
      const empAtt = attendances.filter((a) => a.employee_id === emp.employee_id);
      const empLeaves = approvedLeaves.filter((l) => l.employee_id === emp.employee_id);
      const shift = shiftMap[emp.shift_id] || shifts[0];
      const workDays = Utils.countWorkDaysInMonth(month, shift ? shift.work_days : '1,2,3,4,5');

      const presentDays = empAtt.length;
      const lateDays = empAtt.filter((a) => a.check_in_status === 'late').length;
      const onTimeDays = presentDays - lateDays;
      const totalLateMin = empAtt.reduce((sum, a) => sum + (Number(a.late_minutes) || 0), 0);
      const totalWorkMin = empAtt.reduce(
        (sum, a) => sum + (Number(a.work_duration_min) || 0),
        0
      );

      let izinDays = 0;
      let cutiDays = 0;
      let sakitDays = 0;

      empLeaves.forEach((l) => {
        const effStart =
          String(l.start_date).substring(0, 10) < monthStart
            ? monthStart
            : String(l.start_date).substring(0, 10);
        const effEnd =
          String(l.end_date).substring(0, 10) > monthEnd
            ? monthEnd
            : String(l.end_date).substring(0, 10);
        const days = Utils.calculateInclusiveDays(effStart, effEnd);
        if (l.type === 'izin') izinDays += days;
        else if (l.type === 'cuti') cutiDays += days;
        else if (l.type === 'sakit') sakitDays += days;
      });

      const alphaDays = Math.max(0, workDays - presentDays - izinDays - cutiDays - sakitDays);

      return {
        employee_id: emp.employee_id,
        employee_code: emp.employee_code,
        full_name: emp.full_name,
        department: emp.department || '-',
        branch_name: branchMap[emp.branch_id] || '-',
        work_days: workDays,
        present_days: presentDays,
        on_time_days: onTimeDays,
        late_days: lateDays,
        total_late_min: totalLateMin,
        izin_days: izinDays,
        cuti_days: cutiDays,
        sakit_days: sakitDays,
        alpha_days: alphaDays,
        total_work_hours: Number((totalWorkMin / 60).toFixed(1)),
      };
    });

    return {
      month: month,
      company_name: ctx.tenant.company_name,
      rows: recap,
    };
  },

  /**
   * Export Monthly Attendance Recap as CSV (returns CSV string + saves copy to Drive).
   */
  exportMonthlyCsv(ctx, payload) {
    if (ctx.plan && !Utils.toBool(ctx.plan.allow_export)) {
      throw new Error('Paket langganan Anda belum mendukung fitur export laporan.');
    }
    const recap = ReportSvc.getMonthlyRecap(ctx, payload);
    const headers = [
      { key: 'employee_code', label: 'NIP / Kode' },
      { key: 'full_name', label: 'Nama Karyawan' },
      { key: 'department', label: 'Departemen' },
      { key: 'branch_name', label: 'Cabang' },
      { key: 'work_days', label: 'Hari Kerja' },
      { key: 'present_days', label: 'Hadir' },
      { key: 'on_time_days', label: 'Tepat Waktu' },
      { key: 'late_days', label: 'Terlambat' },
      { key: 'total_late_min', label: 'Total Telat (Menit)' },
      { key: 'izin_days', label: 'Izin' },
      { key: 'cuti_days', label: 'Cuti' },
      { key: 'sakit_days', label: 'Sakit' },
      { key: 'alpha_days', label: 'Alpha' },
      { key: 'total_work_hours', label: 'Total Jam Kerja' },
    ];
    const csvContent = Utils.toCsv(headers, recap.rows);
    const fileName = `Rekap_Absensi_${Utils.slugify(ctx.tenant.company_name)}_${recap.month}.csv`;

    const blob = Utilities.newBlob(csvContent, 'text/csv', fileName);
    const saved = DriveSvc.saveExportBlob(ctx.tenant.drive_folder_id, blob);

    return {
      fileName: fileName,
      csvContent: csvContent,
      driveUrl: saved.url,
      downloadUrl: saved.downloadUrl,
    };
  },

  /**
   * Export Monthly Attendance Recap as formatted PDF via Apps Script HTML->PDF engine.
   */
  exportMonthlyPdf(ctx, payload) {
    if (ctx.plan && !Utils.toBool(ctx.plan.allow_export)) {
      throw new Error('Paket langganan Anda belum mendukung fitur export laporan.');
    }
    const recap = ReportSvc.getMonthlyRecap(ctx, payload);
    const generatedAt = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'dd MMM yyyy HH:mm');

    const rowsHtml = recap.rows
      .map(
        (r, idx) => `
      <tr>
        <td style="text-align:center">${idx + 1}</td>
        <td>${Utils.escapeHtml(r.employee_code)}</td>
        <td><strong>${Utils.escapeHtml(r.full_name)}</strong><br><span style="color:#64748b;font-size:10px">${Utils.escapeHtml(r.department)}</span></td>
        <td>${Utils.escapeHtml(r.branch_name)}</td>
        <td style="text-align:center">${r.work_days}</td>
        <td style="text-align:center;color:#047857;font-weight:600">${r.present_days}</td>
        <td style="text-align:center;color:#d97706">${r.late_days} (${r.total_late_min}m)</td>
        <td style="text-align:center">${r.izin_days}</td>
        <td style="text-align:center">${r.cuti_days}</td>
        <td style="text-align:center">${r.sakit_days}</td>
        <td style="text-align:center;color:#dc2626">${r.alpha_days}</td>
        <td style="text-align:right">${r.total_work_hours} jam</td>
      </tr>`
      )
      .join('');

    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: Helvetica, Arial, sans-serif; color: #1e293b; font-size: 11px; margin: 24px; }
    .header { border-bottom: 2px solid #4f46e5; padding-bottom: 12px; margin-bottom: 16px; }
    .title { font-size: 18px; font-weight: 700; color: #1e1b4b; margin: 0; }
    .subtitle { color: #475569; margin: 4px 0 0 0; font-size: 12px; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; }
    th { background: #4f46e5; color: #ffffff; padding: 7px 6px; font-size: 10px; text-align: left; }
    td { border-bottom: 1px solid #e2e8f0; padding: 6px; vertical-align: middle; }
    tr:nth-child(even) td { background: #f8fafc; }
    .footer { margin-top: 24px; font-size: 10px; color: #64748b; text-align: right; }
  </style>
</head>
<body>
  <div class="header">
    <p class="title">Laporan Rekapitulasi Absensi Bulanan</p>
    <p class="subtitle">Perusahaan: <strong>${Utils.escapeHtml(recap.company_name)}</strong> &bull; Periode: <strong>${Utils.escapeHtml(recap.month)}</strong></p>
  </div>
  <table>
    <thead>
      <tr>
        <th style="text-align:center">No</th>
        <th>Kode</th>
        <th>Nama / Dept</th>
        <th>Cabang</th>
        <th style="text-align:center">Hari Kerja</th>
        <th style="text-align:center">Hadir</th>
        <th style="text-align:center">Telat</th>
        <th style="text-align:center">Izin</th>
        <th style="text-align:center">Cuti</th>
        <th style="text-align:center">Sakit</th>
        <th style="text-align:center">Alpha</th>
        <th style="text-align:right">Jam Kerja</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml || '<tr><td colspan="12" style="text-align:center;padding:16px">Belum ada data karyawan.</td></tr>'}
    </tbody>
  </table>
  <div class="footer">Dicetak oleh ${CONFIG.APP_NAME} pada ${generatedAt} WIB</div>
</body>
</html>`;

    const fileName = `Rekap_Absensi_${Utils.slugify(ctx.tenant.company_name)}_${recap.month}.pdf`;
    const pdfBlob = HtmlService.createHtmlOutput(html)
      .getAs('application/pdf')
      .setName(fileName);

    const saved = DriveSvc.saveExportBlob(ctx.tenant.drive_folder_id, pdfBlob);
    const base64 = Utilities.base64Encode(pdfBlob.getBytes());

    return {
      fileName: fileName,
      pdfBase64: base64,
      driveUrl: saved.url,
      downloadUrl: saved.downloadUrl,
    };
  },
};
