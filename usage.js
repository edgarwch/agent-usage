// Asks each vendor's own signed-in CLI for plan limits. Never reads tokens or cookies.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const win = process.platform === 'win32';
const home = os.homedir();
const tmp = fs.realpathSync.native(os.tmpdir()); // where the tools are run, spelled the way they report it

// Usual install places, for when loadShellPath finds nothing.
const dirs = [
  ...(process.env.PATH || '').split(path.delimiter),
  path.join(home, '.local/bin'),
  path.join(home, '.grok/bin'),
  path.join(home, '.npm-global/bin'),
  ...(win
    ? [path.join(process.env.APPDATA || home, 'npm')]
    : ['/opt/homebrew/bin', '/usr/local/bin', '/Applications/Codex.app/Contents/Resources', '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS']),
].filter(Boolean);

// Apps started from the desktop do not get the shell's PATH (nvm, volta, ...), so ask the login shell once.
function loadShellPath(sh = os.userInfo().shell) {
  if (win || !sh) return Promise.resolve();
  return new Promise((resolve) => {
    // detached: an interactive shell must not grab the terminal the app was started from.
    const child = spawn(sh, ['-ilc', 'env'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const done = () => { clearTimeout(timer); child.stdout.destroy(); child.kill('SIGKILL'); resolve(); };
    const timer = setTimeout(done, 5000);
    let out = '';
    child.on('error', done).on('close', done);
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      out += chunk;
      const found = /^PATH=(.*)\n/m.exec(out);
      if (!found) return;
      dirs.unshift(...found[1].split(':').filter(Boolean));
      done();
    });
  });
}

// `chosen` is a file the user picked by hand.
function findBin(name, chosen, places = dirs) {
  const files = places.flatMap((dir) => (win ? ['.exe', '.cmd'] : ['']).map((ext) => path.join(dir, name + ext)));
  return [chosen, ...files].find((file) => file && fs.existsSync(file) && fs.statSync(file).isFile());
}

// Runs a CLI, optionally sends JSON lines, resolves with the reply whose id matches (or all of stdout).
function ask(bin, args, { send, isReply, timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const shell = bin.endsWith('.cmd'); // Windows npm shims only run through a shell; args are constants
    const child = spawn(shell ? `"${bin}"` : bin, args, {
      shell,
      windowsHide: true,
      cwd: tmp,
      env: { ...process.env, PATH: [path.dirname(bin), ...dirs].join(path.delimiter) },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let out = '';
    const done = (fn, value) => {
      clearTimeout(timer);
      if (child.exitCode === null && child.pid) {
        if (win) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {});
        else child.kill();
      }
      fn(value);
    };
    const timer = setTimeout(() => done(reject, new Error('Timed out')), timeout);
    child.on('error', () => done(reject, new Error('Could not start its command-line tool')));
    child.stdin.on('error', () => {}); // the CLI may exit before reading
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      out += chunk;
      if (!isReply) return;
      const lines = out.split('\n');
      out = lines.pop();
      for (const line of lines) {
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (isReply(msg)) return done(resolve, msg);
      }
    });
    child.on('close', () => {
      if (isReply) return done(reject, new Error('No answer from the CLI'));
      try { done(resolve, JSON.parse(out)); } catch { done(reject, new Error('Unexpected answer from the CLI')); }
    });
    if (send) child.stdin.write(send.map((m) => JSON.stringify(m) + '\n').join(''));
    else child.stdin.end();
  });
}

const toMs = (t) => (typeof t === 'number' ? t * 1000 : Date.parse(t)) || null;

function parseClaude(msg) {
  const r = msg.response?.response;
  if (r?.rate_limits_available === false) throw new Error('No plan limits. Sign in with: claude auth login');
  if (!r?.rate_limits) throw new Error('Limits unavailable. If this persists, run: claude auth login');
  const names = { five_hour: '5 hours', seven_day: 'Week', seven_day_opus: 'Week, Opus', seven_day_sonnet: 'Week, Sonnet' };
  return Object.entries(names)
    .filter(([key]) => r.rate_limits[key]?.utilization != null)
    .map(([key, label]) => ({ label, percent: r.rate_limits[key].utilization, resetsAt: toMs(r.rate_limits[key].resets_at) }));
}

// Leaves out our own usage query, which Claude lists as a session too.
// shortcut: this also hides a session you start in the temp folder itself, compare process ids if anyone does.
// Background sessions have a `state`, which also knows about questions asked in plain text.
const parseSessions = (rows) => rows.filter((s) => s.cwd !== tmp).map((s) => {
  const name = s.name || path.basename(s.cwd);
  if (s.state === 'blocked' || s.status === 'waiting') {
    const why = s.waitingFor?.split(' ')[0]; // "permission prompt", "input needed", ...: one word leaves room for the name
    return { name, doing: 'waiting', text: why ? `needs you: ${why}` : 'needs you' };
  }
  if (s.state === 'working' || s.status === 'busy') return { name, doing: 'working', text: 'working' };
  return { name, doing: 'idle', text: 'idle' };
});

function windowName(mins) {
  if (mins === 10080) return 'Week';
  if (!mins) return 'Limit';
  return mins % 1440 === 0 ? `${mins / 1440} days` : `${Math.round(mins / 60)} hours`;
}

function parseCodex(msg) {
  if (msg.error) throw new Error('Limits unavailable. If this persists, run: codex login');
  const { primary, secondary } = msg.result.rateLimits;
  return [primary, secondary].filter(Boolean)
    .map((w) => ({ label: windowName(w.windowDurationMins), percent: w.usedPercent, resetsAt: toMs(w.resetsAt) }));
}

function parseGrok(r) {
  if (r.status !== 'ok' || !Number.isFinite(r.usedPercent)) throw new Error('Limits unavailable. If this persists, run: grok login');
  return [{ label: r.period === 'weekly' ? 'Week' : r.period || 'Limit', percent: r.usedPercent, resetsAt: toMs(r.resetsAt) }];
}

const agents = [
  {
    name: 'Claude', bin: 'claude',
    // Empty setting sources and strict MCP: polling must not fire the user's hooks or start MCP servers.
    read: async (bin) => parseClaude(await ask(bin,
      ['-p', '--setting-sources=', '--strict-mcp-config', '--no-session-persistence', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
      {
        send: [{ type: 'control_request', request_id: 'usage', request: { subtype: 'get_usage', skip_behaviors: true } }],
        isReply: (m) => m.type === 'control_response' && m.response?.request_id === 'usage',
      })),
    sessions: async (bin) => parseSessions(await ask(bin, ['agents', '--json'])),
  },
  {
    name: 'ChatGPT / Codex', bin: 'codex',
    read: async (bin) => parseCodex(await ask(bin, ['app-server'], {
      send: [
        { id: 1, method: 'initialize', params: { clientInfo: { name: 'agent-usage', version: '0.1.0' } } },
        { method: 'initialized' },
        { id: 2, method: 'account/rateLimits/read' },
      ],
      isReply: (m) => m.id === 2,
    })),
  },
  { name: 'Grok', bin: 'grok', read: async (bin) => parseGrok(await ask(bin, ['usage', '--json'])) },
];

async function readAgent({ name, read }, file) {
  try {
    const limits = await read(file);
    return limits.length ? { name, limits } : { name, note: 'No limits reported' };
  } catch (e) {
    return { name, note: e.message };
  }
}

module.exports = { agents, findBin, loadShellPath, readAgent, parseClaude, parseCodex, parseGrok, parseSessions };
