const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CONFIG = require('../src/Config.js');
const Utils = require('../src/Utils.js');

test('Haversine distance calculates accurate meters', () => {
  // Same point => 0m
  assert.equal(Utils.calculateDistanceMeters(-6.2088, 106.8456, -6.2088, 106.8456), 0);

  // ~111m north (0.001 degree latitude)
  const dist = Utils.calculateDistanceMeters(-6.2088, 106.8456, -6.2078, 106.8456);
  assert.ok(dist >= 105 && dist <= 115, `Expected ~111m, got ${dist}m`);

  // Invalid coords => Infinity
  assert.equal(Utils.calculateDistanceMeters('invalid', 106, -6.2, 106), Infinity);
});

test('evaluateLateness handles on-time, tolerance, and late arrivals', () => {
  // Shift 09:00 with 15 min tolerance => 09:15 is still on_time
  assert.deepEqual(Utils.evaluateLateness('08:55:00', '09:00', 15), {
    status: 'on_time',
    lateMinutes: 0,
  });
  assert.deepEqual(Utils.evaluateLateness('09:15:00', '09:00', 15), {
    status: 'on_time',
    lateMinutes: 0,
  });
  // 09:20 => 5 minutes late after tolerance
  assert.deepEqual(Utils.evaluateLateness('09:20:00', '09:00', 15), {
    status: 'late',
    lateMinutes: 5,
  });
});

test('calculateWorkDurationMinutes supports regular and overnight shifts', () => {
  assert.equal(Utils.calculateWorkDurationMinutes('09:00:00', '17:30:00'), 510);
  // Overnight shift 22:00 -> 06:00 = 8 hours = 480 min
  assert.equal(Utils.calculateWorkDurationMinutes('22:00:00', '06:00:00'), 480);
});

test('calculateInclusiveDays and countWorkDaysInMonth compute correctly', () => {
  assert.equal(Utils.calculateInclusiveDays('2026-12-01', '2026-12-01'), 1);
  assert.equal(Utils.calculateInclusiveDays('2026-12-01', '2026-12-05'), 5);
  assert.equal(Utils.calculateInclusiveDays('2026-12-05', '2026-12-01'), 0);

  // December 2026 Mon-Fri count = 23 days
  assert.equal(Utils.countWorkDaysInMonth('2026-12', '1,2,3,4,5'), 23);
});

test('hashPassword and safeEqual verify credentials deterministically', () => {
  const hash1 = Utils.hashPassword('Secret123!', 'salt_abc', 'pepper_xyz');
  const hash2 = Utils.hashPassword('Secret123!', 'salt_abc', 'pepper_xyz');
  const hashWrong = Utils.hashPassword('Wrong123!', 'salt_abc', 'pepper_xyz');

  assert.equal(hash1.length, 64);
  assert.equal(Utils.safeEqual(hash1, hash2), true);
  assert.equal(Utils.safeEqual(hash1, hashWrong), false);
});

test('toCsv properly escapes commas, quotes, and newlines', () => {
  const csv = Utils.toCsv(
    [
      { key: 'name', label: 'Nama' },
      { key: 'note', label: 'Catatan' },
    ],
    [{ name: 'Budi, S.T.', note: 'Hadir "tepat waktu"' }]
  );
  assert.equal(csv, 'Nama,Catatan\r\n"Budi, S.T.","Hadir ""tepat waktu"""');
});

test('isTenantSubscriptionActive validates status and expiration date', () => {
  const now = new Date('2026-12-18T00:00:00Z');
  assert.equal(
    Utils.isTenantSubscriptionActive({ status: 'active', expires_at: '2026-12-31T00:00:00Z' }, now),
    true
  );
  assert.equal(
    Utils.isTenantSubscriptionActive({ status: 'trial', expires_at: '2026-12-19T00:00:00Z' }, now),
    true
  );
  assert.equal(
    Utils.isTenantSubscriptionActive({ status: 'active', expires_at: '2026-12-01T00:00:00Z' }, now),
    false
  );
  assert.equal(
    Utils.isTenantSubscriptionActive({ status: 'suspended', expires_at: '2027-01-01T00:00:00Z' }, now),
    false
  );
});

test('All GAS server .js files parse cleanly together in shared global V8 scope', () => {
  const srcDir = path.join(__dirname, '..', 'src');
  const jsFiles = fs.readdirSync(srcDir).filter((f) => f.endsWith('.js')).sort();
  assert.ok(jsFiles.length >= 10, 'Expected all GAS backend modules in src/');

  // Simulate Google Apps Script shared global scope to catch syntax errors or top-level redeclarations
  const ctx = vm.createContext({ console });
  for (const file of jsFiles) {
    const code = fs.readFileSync(path.join(srcDir, file), 'utf8');
    assert.doesNotThrow(() => {
      vm.runInContext(code, ctx, { filename: file });
    }, `Failed to load ${file} into shared GAS global scope`);
  }

  // Verify required Apps Script entrypoints exist globally
  assert.equal(typeof ctx.doGet, 'function');
  assert.equal(typeof ctx.doPost, 'function');
  assert.equal(typeof ctx.apiRequest, 'function');
  assert.equal(typeof ctx.setupMasterDatabase, 'function');
  assert.equal(typeof ctx.setupDailyTriggers, 'function');
  assert.equal(typeof ctx.runDailyMaintenance, 'function');
  assert.ok(CONFIG.DEFAULT_PLANS.length >= 3);
});
