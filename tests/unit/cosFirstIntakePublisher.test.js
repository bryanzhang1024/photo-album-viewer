/** @jest-environment node */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { publish } = require('../../scripts/publish-cos-first-intake.cjs');

test('publishes a batch once and preserves the existing ledger on conflicting retries', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'intake-publish-'));
  try {
    const file = path.join(dir, 'intake.json');
    const entry = { id: 'set-1', date: '2026-11-05', source: 'verified receipt' };
    expect(publish(file, [entry])).toEqual({ added: 1, total: 1 });
    expect(publish(file, [entry])).toEqual({ added: 0, total: 1 });
    const before = fs.readFileSync(file, 'utf8');
    expect(() => publish(file, [{ ...entry, date: '2026-11-06' }])).toThrow('set-1');
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
