const { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, screen, shell, Tray } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { agents, findBin, loadShellPath, readAgent } = require('./usage');

// Claude's usage endpoint answers 429 when asked too often.
const REFRESH_MS = 10 * 60 * 1000;
const PEEK_MS = 10 * 1000; // each look costs 0.1 s of processor time
const WIDTH = 320;
const settingsFile = path.join(app.getPath('userData'), 'settings.json');
const myThemes = path.join(app.getPath('userData'), 'themes');

// hidden: agents the user switched off. paths: tools the user located by hand.
const settings = { theme: 'System', hidden: [], paths: {} };
try { Object.assign(settings, JSON.parse(fs.readFileSync(settingsFile, 'utf8'))); } catch { /* first start */ }
const save = () => fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));

const cards = {}, reading = {}, sessions = {}; // all by agent.bin
let win, tray, updated, quitting, nextPeek;

const bin = (agent) => findBin(agent.bin, settings.paths[agent.bin]);
const watched = () => agents.filter((a) => !settings.hidden.includes(a.bin) && bin(a));
const js = (code) => win.webContents.executeJavaScript(code);
const show = () => { win?.show(); win?.focus(); };

function trayIcon() {
  const size = 32, px = Buffer.alloc(size * size * 4);
  for (const [x0, top] of [[4, 16], [13, 5], [22, 11]])
    for (let y = top; y < 28; y++)
      for (let x = x0; x < x0 + 6; x++) px.set([128, 128, 128, 255], (y * size + x) * 4);
  const icon = nativeImage.createFromBitmap(px, { width: size, height: size, scaleFactor: 2 });
  icon.setTemplateImage(true);
  return icon;
}

// Makes the window as tall as its content, without leaving the screen.
function fit(height) {
  const { x, y, height: old } = win.getBounds();
  const area = screen.getDisplayMatching(win.getBounds()).workArea;
  height = Math.min(height, area.height);
  if (height !== old) win.setBounds({ x, y: Math.max(area.y, Math.min(y, area.y + area.height - height)), width: WIDTH, height });
  setTimeout(() => win.invalidateShadow?.(), 100); // macOS keeps the old outline's shadow otherwise
}

// Brings the window in line with the current state.
async function paint() {
  const shown = watched().map((a) => ({ ...(cards[a.bin] ?? { name: a.name, note: 'Checking…' }), sessions: sessions[a.bin] }));
  fit(await js(`render(${JSON.stringify({ cards: shown, busy: Object.keys(reading).length > 0, updated })})`));
}

// Does the same for the tray and its menu too.
async function draw() {
  const percents = (a) => cards[a.bin]?.limits?.map((l) => `${Math.round(l.percent)}%`).join(' / ') || '–';
  tray.setToolTip(watched().map((a) => `${a.name}: ${percents(a)}`).join('\n') || 'Agent Usage');
  tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Show', click: show }, { label: 'Refresh', click: refresh }, { type: 'separator' }, ...options()]));
  await paint();
}

// Looks at what running sessions are doing, for tools that can tell. Stops while the window is hidden.
async function peek() {
  clearTimeout(nextPeek);
  if (!win.isVisible()) return;
  for (const a of watched().filter((a) => a.sessions)) {
    const now = await a.sessions(bin(a)).catch(() => []); // an older CLI cannot tell
    if (JSON.stringify(now) === JSON.stringify(sessions[a.bin])) continue;
    sessions[a.bin] = now;
    paint();
  }
  nextPeek = setTimeout(peek, PEEK_MS);
}

const read = (agent) => reading[agent.bin] ??= readAgent(agent, bin(agent))
  .then((card) => { cards[agent.bin] = card; })
  .finally(() => { delete reading[agent.bin]; });

async function refresh() {
  const all = Promise.all(watched().map(read));
  draw();
  peek();
  await all;
  updated = Date.now();
  draw();
}

