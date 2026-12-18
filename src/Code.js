/**
 * Main Google Apps Script Web App & API Entrypoints.
 */

/**
 * Serve the responsive SaaS Web Application (HtmlService).
 */
function doGet(e) {
  const params = (e && e.parameter) || {};

  // Optional lightweight health-check JSON endpoint: ?api=health
  if (params.api === 'health') {
    return ContentService.createTextOutput(
      JSON.stringify({
        ok: true,
        app: CONFIG.APP_NAME,
        version: CONFIG.APP_VERSION,
        timestamp: Utils.nowIso(),
      })
    ).setMimeType(ContentService.MimeType.JSON);
  }

  const template = HtmlService.createTemplateFromFile('Index');
  template.appName = CONFIG.APP_NAME;
  template.appVersion = CONFIG.APP_VERSION;

  return template
    .evaluate()
    .setTitle(`${CONFIG.APP_NAME} — Sistem Absensi Multi-Tenant`)
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1');
}

/**
 * Optional JSON REST endpoint so external apps/mobile clients can call the same APIs.
 * POST body JSON: { "action": "auth.login", "token": "...", "payload": { ... } }
 */
function doPost(e) {
  try {
    const body = e && e.postData && e.postData.contents ? JSON.parse(e.postData.contents) : {};
    const jsonResult = apiRequest(body.action, body.payload || {}, body.token || '');
    return ContentService.createTextOutput(jsonResult).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: err.message || 'Request JSON tidak valid.' })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

/**
 * Include HTML partial inside HtmlService template.
 */
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

/**
 * Unified RPC dispatcher called by google.script.run from the frontend.
 * Always returns a JSON string to guarantee safe serialization of all values.
 */
function apiRequest(action, payload, token) {
  try {
    const data = _dispatchAction(String(action || ''), payload || {}, token || '');
    return JSON.stringify({ ok: true, data: data });
  } catch (err) {
    return JSON.stringify({
      ok: false,
      code: err.code || 'ERROR',
      error: err.message || 'Terjadi kesalahan pada server.',
    });
  }
}

/**
 * Route actions with strict Role-Based Access Control (RBAC).
 */
