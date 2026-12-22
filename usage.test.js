const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findBin, loadShellPath, parseClaude, parseCodex, parseGrok, parseSessions } = require('./usage');

const claude = (response) => ({ response: { response } });

test('claude: known windows, skips empty ones', () => {
  const r = parseClaude(claude({ rate_limits_available: true, rate_limits: {
    five_hour: { utilization: 0, resets_at: '2026-12-22T20:00:00Z' }, seven_day: { utilization: 42, resets_at: null }, seven_day_opus: null } }));
  assert.deepStrictEqual(r, [
    { label: '5 hours', percent: 0, resetsAt: Date.parse('2026-12-22T20:00:00Z') },
    { label: 'Week', percent: 42, resetsAt: null }]);
});
test('claude: expired login and API key are errors, not 0%', () => {
  assert.throws(() => parseClaude(claude({ rate_limits_available: true, rate_limits: null })), /auth login/);
  assert.throws(() => parseClaude(claude({ rate_limits_available: false, rate_limits: null })), /No plan limits/);
});
test('codex: seconds become ms, missing window is skipped', () => {
  assert.deepStrictEqual(parseCodex({ id: 2, result: { rateLimits: { primary: { usedPercent: 7, windowDurationMins: 300, resetsAt: 1797980914 }, secondary: null } } }),
    [{ label: '5 hours', percent: 7, resetsAt: 1797980914000 }]);
  assert.throws(() => parseCodex({ id: 2, error: { message: 'x' } }), /codex login/);
});
test('grok: ok and unavailable', () => {
  assert.deepStrictEqual(parseGrok({ status: 'ok', usedPercent: 12.5, period: 'weekly', resetsAt: '2026-12-28T00:00:00Z' }),
    [{ label: 'Week', percent: 12.5, resetsAt: Date.parse('2026-12-28T00:00:00Z') }]);
  assert.throws(() => parseGrok({ status: 'modelEndpoint' }), /grok login/);
});

test('sessions: who needs you, who is working, and not our own usage query', () => {
  const cwd = path.join('work', 'shop');
  const show = (s) => parseSessions([{ name: 'A', cwd, ...s }]).map((x) => `${x.name} ${x.doing}: ${x.text}`).join();
  assert.strictEqual(show({ status: 'busy' }), 'A working: working');
  assert.strictEqual(show({ status: 'idle', name: undefined }), 'shop idle: idle');
  assert.strictEqual(show({ status: 'waiting', waitingFor: 'permission prompt' }), 'A waiting: needs you: permission');
  assert.strictEqual(show({ state: 'blocked', status: 'idle' }), 'A waiting: needs you');
  assert.strictEqual(show({ state: 'working' }), 'A working: working'); // between steps, no process
  assert.strictEqual(show({ status: 'idle', cwd: fs.realpathSync.native(os.tmpdir()) }), '');
});

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agent-usage-'));
const ext = process.platform === 'win32' ? '.exe' : '';

test('findBin: only real files count, and a hand-picked file wins while it exists', () => {
  const dir = temp(), grok = path.join(dir, `grok${ext}`), mine = path.join(dir, 'mine');
  fs.writeFileSync(grok, ''); fs.writeFileSync(mine, '');
  fs.mkdirSync(path.join(dir, `claude${ext}`)); // a folder with the tool's name is not the tool
  assert.strictEqual(findBin('grok', undefined, [dir]), grok);
  assert.strictEqual(findBin('claude', undefined, [dir]), undefined);
  assert.strictEqual(findBin('grok', mine, [dir]), mine);
  assert.strictEqual(findBin('grok', path.join(dir, 'gone'), [dir]), grok);
});
test('loadShellPath: finds tools only the shell knows, despite greetings and background jobs', { skip: !!ext }, async () => {
  const dir = temp(), sh = path.join(dir, 'sh');
  fs.writeFileSync(path.join(dir, 'only-in-shell'), '');
  fs.writeFileSync(sh, `#!/bin/sh\necho "welcome back"\nsleep 20 &\necho "MANPATH=/no"\necho "PATH=${dir}:/usr/bin"\nwait\n`, { mode: 0o755 });
  const start = Date.now();
  await loadShellPath(sh);
  assert.ok(Date.now() - start < 3000);
  assert.strictEqual(findBin('only-in-shell'), path.join(dir, 'only-in-shell'));
  await loadShellPath('/no/such/shell'); // must not throw
});
