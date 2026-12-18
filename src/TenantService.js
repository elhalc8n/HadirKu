/**
 * Super Admin & Tenant Subscription / Billing Management Service.
 */
const TenantSvc = {
  /**
   * Super Admin platform overview statistics.
   */
  getPlatformStats() {
    const master = DB.getMasterSpreadsheet();
    const tenants = DB.getAll(master, CONFIG.MASTER_SHEETS.TENANTS);
    const users = DB.getAll(master, CONFIG.MASTER_SHEETS.USERS);
    const plans = DB.getAll(master, CONFIG.MASTER_SHEETS.PLANS);
    const logs = DB.getAll(master, CONFIG.MASTER_SHEETS.BILLING_LOGS);

    const planPriceMap = {};
    plans.forEach((p) => {
      planPriceMap[p.plan_code] = Number(p.price_monthly) || 0;
    });

    let activeCount = 0;
    let trialCount = 0;
    let suspendedCount = 0;
    let expiredCount = 0;
    let estimatedMrr = 0;

    tenants.forEach((t) => {
      const isSubActive = Utils.isTenantSubscriptionActive(t);
      if (t.status === CONFIG.TENANT_STATUS.SUSPENDED) {
        suspendedCount += 1;
      } else if (!isSubActive || t.status === CONFIG.TENANT_STATUS.EXPIRED) {
        expiredCount += 1;
      } else if (t.status === CONFIG.TENANT_STATUS.TRIAL) {
        trialCount += 1;
      } else {
        activeCount += 1;
        estimatedMrr += planPriceMap[t.plan_code] || 0;
      }
    });

    const recentLogs = logs
      .slice()
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .slice(0, 20);

    return {
      total_tenants: tenants.length,
      active_tenants: activeCount,
      trial_tenants: trialCount,
      expired_tenants: expiredCount,
      suspended_tenants: suspendedCount,
      total_users: users.filter((u) => u.role !== CONFIG.ROLES.SUPER_ADMIN).length,
      estimated_mrr: estimatedMrr,
      recent_billing_logs: recentLogs,
    };
  },

  /**
   * List all tenants for Super Admin console.
   */
  listTenants() {
    const master = DB.getMasterSpreadsheet();
    const tenants = DB.getAll(master, CONFIG.MASTER_SHEETS.TENANTS);
    const users = DB.getAll(master, CONFIG.MASTER_SHEETS.USERS);

    const userCountByTenant = {};
    users.forEach((u) => {
      if (u.tenant_id && Utils.toBool(u.is_active)) {
        userCountByTenant[u.tenant_id] = (userCountByTenant[u.tenant_id] || 0) + 1;
      }
    });

    return tenants
      .map((t) => ({
        tenant_id: t.tenant_id,
        company_name: t.company_name,
        slug: t.slug,
        plan_code: t.plan_code,
        status: t.status,
        max_employees: Number(t.max_employees) || 0,
        max_branches: Number(t.max_branches) || 0,
        active_users: userCountByTenant[t.tenant_id] || 0,
        expires_at: t.expires_at,
        is_subscription_active: Utils.isTenantSubscriptionActive(t),
        owner_email: t.owner_email,
        spreadsheet_id: t.spreadsheet_id,
        created_at: t.created_at,
      }))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  },

  /**
   * Super Admin updates a tenant's plan, status, custom quotas, or extends subscription days.
   */
  updateTenantSubscription(actorEmail, payload) {
    const tenantId = String(payload.tenant_id || '').trim();
    if (!tenantId) throw new Error('tenant_id wajib diisi.');

    return DB.withLock(() => {
      const master = DB.getMasterSpreadsheet();
      const tenant = DB.findOne(master, CONFIG.MASTER_SHEETS.TENANTS, 'tenant_id', tenantId);
      if (!tenant) throw new Error('Tenant tidak ditemukan.');

      const updates = { updated_at: Utils.nowIso() };
      let planCode = tenant.plan_code;
      let actionLabel = 'subscription_updated';
      let amount = Number(payload.amount) || 0;
      const extendDays = Number(payload.extend_days) || 0;

      if (payload.plan_code) {
        const plan = DB.findOne(
          master,
          CONFIG.MASTER_SHEETS.PLANS,
          'plan_code',
          String(payload.plan_code).toUpperCase()
        );
        if (!plan) throw new Error('Paket langganan tidak ditemukan.');
        planCode = plan.plan_code;
        updates.plan_code = plan.plan_code;
        updates.max_employees =
          payload.max_employees !== undefined && payload.max_employees !== ''
            ? Number(payload.max_employees)
            : Number(plan.max_employees);
        updates.max_branches =
          payload.max_branches !== undefined && payload.max_branches !== ''
            ? Number(payload.max_branches)
            : Number(plan.max_branches);
        if (!amount && extendDays > 0) {
          amount = Math.round((Number(plan.price_monthly) || 0) * (extendDays / 30));
        }
      } else {
        if (payload.max_employees !== undefined && payload.max_employees !== '') {
          updates.max_employees = Number(payload.max_employees);
        }
        if (payload.max_branches !== undefined && payload.max_branches !== '') {
          updates.max_branches = Number(payload.max_branches);
        }
      }

      if (payload.status) {
        const validStatuses = Object.values(CONFIG.TENANT_STATUS);
        if (validStatuses.indexOf(payload.status) === -1) {
          throw new Error('Status tenant tidak valid.');
        }
        updates.status = payload.status;
        if (payload.status === CONFIG.TENANT_STATUS.SUSPENDED) {
          actionLabel = 'tenant_suspended';
        }
      }

      if (extendDays > 0) {
        const currentExp = tenant.expires_at ? new Date(tenant.expires_at) : new Date();
        const baseDate =
          !Number.isNaN(currentExp.getTime()) && currentExp.getTime() > Date.now()
            ? currentExp
            : new Date();
        updates.expires_at = Utils.addDaysIso(baseDate, extendDays);
        if (!payload.status) {
          updates.status = CONFIG.TENANT_STATUS.ACTIVE;
        }
        actionLabel = 'subscription_extended';
      } else if (payload.expires_at) {
        updates.expires_at = new Date(payload.expires_at).toISOString();
      }

      const updated = DB.updateByField(
        master,
        CONFIG.MASTER_SHEETS.TENANTS,
        'tenant_id',
        tenantId,
        updates
      );

      DB.insert(master, CONFIG.MASTER_SHEETS.BILLING_LOGS, {
        log_id: Utils.generateId('BIL'),
        tenant_id: tenantId,
        plan_code: planCode,
        action: actionLabel,
        amount: amount,
        period_days: extendDays,
        notes: payload.notes || `Pembaruan paket/status oleh Super Admin`,
        created_by: actorEmail || 'super_admin',
        created_at: Utils.nowIso(),
      });

      return updated;
    });
  },

  /**
   * List all SaaS plans.
   */
  listPlans() {
    return AuthSvc.listPublicPlans();
  },

  /**
   * Create or update a SaaS plan (Super Admin).
   */
  savePlan(payload) {
    const planCode = String(payload.plan_code || '').trim().toUpperCase();
    const name = String(payload.name || '').trim();
    if (!planCode || !name) {
      throw new Error('Kode paket dan nama paket wajib diisi.');
    }

    return DB.withLock(() => {
      const master = DB.getMasterSpreadsheet();
      const record = {
        plan_code: planCode,
        name: name,
        price_monthly: Math.max(0, Number(payload.price_monthly) || 0),
        max_employees: Math.max(1, Number(payload.max_employees) || 10),
        max_branches: Math.max(1, Number(payload.max_branches) || 1),
        allow_selfie: Utils.toBool(payload.allow_selfie !== undefined ? payload.allow_selfie : true),
        allow_geofence: Utils.toBool(
          payload.allow_geofence !== undefined ? payload.allow_geofence : true
        ),
        allow_export: Utils.toBool(payload.allow_export !== undefined ? payload.allow_export : true),
        description: String(payload.description || '').trim(),
      };

      const existing = DB.findOne(master, CONFIG.MASTER_SHEETS.PLANS, 'plan_code', planCode);
      if (existing) {
        return DB.updateByField(master, CONFIG.MASTER_SHEETS.PLANS, 'plan_code', planCode, record);
      }
      return DB.insert(master, CONFIG.MASTER_SHEETS.PLANS, record);
    });
  },

  /**
   * Subscription & quota overview for a Tenant Admin.
   */
  getTenantSubscriptionInfo(ctx) {
    const master = DB.getMasterSpreadsheet();
    const employees = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.EMPLOYEES).filter(
      (e) => e.status === 'active'
    );
    const branches = DB.getAll(ctx.tenantSs, CONFIG.TENANT_SHEETS.BRANCHES).filter((b) =>
      Utils.toBool(b.is_active)
    );
    const logs = DB.findWhere(
      master,
      CONFIG.MASTER_SHEETS.BILLING_LOGS,
      (l) => l.tenant_id === ctx.tenant.tenant_id
    ).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));

    return {
      tenant: {
        tenant_id: ctx.tenant.tenant_id,
        company_name: ctx.tenant.company_name,
        slug: ctx.tenant.slug,
        plan_code: ctx.tenant.plan_code,
        status: ctx.tenant.status,
        max_employees: Number(ctx.tenant.max_employees) || 0,
        max_branches: Number(ctx.tenant.max_branches) || 0,
        expires_at: ctx.tenant.expires_at,
        is_subscription_active: Utils.isTenantSubscriptionActive(ctx.tenant),
      },
      plan: ctx.plan,
      usage: {
        active_employees: employees.length,
        active_branches: branches.length,
      },
      available_plans: AuthSvc.listPublicPlans(),
      billing_logs: logs,
    };
  },
};
