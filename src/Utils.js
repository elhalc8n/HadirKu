/**
 * Pure utility functions (compatible with both Google Apps Script V8 and Node.js tests).
 */
const Utils = {
  /**
   * Generate short prefixed ID, e.g. TNT-A1B2C3D4
   */
  generateId(prefix) {
    let raw = '';
    if (typeof Utilities !== 'undefined' && Utilities.getUuid) {
      raw = Utilities.getUuid().replace(/-/g, '').substring(0, 12).toUpperCase();
    } else {
      raw =
        Date.now().toString(36).toUpperCase() +
        Math.random().toString(36).substring(2, 8).toUpperCase();
    }
    return prefix ? `${prefix}-${raw}` : raw;
  },

  /**
   * Generate cryptographically random token for session or salt.
   */
  generateToken() {
    if (typeof Utilities !== 'undefined' && Utilities.getUuid) {
      return (
        Utilities.getUuid().replace(/-/g, '') +
        Utilities.getUuid().replace(/-/g, '')
      );
    }
    return (
      Math.random().toString(36).substring(2) +
      Date.now().toString(36) +
      Math.random().toString(36).substring(2)
    );
  },

  /**
   * Compute SHA-256 hex digest using GAS Utilities (or Node crypto fallback for tests).
   */
  sha256(text) {
    if (typeof Utilities !== 'undefined' && Utilities.computeDigest) {
      const digest = Utilities.computeDigest(
        Utilities.DigestAlgorithm.SHA_256,
        String(text),
        Utilities.Charset.UTF_8
      );
      return digest
        .map((b) => {
          const v = b < 0 ? b + 256 : b;
          return (v < 16 ? '0' : '') + v.toString(16);
        })
        .join('');
    }
    // Node.js fallback for unit testing
    // eslint-disable-next-line global-require
    const crypto = require('crypto');
    return crypto.createHash('sha256').update(String(text)).digest('hex');
  },

  /**
   * Hash password with per-user salt + optional app pepper.
   */
  hashPassword(password, salt, pepper) {
    const p = pepper || '';
    return Utils.sha256(`${salt}:${password}:${p}`);
  },

  /**
   * Constant-time string comparison.
   */
  safeEqual(a, b) {
    const strA = String(a || '');
    const strB = String(b || '');
    if (strA.length !== strB.length) return false;
    let diff = 0;
    for (let i = 0; i < strA.length; i += 1) {
      diff |= strA.charCodeAt(i) ^ strB.charCodeAt(i);
    }
    return diff === 0;
  },

  /**
   * Slugify company name into URL-safe lowercase slug.
   */
  slugify(text) {
    return String(text || '')
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .substring(0, 48);
  },

  /**
   * Current ISO timestamp string.
   */
  nowIso() {
    return new Date().toISOString();
  },

  /**
   * Format Date into YYYY-MM-DD in target timezone (default Asia/Jakarta).
   */
  formatDate(dateObj, tz) {
    const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
    const timezone = tz || (typeof CONFIG !== 'undefined' ? CONFIG.TIMEZONE : 'Asia/Jakarta');
    if (typeof Utilities !== 'undefined' && Utilities.formatDate) {
      return Utilities.formatDate(d, timezone, 'yyyy-MM-dd');
    }
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(d);
    const map = {};
    parts.forEach((p) => {
      map[p.type] = p.value;
    });
    return `${map.year}-${map.month}-${map.day}`;
  },

  /**
   * Format Date into HH:mm:ss in target timezone.
   */
  formatTime(dateObj, tz) {
    const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
    const timezone = tz || (typeof CONFIG !== 'undefined' ? CONFIG.TIMEZONE : 'Asia/Jakarta');
    if (typeof Utilities !== 'undefined' && Utilities.formatDate) {
      return Utilities.formatDate(d, timezone, 'HH:mm:ss');
    }
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(d);
    const map = {};
    parts.forEach((p) => {
      map[p.type] = p.value;
    });
    return `${map.hour}:${map.minute}:${map.second}`;
  },

  /**
   * Add days to a Date and return ISO string.
   */
  addDaysIso(baseDate, days) {
    const d = baseDate ? new Date(baseDate) : new Date();
    d.setTime(d.getTime() + Number(days) * 24 * 60 * 60 * 1000);
    return d.toISOString();
  },

  /**
   * Add hours to a Date and return ISO string.
   */
  addHoursIso(baseDate, hours) {
    const d = baseDate ? new Date(baseDate) : new Date();
    d.setTime(d.getTime() + Number(hours) * 60 * 60 * 1000);
    return d.toISOString();
  },

  /**
   * Calculate Haversine distance in meters between two GPS coordinates.
   */
  calculateDistanceMeters(lat1, lng1, lat2, lng2) {
    const p1 = Number(lat1);
    const l1 = Number(lng1);
    const p2 = Number(lat2);
    const l2 = Number(lng2);
    if ([p1, l1, p2, l2].some((v) => Number.isNaN(v))) {
      return Infinity;
    }
    const R = 6371000; // Earth radius in meters
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(p2 - p1);
    const dLng = toRad(l2 - l1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(p1)) *
        Math.cos(toRad(p2)) *
        Math.sin(dLng / 2) *
        Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Math.round(R * c);
  },

  /**
   * Parse "HH:mm" or "HH:mm:ss" into minutes from midnight.
   */
  timeToMinutes(timeStr) {
    const match = String(timeStr || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!match) return null;
    const h = Number(match[1]);
    const m = Number(match[2]);
    if (h < 0 || h > 23 || m < 0 || m > 59) return null;
    return h * 60 + m;
  },

  /**
   * Calculate lateness status and late minutes relative to shift start_time + tolerance.
   * @param {string} checkInTimeStr "HH:mm:ss"
   * @param {string} shiftStartStr "HH:mm"
   * @param {number} toleranceMin
   * @returns {{ status: 'on_time'|'late', lateMinutes: number }}
   */
  evaluateLateness(checkInTimeStr, shiftStartStr, toleranceMin) {
    const checkMin = Utils.timeToMinutes(checkInTimeStr);
    const shiftMin = Utils.timeToMinutes(shiftStartStr);
    if (checkMin === null || shiftMin === null) {
      return { status: 'on_time', lateMinutes: 0 };
    }
    const tol = Math.max(0, Number(toleranceMin) || 0);
    const diff = checkMin - (shiftMin + tol);
    if (diff > 0) {
      return { status: 'late', lateMinutes: diff };
    }
    return { status: 'on_time', lateMinutes: 0 };
  },

  /**
   * Calculate work duration in minutes between check-in and check-out times ("HH:mm:ss").
   * Supports overnight shifts crossing midnight.
   */
  calculateWorkDurationMinutes(checkInTimeStr, checkOutTimeStr) {
    const start = Utils.timeToMinutes(checkInTimeStr);
    const end = Utils.timeToMinutes(checkOutTimeStr);
    if (start === null || end === null) return 0;
    let diff = end - start;
    if (diff < 0) {
      diff += 24 * 60; // overnight shift
    }
    return diff;
  },

  /**
   * Calculate inclusive days between YYYY-MM-DD start and end dates.
   */
  calculateInclusiveDays(startDateStr, endDateStr) {
    const start = new Date(`${startDateStr}T00:00:00Z`);
    const end = new Date(`${endDateStr}T00:00:00Z`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      return 0;
    }
    const diff = Math.floor((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000));
    return diff >= 0 ? diff + 1 : 0;
  },

  /**
   * Count total working days in YYYY-MM according to work_days CSV (e.g. "1,2,3,4,5" where 1=Mon..7=Sun).
   */
  countWorkDaysInMonth(yearMonth, workDaysCsv) {
    const match = String(yearMonth || '').match(/^(\d{4})-(\d{2})$/);
    if (!match) return 0;
    const year = Number(match[1]);
    const month = Number(match[2]); // 1-12
    const allowed = new Set(
      String(workDaysCsv || '1,2,3,4,5')
        .split(',')
        .map((x) => Number(x.trim()))
        .filter((x) => x >= 1 && x <= 7)
    );
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    let count = 0;
    for (let day = 1; day <= daysInMonth; day += 1) {
      const jsDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0=Sun..6=Sat
      const isoDay = jsDay === 0 ? 7 : jsDay;
      if (allowed.has(isoDay)) count += 1;
    }
    return count;
  },

  /**
   * Safely escape a CSV cell value.
   */
  escapeCsvCell(value) {
    const str = value === null || value === undefined ? '' : String(value);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  },

  /**
   * Convert array of objects to CSV string.
   */
  toCsv(headers, rows) {
    const headerLine = headers.map((h) => Utils.escapeCsvCell(h.label || h.key)).join(',');
    const bodyLines = rows.map((row) =>
      headers.map((h) => Utils.escapeCsvCell(row[h.key])).join(',')
    );
    return [headerLine, ...bodyLines].join('\r\n');
  },

  /**
   * Escape HTML special characters for safe PDF/template interpolation.
   */
  escapeHtml(text) {
    return String(text === null || text === undefined ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  /**
   * Parse boolean stored in Google Sheets (boolean, 'true', 'TRUE', 1).
   */
  toBool(val) {
    if (typeof val === 'boolean') return val;
    const s = String(val || '').trim().toLowerCase();
    return s === 'true' || s === '1' || s === 'yes';
  },

  /**
   * Normalize date/cell values returned by Google Sheets to plain JSON-safe primitives.
   */
  normalizeCell(val) {
    if (val instanceof Date) {
      return val.toISOString();
    }
    return val;
  },

  /**
   * Validate email format.
   */
  isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
  },

  /**
   * Check whether a tenant subscription is currently active (not suspended and not expired).
   */
  isTenantSubscriptionActive(tenant, nowDate) {
    if (!tenant) return false;
    const allowedStatus = tenant.status === 'active' || tenant.status === 'trial';
    if (!allowedStatus) return false;
    if (!tenant.expires_at) return true;
    const now = nowDate ? new Date(nowDate) : new Date();
    const exp = new Date(tenant.expires_at);
    if (Number.isNaN(exp.getTime())) return false;
    return exp.getTime() >= now.getTime();
  },
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Utils;
}