async function watch(agent) {
  if (!bin(agent)) {
    const message = `${agent.name} was not found. Choose its command-line tool (${agent.bin}) to watch it.`;
    const { filePaths: [file] } = await dialog.showOpenDialog({ title: message, message, properties: ['openFile', 'showHiddenFiles', 'treatPackageAsDirectory'] });
    if (!file) return;
    settings.paths[agent.bin] = file;
  }
  settings.hidden = settings.hidden.filter((b) => b !== agent.bin);
  save();
  const done = read(agent);
  draw();
  await done;
  draw();
}

function unwatch(agent) {
  settings.hidden.push(agent.bin);
  delete settings.paths[agent.bin]; // so a wrongly chosen file can be chosen again
  save();
  draw();
}

// A theme is one CSS file. The user's folder wins over the built-in one.
function themes() {
  fs.mkdirSync(myThemes, { recursive: true });
  return Object.fromEntries([path.join(__dirname, 'themes'), myThemes].flatMap((dir) => fs.readdirSync(dir)
    .filter((f) => f.endsWith('.css')).map((f) => [path.parse(f).name, path.join(dir, f)])));
}

async function useTheme(name) {
  const all = themes();
  settings.theme = all[name] ? name : 'System';
  save();
  // The query makes the page read the file again after an edit.
  await js(`setTheme(${JSON.stringify(`${pathToFileURL(all[settings.theme])}?${Date.now()}`)})`);
  await draw();
}

// Copies the current theme to the user's folder, unless it is already theirs, and shows the file.
async function makeTheme() {
  let file = themes()[settings.theme];
  if (path.dirname(file) !== myThemes) {
    const name = `My ${settings.theme}`, copy = path.join(myThemes, `${name}.css`);
    if (!fs.existsSync(copy)) fs.writeFileSync(copy, fs.readFileSync(file));
    file = copy;
    await useTheme(name);
  }
  shell.showItemInFolder(file);
}

function options() {
  const found = agents.filter(bin), missing = agents.filter((a) => !bin(a));
  return [
    { label: 'Agents', submenu: [
      ...found.map((a) => ({ label: a.name, type: 'checkbox', checked: !settings.hidden.includes(a.bin), click: (item) => (item.checked ? watch(a) : unwatch(a)) })),
      { type: 'separator' },
      ...missing.map((a) => ({ label: `Add ${a.name}…`, click: () => watch(a) })),
    ] },
    { label: 'Theme', submenu: [
      ...Object.keys(themes()).map((name) => ({ label: name, type: 'radio', checked: name === settings.theme, click: () => useTheme(name) })),
      { type: 'separator' },
      { label: 'Make your own…', click: makeTheme },
    ] },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ];
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', show); // the way back on Linux desktops without a tray
  app.on('activate', () => { if (updated) show(); }); // also fires at launch, before there is anything to show
  app.on('before-quit', () => { quitting = true; });
  ipcMain.on('refresh', refresh);
  ipcMain.on('hide', () => win.hide());
  ipcMain.on('menu', () => Menu.buildFromTemplate(options()).popup({ window: win }));
  app.whenReady().then(() => {
    const shellPath = loadShellPath();
    // No frame and a see-through window, so that a theme decides the shape as well.
    // shortcut: see-through areas still catch clicks, use setIgnoreMouseEvents if a theme leaves large gaps.
    win = new BrowserWindow({ width: WIDTH, height: 300, show: false, frame: false, transparent: true, roundedCorners: false, resizable: false, maximizable: false, fullscreenable: false, alwaysOnTop: true, title: 'Agent Usage', webPreferences: { preload: path.join(__dirname, 'preload.js') } });
    win.on('show', peek);
    win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
    tray = new Tray(trayIcon());
    tray.on('click', show); // Windows and Linux; on macOS a click opens the menu
    win.webContents.on('did-finish-load', async () => {
      await useTheme(settings.theme);
      win.show();
      await shellPath;
      refresh();
    });
    win.loadFile('index.html');
    setInterval(refresh, REFRESH_MS);
  });
}
