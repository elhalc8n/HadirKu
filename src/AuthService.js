/**
 * Authentication, SaaS Tenant Onboarding, Session Management, and RBAC Middleware.
 */
const AuthSvc = {
  /**
   * Public self-service SaaS registration:
   * Creates a new Tenant, provisions its own Google Spreadsheet + Drive folders,
   * creates the Owner (tenant_admin) user + employee record, and signs them in.
   */
  registerTenant(payload) {
    const companyName = String(payload.company_name || '').trim();
    const fullName = String(payload.full_name || '').trim();
    const email = String(payload.email || '').trim().toLowerCase();
    const password = String(payload.password || '');
    const planCode = String(payload.plan_code || 'FREE').toUpperCase();

    if (!companyName || companyName.length < 2) {
      throw new Error('Nama perusahaan minimal 2 karakter.');
    }
    if (!fullName || fullName.length < 2) {
      throw new Error('Nama lengkap minimal 2 karakter.');
    }
    if (!Utils.isValidEmail(email)) {
      throw new Error('Format email tidak valid.');
    }
    if (password.length < 6) {
      throw new Error('Password minimal 6 karakter.');
    }

    return DB.withLock(() => {
      const master = DB.getMasterSpreadsheet();
      const existingUser = DB.findOne(master, CONFIG.MASTER_SHEETS.USERS, 'email', email);
      if (existingUser) {
        throw new Error('Email sudah terdaftar. Silakan login.');
      }

      const plans = DB.getAll(master, CONFIG.MASTER_SHEETS.PLANS);
      const plan =
        plans.find((p) => p.plan_code === planCode) ||
        plans.find((p) => p.plan_code === 'FREE') ||
        CONFIG.DEFAULT_PLANS[0];

      const tenantId = Utils.generateId('TNT');
      const now = Utils.nowIso();
      const isPaidPlan = Number(plan.price_monthly) > 0;
      const status = isPaidPlan ? CONFIG.TENANT_STATUS.TRIAL : CONFIG.TENANT_STATUS.ACTIVE;
      const trialDays = isPaidPlan ? CONFIG.DEFAULT_TRIAL_DAYS : 3650;
      const expiresAt = Utils.addDaysIso(now, trialDays);

      // Provision isolated Spreadsheet & Drive folder for this tenant
      const provisioned = DB.provisionTenantDatabase(tenantId, companyName);

      // Unique slug
      const baseSlug = Utils.slugify(companyName) || tenantId.toLowerCase();
      const existingSlug = DB.findOne(master, CONFIG.MASTER_SHEETS.TENANTS, 'slug', baseSlug);
      const slug = existingSlug ? `${baseSlug}-${tenantId.slice(-4).toLowerCase()}` : baseSlug;

      const tenantRecord = {
        tenant_id: tenantId,
        company_name: companyName,
        slug: slug,
        plan_code: plan.plan_code,
        status: status,
        max_employees: Number(plan.max_employees),
        max_branches: Number(plan.max_branches),
        expires_at: expiresAt,
        spreadsheet_id: provisioned.spreadsheetId,
        drive_folder_id: provisioned.driveFolderId,
        owner_email: email,
        created_at: now,
        updated_at: now,
      };
      DB.insert(master, CONFIG.MASTER_SHEETS.TENANTS, tenantRecord);

      // Create Owner User in Master Users
      const userId = Utils.generateId('USR');
      const employeeId = Utils.generateId('EMP');
      const salt = Utils.generateToken().substring(0, 24);
      const passwordHash = Utils.hashPassword(password, salt, DB.getAppSecret());

      const userRecord = {
        user_id: userId,
        email: email,
        password_hash: passwordHash,
        salt: salt,
        full_name: fullName,
        role: CONFIG.ROLES.TENANT_ADMIN,
        tenant_id: tenantId,
        employee_id: employeeId,
        is_active: true,
        last_login: now,
        created_at: now,
      };
      DB.insert(master, CONFIG.MASTER_SHEETS.USERS, userRecord);

      // Also add owner as first employee inside Tenant Spreadsheet so they can test check-in too
      const tenantSs = DB.getTenantSpreadsheet(tenantId);
      DB.insert(tenantSs, CONFIG.TENANT_SHEETS.EMPLOYEES, {
        employee_id: employeeId,
        employee_code: 'EMP-001',
        user_id: userId,
        full_name: fullName,
        email: email,
        phone: payload.phone || '',
        department: 'Management',
        position: 'Owner / Admin',
        branch_id: provisioned.defaultBranchId,
        shift_id: provisioned.defaultShiftId,
        status: 'active',
        joined_at: Utils.formatDate(new Date()),
        created_at: now,
      });

      // Log onboarding billing event
      DB.insert(master, CONFIG.MASTER_SHEETS.BILLING_LOGS, {
        log_id: Utils.generateId('BIL'),
        tenant_id: tenantId,
        plan_code: plan.plan_code,
        action: isPaidPlan ? 'trial_started' : 'plan_activated',
        amount: 0,
        period_days: trialDays,
        notes: `Pendaftaran tenant baru (${plan.name})`,
        created_by: email,
        created_at: now,
      });

      const session = AuthSvc._createSession(master, userRecord);
      return AuthSvc._buildAuthResponse(session.token, userRecord, tenantRecord, plan);
    });
  },

  /**
   * Authenticate email & password and issue a session token.
   */
  login(payload) {
    const email = String(payload.email || '').trim().toLowerCase();
    const password = String(payload.password || '');
    if (!email || !password) {
      throw new Error('Email dan password wajib diisi.');
    }

    const master = DB.getMasterSpreadsheet();
    const user = DB.findOne(master, CONFIG.MASTER_SHEETS.USERS, 'email', email);
    if (!user) {
      throw new Error('Email atau password salah.');
    }
    if (!Utils.toBool(user.is_active)) {
      throw new Error('Akun Anda dinonaktifkan. Hubungi admin perusahaan.');
    }

    const expectedHash = Utils.hashPassword(password, user.salt, DB.getAppSecret());
    if (!Utils.safeEqual(expectedHash, user.password_hash)) {
      throw new Error('Email atau password salah.');
    }

    let tenant = null;
    let plan = null;
    if (user.role !== CONFIG.ROLES.SUPER_ADMIN) {
      tenant = DB.findOne(master, CONFIG.MASTER_SHEETS.TENANTS, 'tenant_id', user.tenant_id);
      if (!tenant) {
        throw new Error('Data perusahaan tidak ditemukan.');
      }
      if (tenant.status === CONFIG.TENANT_STATUS.SUSPENDED) {
        throw new Error('Akun perusahaan sedang ditangguhkan (suspended). Hubungi pengelola SaaS.');
      }
      if (!Utils.isTenantSubscriptionActive(tenant)) {
        // Allow tenant_admin to still view billing status, block regular employee check-in
        if (user.role === CONFIG.ROLES.EMPLOYEE) {
          throw new Error('Langganan perusahaan telah berakhir. Hubungi Admin/HR Anda.');
        }
      }
      plan = DB.findOne(master, CONFIG.MASTER_SHEETS.PLANS, 'plan_code', tenant.plan_code);
    }

    const session = DB.withLock(() => {
      DB.updateByField(master, CONFIG.MASTER_SHEETS.USERS, 'user_id', user.user_id, {
        last_login: Utils.nowIso(),
      });
      return AuthSvc._createSession(master, user);
    });

    return AuthSvc._buildAuthResponse(session.token, user, tenant, plan);
  },

  /**
   * Revoke session token.
   */
  logout(token) {
    if (!token) return { loggedOut: true };
    try {
      CacheService.getScriptCache().remove(`sess_${token}`);
    } catch (e) {
      // Ignore cache errors
    }
    DB.withLock(() => {
      const master = DB.getMasterSpreadsheet();
      DB.deleteByField(master, CONFIG.MASTER_SHEETS.SESSIONS, 'token', token);
    });
    return { loggedOut: true };
  },

  /**
   * Return current authenticated session context.
   */
  me(token) {
    const ctx = AuthSvc.requireAuth(token, null, { allowExpiredTenantForAdmin: true });
    return AuthSvc._buildAuthResponse(token, ctx.user, ctx.tenant, ctx.plan);
  },

  /**
   * Verify session token, enforce RBAC roles, and validate tenant subscription status.
   */
  requireAuth(token, allowedRoles, options) {
    const opts = options || {};
    if (!token) {
      const err = new Error('Sesi tidak ditemukan. Silakan login kembali.');
      err.code = 'UNAUTHORIZED';
      throw err;
    }

    const cache = CacheService.getScriptCache();
    const cacheKey = `sess_${token}`;
    let session = null;
    const cached = cache.get(cacheKey);
    if (cached) {
      try {
        session = JSON.parse(cached);
      } catch (e) {
        session = null;
      }
    }

    const master = DB.getMasterSpreadsheet();
    if (!session) {
      session = DB.findOne(master, CONFIG.MASTER_SHEETS.SESSIONS, 'token', token);
      if (session) {
        cache.put(cacheKey, JSON.stringify(session), CONFIG.SESSION_CACHE_SECONDS);
      }
    }

    if (!session) {
      const err = new Error('Sesi tidak valid atau sudah berakhir. Silakan login kembali.');
      err.code = 'UNAUTHORIZED';
      throw err;
    }

    if (new Date(session.expires_at).getTime() < Date.now()) {
      cache.remove(cacheKey);
      const err = new Error('Sesi telah kedaluwarsa. Silakan login kembali.');
      err.code = 'UNAUTHORIZED';
      throw err;
    }

    const user = DB.findOne(master, CONFIG.MASTER_SHEETS.USERS, 'user_id', session.user_id);
    if (!user || !Utils.toBool(user.is_active)) {
      const err = new Error('Akun pengguna tidak aktif.');
      err.code = 'UNAUTHORIZED';
      throw err;
    }

    if (allowedRoles && allowedRoles.length > 0 && allowedRoles.indexOf(user.role) === -1) {
      const err = new Error('Anda tidak memiliki izin untuk mengakses fitur ini.');
      err.code = 'FORBIDDEN';
      throw err;
    }

    let tenant = null;
    let plan = null;
    if (user.role !== CONFIG.ROLES.SUPER_ADMIN) {
      tenant = DB.findOne(master, CONFIG.MASTER_SHEETS.TENANTS, 'tenant_id', user.tenant_id);
      if (!tenant) {
        throw new Error('Tenant tidak ditemukan.');
      }
      if (tenant.status === CONFIG.TENANT_STATUS.SUSPENDED) {
        const err = new Error('Akun perusahaan ditangguhkan.');
        err.code = 'TENANT_SUSPENDED';
        throw err;
      }
      const activeSub = Utils.isTenantSubscriptionActive(tenant);
      if (
        !activeSub &&
        !(opts.allowExpiredTenantForAdmin && user.role === CONFIG.ROLES.TENANT_ADMIN)
      ) {
        const err = new Error(
          'Masa aktif langganan perusahaan telah habis. Silakan perpanjang paket.'
        );
        err.code = 'SUBSCRIPTION_EXPIRED';
        throw err;
      }
      plan = DB.findOne(master, CONFIG.MASTER_SHEETS.PLANS, 'plan_code', tenant.plan_code);
    }

    return {
      token: token,
      user: user,
      tenant: tenant,
      plan: plan,
      tenantSs: tenant ? DB.getTenantSpreadsheet(tenant.tenant_id) : null,
    };
  },

  /**
   * List public SaaS subscription plans for registration page.
   */
  listPublicPlans() {
    const master = DB.getMasterSpreadsheet();
    return DB.getAll(master, CONFIG.MASTER_SHEETS.PLANS).map((p) => ({
      plan_code: p.plan_code,
      name: p.name,
      price_monthly: Number(p.price_monthly) || 0,
      max_employees: Number(p.max_employees) || 10,
      max_branches: Number(p.max_branches) || 1,
      allow_selfie: Utils.toBool(p.allow_selfie),
      allow_geofence: Utils.toBool(p.allow_geofence),
      allow_export: Utils.toBool(p.allow_export),
      description: p.description || '',
    }));
  },

  /**
   * Change password for logged-in user.
   */
  changePassword(ctx, payload) {
    const oldPassword = String(payload.old_password || '');
    const newPassword = String(payload.new_password || '');
    if (newPassword.length < 6) {
      throw new Error('Password baru minimal 6 karakter.');
    }
    const currentHash = Utils.hashPassword(oldPassword, ctx.user.salt, DB.getAppSecret());
    if (!Utils.safeEqual(currentHash, ctx.user.password_hash)) {
      throw new Error('Password lama tidak sesuai.');
    }
    const newSalt = Utils.generateToken().substring(0, 24);
    const newHash = Utils.hashPassword(newPassword, newSalt, DB.getAppSecret());

    DB.withLock(() => {
      const master = DB.getMasterSpreadsheet();
      DB.updateByField(master, CONFIG.MASTER_SHEETS.USERS, 'user_id', ctx.user.user_id, {
        salt: newSalt,
        password_hash: newHash,
      });
    });
    return { updated: true };
  },

  _createSession(master, user) {
    const token = Utils.generateToken();
    const now = Utils.nowIso();
    const session = {
      token: token,
      user_id: user.user_id,
      tenant_id: user.tenant_id || '',
      role: user.role,
      expires_at: Utils.addHoursIso(now, CONFIG.SESSION_TTL_HOURS),
      created_at: now,
    };
    DB.insert(master, CONFIG.MASTER_SHEETS.SESSIONS, session);
    try {
      CacheService.getScriptCache().put(
        `sess_${token}`,
        JSON.stringify(session),
        CONFIG.SESSION_CACHE_SECONDS
      );
    } catch (e) {
      // Cache write failure is non-fatal
    }
    return session;
  },

  _buildAuthResponse(token, user, tenant, plan) {
    return {
      token: token,
      user: {
        user_id: user.user_id,
        email: user.email,
        full_name: user.full_name,
        role: user.role,
        tenant_id: user.tenant_id || '',
        employee_id: user.employee_id || '',
      },
      tenant: tenant
        ? {
            tenant_id: tenant.tenant_id,
            company_name: tenant.company_name,
            slug: tenant.slug,
            plan_code: tenant.plan_code,
            status: tenant.status,
            max_employees: Number(tenant.max_employees) || 0,
            max_branches: Number(tenant.max_branches) || 0,
            expires_at: tenant.expires_at,
            is_subscription_active: Utils.isTenantSubscriptionActive(tenant),
          }
        : null,
      plan: plan
        ? {
            plan_code: plan.plan_code,
            name: plan.name,
            price_monthly: Number(plan.price_monthly) || 0,
            max_employees: Number(plan.max_employees) || 0,
            max_branches: Number(plan.max_branches) || 0,
            allow_selfie: Utils.toBool(plan.allow_selfie),
            allow_geofence: Utils.toBool(plan.allow_geofence),
            allow_export: Utils.toBool(plan.allow_export),
          }
        : null,
    };
  },
};