function _dispatchAction(action, payload, token) {
  const R = CONFIG.ROLES;
  const ADMIN_HR = [R.TENANT_ADMIN, R.HR];
  const TENANT_ALL = [R.TENANT_ADMIN, R.HR, R.EMPLOYEE];

  switch (action) {
    // --- Public endpoints ---
    case 'public.plans':
      return AuthSvc.listPublicPlans();
    case 'auth.registerTenant':
      return AuthSvc.registerTenant(payload);
    case 'auth.login':
      return AuthSvc.login(payload);
    case 'auth.logout':
      return AuthSvc.logout(token);

    // --- Authenticated profile ---
    case 'auth.me':
      return AuthSvc.me(token);
    case 'auth.changePassword': {
      const ctx = AuthSvc.requireAuth(token, null, { allowExpiredTenantForAdmin: true });
      return AuthSvc.changePassword(ctx, payload);
    }

    // --- Employee Attendance & Leaves ---
    case 'attendance.today': {
      const ctx = AuthSvc.requireAuth(token, TENANT_ALL);
      return AttendanceSvc.getTodayStatus(ctx);
    }
    case 'attendance.checkIn': {
      const ctx = AuthSvc.requireAuth(token, TENANT_ALL);
      return AttendanceSvc.checkIn(ctx, payload);
    }
    case 'attendance.checkOut': {
      const ctx = AuthSvc.requireAuth(token, TENANT_ALL);
      return AttendanceSvc.checkOut(ctx, payload);
    }
    case 'attendance.myHistory': {
      const ctx = AuthSvc.requireAuth(token, TENANT_ALL);
      return AttendanceSvc.getMyHistory(ctx, payload);
    }
    case 'leave.submit': {
      const ctx = AuthSvc.requireAuth(token, TENANT_ALL);
      return LeaveSvc.submitLeave(ctx, payload);
    }
    case 'leave.list': {
      const ctx = AuthSvc.requireAuth(token, TENANT_ALL);
      return LeaveSvc.listLeaves(ctx, payload);
    }

    // --- Tenant Admin / HR ---
    case 'admin.dashboard': {
      const ctx = AuthSvc.requireAuth(token, ADMIN_HR);
      return ReportSvc.getAdminDashboard(ctx);
    }
    case 'admin.dailyMonitor': {
      const ctx = AuthSvc.requireAuth(token, ADMIN_HR);
      return AttendanceSvc.getDailyMonitor(ctx, payload);
    }
    case 'leave.review': {
      const ctx = AuthSvc.requireAuth(token, ADMIN_HR);
      return LeaveSvc.reviewLeave(ctx, payload);
    }
    case 'org.listBranches': {
      const ctx = AuthSvc.requireAuth(token, ADMIN_HR);
      return OrgSvc.listBranches(ctx);
    }
    case 'org.saveBranch': {
      const ctx = AuthSvc.requireAuth(token, ADMIN_HR);
      return OrgSvc.saveBranch(ctx, payload);
    }
    case 'org.deleteBranch': {
      const ctx = AuthSvc.requireAuth(token, ADMIN_HR);
      return OrgSvc.deleteBranch(ctx, payload.branch_id);
    }
    case 'org.listShifts': {
      const ctx = AuthSvc.requireAuth(token, ADMIN_HR);
      return OrgSvc.listShifts(ctx);
    }
    case 'org.saveShift': {
      const ctx = AuthSvc.requireAuth(token, ADMIN_HR);
      return OrgSvc.saveShift(ctx, payload);
    }
    case 'org.deleteShift': {
      const ctx = AuthSvc.requireAuth(token, ADMIN_HR);
      return OrgSvc.deleteShift(ctx, payload.shift_id);
    }
    case 'org.listEmployees': {
      const ctx = AuthSvc.requireAuth(token, ADMIN_HR);
      return OrgSvc.listEmployees(ctx);
    }
    case 'org.createEmployee': {
      const ctx = AuthSvc.requireAuth(token, ADMIN_HR);
      return OrgSvc.createEmployee(ctx, payload);
    }
    case 'org.updateEmployee': {
      const ctx = AuthSvc.requireAuth(token, ADMIN_HR);
      return OrgSvc.updateEmployee(ctx, payload);
    }
    case 'org.getSettings': {
      const ctx = AuthSvc.requireAuth(token, ADMIN_HR);
      return OrgSvc.getSettings(ctx);
    }
    case 'org.updateSettings': {
      const ctx = AuthSvc.requireAuth(token, ADMIN_HR);
      return OrgSvc.updateSettings(ctx, payload);
    }
    case 'report.monthlyRecap': {
      const ctx = AuthSvc.requireAuth(token, ADMIN_HR);
      return ReportSvc.getMonthlyRecap(ctx, payload);
    }
    case 'report.exportCsv': {
      const ctx = AuthSvc.requireAuth(token, ADMIN_HR);
      return ReportSvc.exportMonthlyCsv(ctx, payload);
    }
    case 'report.exportPdf': {
      const ctx = AuthSvc.requireAuth(token, ADMIN_HR);
      return ReportSvc.exportMonthlyPdf(ctx, payload);
    }
    case 'tenant.subscription': {
      const ctx = AuthSvc.requireAuth(token, [R.TENANT_ADMIN, R.HR], {
        allowExpiredTenantForAdmin: true,
      });
      return TenantSvc.getTenantSubscriptionInfo(ctx);
    }

    // --- Super Admin Console ---
    case 'super.stats': {
      AuthSvc.requireAuth(token, [R.SUPER_ADMIN]);
      return TenantSvc.getPlatformStats();
    }
    case 'super.listTenants': {
      AuthSvc.requireAuth(token, [R.SUPER_ADMIN]);
      return TenantSvc.listTenants();
    }
    case 'super.updateTenant': {
      const ctx = AuthSvc.requireAuth(token, [R.SUPER_ADMIN]);
      return TenantSvc.updateTenantSubscription(ctx.user.email, payload);
    }
    case 'super.listPlans': {
      AuthSvc.requireAuth(token, [R.SUPER_ADMIN]);
      return TenantSvc.listPlans();
    }
    case 'super.savePlan': {
      AuthSvc.requireAuth(token, [R.SUPER_ADMIN]);
      return TenantSvc.savePlan(payload);
    }

    default:
      throw new Error(`Aksi API tidak dikenal: ${action}`);
  }
}
