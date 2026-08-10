const { app, BrowserWindow, Tray, Menu, ipcMain, Notification, shell, nativeImage, dialog, screen, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');

const APP_VERSION = require('../../package.json').version;
// 更新服务器走 GitHub Releases（electron-updater），仓库为 gbw-bo/sentence-master。

let mainWindow = null;
let tray = null;
let isQuitting = false;
let reminderTimer = null;

/* ---------------- 数据存储 ----------------
   USER_DATA 是系统固定的应用数据根目录（永不迁移，存放崩溃标记与配置）。
   真正的学习数据文件 sm-data.json 默认就放在 USER_DATA 下；用户可在设置里
   把它改到任意目录（自定义 dataDir 记录在 USER_DATA 的 sm-config.json 中），
   改地址时旧数据会自动迁移过去。                                  */
const USER_DATA = app.getPath('userData');
const CONFIG_FILE = path.join(USER_DATA, 'sm-config.json');
const WIN_STATE_FILE = path.join(USER_DATA, 'sm-window.json');

// 解析当前学习数据所在目录：优先用用户自定义的 dataDir，否则用默认 USER_DATA
function getDataDir() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const c = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      if (c && c.dataDir && fs.existsSync(c.dataDir) && fs.statSync(c.dataDir).isDirectory()) {
        return c.dataDir;
      }
    }
  } catch (e) {}
  return USER_DATA;
}
function getDataFile() { return path.join(getDataDir(), 'sm-data.json'); }

/* ---------------- 显卡自愈：上次启动崩溃则自动切软件渲染 ----------------
   某些机器（老显卡 / 驱动异常 / 远程桌面 / 虚拟机）GPU 子进程起不来，
   Electron 会直接 FATAL 退出导致"双击没反应"。这里做自动降级：
   启动时写标记，窗口加载成功后删标记；下次启动若发现标记仍在，
   说明上次没能撑到窗口加载，就自动禁用硬件加速再启动。            */
const BOOT_FLAG = path.join(USER_DATA, '.booting');
const SOFT_FLAG = path.join(USER_DATA, '.software-render');
// 连续 2 次启动失败才降级，避免"被任务管理器强杀 / 关机"这类误判
let bootFails = 0;
try {
  if (!fs.existsSync(USER_DATA)) fs.mkdirSync(USER_DATA, { recursive: true });
  if (fs.existsSync(BOOT_FLAG)) {
    bootFails = parseInt(fs.readFileSync(BOOT_FLAG, 'utf8').split('|')[1] || '0', 10) + 1;
    if (bootFails >= 2 && !fs.existsSync(SOFT_FLAG)) {
      fs.writeFileSync(SOFT_FLAG, 'auto');   // 连续两次没撑到窗口加载 → 转软件渲染
    }
  }
} catch (e) {}

if (fs.existsSync(SOFT_FLAG)) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-gpu-compositing');
}
app.commandLine.appendSwitch('disable-gpu-sandbox');

// 注意：启动标记必须在拿到单实例锁之后再写（见文件末尾），
// 否则"重复双击图标"这种正常场景会残留标记，被误判成崩溃。
function markBooting() {
  try { fs.writeFileSync(BOOT_FLAG, Date.now() + '|' + bootFails); } catch (e) {}
}
function clearBootFlag() {
  try { if (fs.existsSync(BOOT_FLAG)) fs.unlinkSync(BOOT_FLAG); } catch (e) {}
}

const DEFAULT_DATA = {
  version: 1,
  settings: {
    dailyGoal: 1,            // 每日目标：学会几个句式
    autoLaunch: true,        // 开机自启
    remindEnabled: true,     // 每日提醒
    remindTime: '22:00',     // 提醒时间（默认每晚 22:00 催促打卡）
    minimizeToTray: true,    // 关闭时最小化到托盘
    showOnLaunch: true,      // 开机启动时显示窗口
    theme: 'system',         // 外观主题：system / light / dark
    transparency: 100        // 模块透明度（100=最实，30=最透）
  },
  progress: {},              // { s01: { status, ease, interval, due, reps, lapses, lastReview, learnedAt } }
  history: [],               // [{ date, learned: [id], reviewed: n }]
  writings: {},              // { s01: "我造的句子" }
  streak: { current: 0, best: 0, lastDate: '' },
  todayPlan: { date: '', ids: [], doneIds: [] }
};

function readData() {
  try {
    const f = getDataFile();
    if (fs.existsSync(f)) {
      const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
      return Object.assign({}, DEFAULT_DATA, raw, {
        settings: Object.assign({}, DEFAULT_DATA.settings, raw.settings || {})
      });
    }
  } catch (e) { console.error('读取数据失败', e); }
  return JSON.parse(JSON.stringify(DEFAULT_DATA));
}

function writeData(data) {
  try {
    const dir = getDataDir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(getDataFile(), JSON.stringify(data, null, 2), 'utf8');
    return true;
  } catch (e) { console.error('写入数据失败', e); return false; }
}

/* ---------------- 学习数据目录迁移 ----------------
   把当前 sm-data.json 复制（迁移）到新目录，并更新 sm-config.json 指向新目录。
   成功后再删除旧文件，保证单一数据源。若目标目录已存在有效数据则直接切换，
   不覆盖、不删除，避免误吞已有记录。                              */
function migrateDataDir(newDir) {
  try {
    fs.mkdirSync(newDir, { recursive: true });
    const cur = getDataFile();
    const dest = path.join(newDir, 'sm-data.json');
    if (path.resolve(cur) === path.resolve(dest)) return { ok: true, same: true };
    if (fs.existsSync(dest)) {
      // 目标已有数据：校验可读后直接切换，保留目标数据
      JSON.parse(fs.readFileSync(dest, 'utf8'));
      fs.writeFileSync(CONFIG_FILE, JSON.stringify({ dataDir: newDir }, null, 2));
      return { ok: true, keptExisting: true };
    }
    if (fs.existsSync(cur)) {
      fs.copyFileSync(cur, dest);
      JSON.parse(fs.readFileSync(dest, 'utf8')); // 校验目标可读
      fs.unlinkSync(cur);                        // 迁移成功后删除旧文件
    } else {
      // 当前无数据：先写一份空结构到新目录，再切换
      fs.writeFileSync(dest, JSON.stringify(DEFAULT_DATA, null, 2), 'utf8');
    }
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({ dataDir: newDir }, null, 2));
    return { ok: true };
  } catch (e) { console.error('迁移数据目录失败', e); return { ok: false, msg: String(e && e.message || e) }; }
}

/* ---------------- 更新前自动备份 & 启动自愈恢复 ----------------
   保证「每次更新之后，更新前的数据（学习进度 + 所有设置项）都完整保留」：
   · 应用执行更新（退出并运行安装包）之前，先把当前 sm-data.json 与 sm-config.json
     复制一份带版本号和时间戳的快照到 userData/backups/，仅保留最近 5 份。
   · 应用启动时若发现本地数据文件缺失或已损坏，则自动从最新一份备份恢复，
     作为兜底，确保即使更新过程意外清空了数据也不会丢。                */
const BACKUP_DIR = path.join(USER_DATA, 'backups');
function dataFileUsable(p) {
  try { JSON.parse(fs.readFileSync(p, 'utf8')); return true; } catch (e) { return false; }
}
function backupBeforeUpdate() {
  try {
    if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const ver = APP_VERSION;
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const srcData = getDataFile();
    if (fs.existsSync(srcData)) fs.copyFileSync(srcData, path.join(BACKUP_DIR, `sm-data-${ver}-${ts}.json`));
    if (fs.existsSync(CONFIG_FILE)) fs.copyFileSync(CONFIG_FILE, path.join(BACKUP_DIR, `sm-config-${ver}-${ts}.json`));
    // 仅保留最近 5 份，避免无限增长
    const files = fs.readdirSync(BACKUP_DIR)
      .filter(f => /^sm-data-.*\.json$/.test(f))
      .map(f => ({ f, t: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    files.slice(5).forEach(x => {
      try { fs.unlinkSync(path.join(BACKUP_DIR, x.f)); } catch (e) {}
      try { fs.unlinkSync(path.join(BACKUP_DIR, x.f.replace(/^sm-data-/, 'sm-config-'))); } catch (e) {}
    });
  } catch (e) { console.error('更新前备份失败', e); }
}
function restoreDataIfMissing() {
  try {
    const cur = getDataFile();
    const needRestore = !fs.existsSync(cur) || !dataFileUsable(cur);
    if (!needRestore) return;                       // 数据完好，无需恢复
    if (!fs.existsSync(BACKUP_DIR)) return;
    const files = fs.readdirSync(BACKUP_DIR)
      .filter(f => /^sm-data-.*\.json$/.test(f))
      .map(f => ({ f, t: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    if (!files.length) return;
    const src = path.join(BACKUP_DIR, files[0].f);
    fs.mkdirSync(path.dirname(cur), { recursive: true });
    fs.copyFileSync(src, cur);
    console.log('已从更新前备份恢复数据文件：', files[0].f);
  } catch (e) { console.error('恢复数据失败', e); }
}

/* ---------------- 图标 ---------------- */
function buildIcon() {
  const candidates = [
    path.join(__dirname, '../../build/icon.png'),
    path.join(process.resourcesPath || '', 'build', 'icon.png')
  ];
  for (const p of candidates) {
    try {
      if (p && fs.existsSync(p)) {
        const img = nativeImage.createFromPath(p);
        if (img && !img.isEmpty()) return img;
      }
    } catch (e) {}
  }
  if (process.platform === 'win32' && process.execPath && fs.existsSync(process.execPath)) {
    try {
      const img = nativeImage.createFromPath(process.execPath);
      if (img && !img.isEmpty()) return img;
    } catch (e) {}
  }
  // 内置兜底图标（16x16 蓝色方块 PNG base64）
  const b64 = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAgUlEQVR42mNkYPhfz0AEYBxVSFxYMDIyMjIwMDD8//+fgVRDGBkZGRj///9PkkGMjIyMDIyMjIz///8nySBGRkZGBkZGRkYGBgYGBiYGBgYGBiYGBgYGBiYGBgYGBiYGBgYGBiYGBgYGBiYGBgYGBiYGBgYGBiYGBgYGBiYGBgYGBiYGBgYGBiYA1ZAO8QAAAAASUVORK5CYII=';
  return nativeImage.createFromBuffer(Buffer.from(b64, 'base64'));
}

/* ---------------- 窗口大小/位置记忆 ---------------- */
function loadWinState() {
  try {
    if (fs.existsSync(WIN_STATE_FILE)) {
      const s = JSON.parse(fs.readFileSync(WIN_STATE_FILE, 'utf8'));
      if (s && typeof s.width === 'number' && typeof s.height === 'number') {
        // 越界校验：保存的位置不在任何显示器内（如拔掉外接屏）则丢弃，由系统居中
        if (typeof s.x === 'number' && typeof s.y === 'number') {
          const onScreen = (screen.getAllDisplays && screen.getAllDisplays().some(d => {
            const b = d.bounds;
            return s.x >= b.x && s.x < b.x + b.width && s.y >= b.y && s.y < b.y + b.height;
          })) || false;
          if (!onScreen) { delete s.x; delete s.y; }
        }
        return s;
      }
    }
  } catch (e) {}
  return null;
}
function saveWinState(b) {
  try { fs.writeFileSync(WIN_STATE_FILE, JSON.stringify(b), 'utf8'); } catch (e) {}
}

/* ---------------- 窗口 ---------------- */
function createWindow(show = true) {
  const st = loadWinState();
  const winOpts = {
    minWidth: 940,
    minHeight: 640,
    show: false,
    frame: false,
    // 圆角：无边框窗口 DWM 默认不会给原生圆角，必须显式声明 roundedCorners:'on'，Win11 才会真正渲染原生圆角。
    roundedCorners: 'on',
    // 禁止最大化：Acrylic 需采样「窗口背后可见桌面」，最大化铺满全屏后背后无桌面可采 → Windows 回退黑色兜底、毛玻璃消失。
    // 既然永不最大化，acrylic 实时高斯模糊毛玻璃即可常驻，无需切换到 Mica。
    maximizable: false,
    // 背景色必须透明：不透明底色会直接盖死 acrylic 材质，导致"毛玻璃"完全不显示（之前就是这个原因）。
    // 透明后，窗口背景由系统 acrylic 实时模糊的桌面构成，配合渲染层透明 body 透出真正的毛玻璃。
    backgroundColor: '#00000000',
    icon: buildIcon(),
    // 背景材质：Acrylic 实时高斯模糊毛玻璃（桌面内容透过窗口背景可见并被实时模糊）。
    backgroundMaterial: (process.platform === 'win32') ? 'acrylic' : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  };
  if (st) {
    if (typeof st.width === 'number') winOpts.width = st.width;
    if (typeof st.height === 'number') winOpts.height = st.height;
    if (typeof st.x === 'number') winOpts.x = st.x;
    if (typeof st.y === 'number') winOpts.y = st.y;
  } else {
    winOpts.width = 1180;
    winOpts.height = 780;
  }

  mainWindow = new BrowserWindow(winOpts);

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  mainWindow.once('ready-to-show', () => { if (show) mainWindow.show(); });

  // 最大化 / 还原时切换背景材质（仅 Windows）：桌面 Acrylic 需要窗口背后有「可见的桌面区域」才能采样模糊；
  // 最大化后窗口铺满全屏、背后不再有可见桌面，Windows 会回退到 Acrylic 的黑色兜底色（最大化后背景变黑的根因）。
  // 最大化时改用 Mica——它以桌面壁纸为材质（永远存在，铺满也不变黑），还原窗口后恢复 Acrylic 毛玻璃。
  // 注：本版本已通过 maximizable:false 禁止最大化，此切换逻辑作为兜底，正常不会触发。
  if (process.platform === 'win32') {
    try { mainWindow.setBackgroundMaterial('acrylic'); } catch (e) {}
    mainWindow.on('maximize', () => { try { mainWindow.setBackgroundMaterial('mica'); } catch (e) {} });
    mainWindow.on('unmaximize', () => { try { mainWindow.setBackgroundMaterial('acrylic'); } catch (e) {} });
  }

  // 窗口内容加载成功 → 说明本次启动健康，清除崩溃标记
  mainWindow.webContents.once('did-finish-load', () => {
    clearBootFlag();
    mainWindow.webContents.send('theme', nativeTheme.shouldUseDarkColors);
  });

  // 窗口大小/位置持久化：防抖保存，最大化/最小化时不记录，仅记"正常窗口"态
  let saveTimer = null;
  const scheduleSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isMaximized() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
      const b = mainWindow.getBounds();
      saveWinState({ x: b.x, y: b.y, width: b.width, height: b.height });
    }, 400);
  };
  mainWindow.on('resize', scheduleSave);
  mainWindow.on('move', scheduleSave);

  mainWindow.on('close', (e) => {
    const data = readData();
    if (!isQuitting && data.settings.minimizeToTray) {
      e.preventDefault();
      mainWindow.hide();
      if (Notification.isSupported() && !global.__trayTipShown) {
        global.__trayTipShown = true;
        new Notification({ title: '句式大师仍在后台运行', body: '点击任务栏右下角图标可随时打开，右键可退出。' }).show();
      }
    }
  });

  mainWindow.on('closed', () => { mainWindow = null; });

  // 外链用系统浏览器打开
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

function showWindow() {
  if (!mainWindow) { createWindow(true); return; }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/* ---------------- 托盘 ---------------- */
function createTray() {
  tray = new Tray(buildIcon());
  const menu = Menu.buildFromTemplate([
    { label: '打开句式大师', click: showWindow },
    { label: '今天学了吗？立即开始', click: () => { showWindow(); mainWindow && mainWindow.webContents.send('nav', 'learn'); } },
    { type: 'separator' },
    { label: '复习旧句式', click: () => { showWindow(); mainWindow && mainWindow.webContents.send('nav', 'review'); } },
    { label: '作文模板库', click: () => { showWindow(); mainWindow && mainWindow.webContents.send('nav', 'template'); } },
    { type: 'separator' },
    { label: '退出', click: () => { isQuitting = true; app.quit(); } }
  ]);
  tray.setToolTip('句式大师 · 每日一句式');
  tray.setContextMenu(menu);
  tray.on('double-click', showWindow);
  tray.on('click', showWindow);
}

/* ---------------- 开机自启 ---------------- */
function applyAutoLaunch(enabled) {
  if (!app.isPackaged) return; // 开发模式不设置
  app.setLoginItemSettings({
    openAtLogin: !!enabled,
    path: process.execPath,
    args: ['--auto-launched']
  });
}

/* ---------------- 每日提醒 ---------------- */
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function scheduleReminder() {
  if (reminderTimer) clearInterval(reminderTimer);
  let lastFired = '';
  reminderTimer = setInterval(() => {
    const data = readData();
    if (!data.settings.remindEnabled) return;
    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const key = todayStr() + hhmm;
    if (hhmm !== data.settings.remindTime || lastFired === key) return;
    lastFired = key;

    const plan = data.todayPlan || {};
    const finished = plan.date === todayStr() && (plan.doneIds || []).length >= data.settings.dailyGoal;
    if (finished) return;

    if (Notification.isSupported()) {
      const n = new Notification({
        title: '今天的句式还没学呢 👀',
        body: `目标：${data.settings.dailyGoal} 个句式。现在开始，10 分钟就能拿下。连续打卡 ${data.streak.current} 天，别断在今天。`,
        urgency: 'critical'
      });
      n.on('click', () => { showWindow(); if (mainWindow) mainWindow.webContents.send('nag'); });
      n.show();
    }
    showWindow();
  }, 30 * 1000);
}

/* ---------------- 更新检查（GitHub Releases，自实现，免去 electron-updater 的代理/配置坑） ----------------
   仓库：gbw-bo/sentence-master。比对 release 最新 tag 与本地版本号，有新版本则下载 Setup.exe 到临时目录，
   下载完成后由用户点击"立即重启并更新"运行安装包。                                                  */
const GH_REPO = 'gbw-bo/sentence-master';
let _dlPath = null, _downloading = false, _latestUrl = null, _latestVer = '';
const updateCache = { available: false, version: '', notes: '', downloaded: false, error: null };

function sendUpd(ch, data) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(ch, data);
}
function ghJson(url) {
  return new Promise((res, rej) => {
    const r = https.request(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'sentence-master-updater' }, rejectUnauthorized: false }, hd => {
      let d = ''; hd.on('data', c => d += c);
      hd.on('end', () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } });
    });
    r.on('error', rej); r.end();
  });
}
function compareVer(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) { const x = pa[i] || 0, y = pb[i] || 0; if (x !== y) return x - y; }
  return 0;
}
function downloadFile(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const start = (u) => {
      const req = https.get(u, { headers: { 'User-Agent': 'sentence-master-updater' }, rejectUnauthorized: false }, res => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); return start(res.headers.location); }
        if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
        const total = parseInt(res.headers['content-length'] || '0', 10);
        let done = 0;
        res.on('data', c => { done += c.length; if (total) onProgress && onProgress(done / total * 100, done, total); });
        const f = fs.createWriteStream(dest);
        res.pipe(f);
        f.on('finish', () => f.close(() => resolve(dest)));
      });
      req.on('error', reject);
    };
    start(url);
  });
}
function startDownload(url) {
  if (_downloading || _dlPath) return;
  _downloading = true;
  const dest = path.join(app.getPath('temp'), 'SentenceMaster-Setup.exe');
  downloadFile(url, dest, (pct, done, total) => sendUpd('update:progress', { percent: pct, bytesPerSecond: 0, transferred: done, total }))
    .then(p => {
      _dlPath = p; _downloading = false;
      updateCache.available = true; updateCache.downloaded = true; updateCache.version = _latestVer;
      sendUpd('update:downloaded', { version: _latestVer });
    })
    .catch(e => { _downloading = false; updateCache.error = String(e && e.message || e); sendUpd('update:error', { message: updateCache.error }); });
}
async function checkUpdate() {
  if (!app.isPackaged) return { ok: true, dev: true, current: APP_VERSION };
  try {
    const rel = await ghJson(`https://api.github.com/repos/${GH_REPO}/releases/latest`);
    const latest = String(rel.tag_name || '').replace(/^v/, '');
    _latestVer = latest;
    const asset = (rel.assets || []).find(a => /-Setup\.exe$/i.test(a.name));
    _latestUrl = asset && asset.browser_download_url ? asset.browser_download_url : null;
    if (compareVer(latest, APP_VERSION) > 0) {
      updateCache.available = true; updateCache.version = latest; updateCache.notes = rel.body || '';
      if (_latestUrl) startDownload(_latestUrl);
      sendUpd('update:available', { version: latest, notes: rel.body || '' });
      return { ok: true, hasUpdate: true, current: APP_VERSION, latest, notes: rel.body || '' };
    }
    return { ok: true, hasUpdate: false, current: APP_VERSION, latest };
  } catch (e) {
    updateCache.error = String(e && e.message || e);
    return { ok: false, msg: updateCache.error };
  }
}

/* ---------------- IPC ---------------- */
ipcMain.handle('data:read', () => readData());
ipcMain.handle('data:write', (e, data) => writeData(data));
ipcMain.handle('app:version', () => APP_VERSION);
ipcMain.handle('app:checkUpdate', () => checkUpdate());
ipcMain.handle('app:downloadUpdate', () => {
  if (!_dlPath && _latestUrl && !_downloading) startDownload(_latestUrl);
  return { ok: true, downloaded: !!_dlPath };
});
ipcMain.handle('app:getUpdateState', () => ({ ...updateCache, dev: !app.isPackaged, current: APP_VERSION }));
ipcMain.handle('app:quitAndInstall', () => {
  try { backupBeforeUpdate(); } catch (e) { console.error('更新前备份失败', e); }   // 更新前先备份当前数据，确保更新后不丢
  try { if (_dlPath && fs.existsSync(_dlPath)) shell.openPath(_dlPath); } catch (e) {}
  setTimeout(() => app.quit(), 400);
  return true;
});
ipcMain.handle('app:openExternal', (e, url) => shell.openExternal(url));
ipcMain.handle('app:setAutoLaunch', (e, enabled) => { applyAutoLaunch(enabled); return true; });
ipcMain.handle('app:userDataPath', () => USER_DATA);
ipcMain.handle('app:dataDir', () => getDataDir());
ipcMain.handle('app:pickDataDir', async () => {
  if (!mainWindow) return { ok: false, msg: '窗口未就绪' };
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: '选择学习数据的保存位置',
    properties: ['openDirectory', 'createDirectory']
  });
  if (canceled || !filePaths.length) return { ok: false, canceled: true };
  const newDir = filePaths[0];
  const res = migrateDataDir(newDir);
  if (res.ok) res.dir = newDir;
  return res;
});
ipcMain.handle('app:exportData', async () => {
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: '导出学习数据',
    defaultPath: path.join(app.getPath('documents'), `句式大师备份-${todayStr()}.json`),
    filters: [{ name: 'JSON', extensions: ['json'] }]
  });
  if (canceled || !filePath) return { ok: false };
  fs.writeFileSync(filePath, JSON.stringify(readData(), null, 2), 'utf8');
  return { ok: true, path: filePath };
});
ipcMain.handle('app:importData', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: '导入学习数据', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }]
  });
  if (canceled || !filePaths.length) return { ok: false };
  try {
    const d = JSON.parse(fs.readFileSync(filePaths[0], 'utf8'));
    writeData(d);
    return { ok: true };
  } catch (e) { return { ok: false, msg: '文件格式不正确' }; }
});

/* 渲染层请求切换外观主题：让窗口 Mica/底色与内容保持一致（浅色/深色/跟随系统） */
ipcMain.on('app:applyTheme', (e, mode) => {
  try { nativeTheme.themeSource = mode === 'system' ? 'system' : (mode === 'dark' ? 'dark' : 'light'); } catch (e) {}
  const dark = nativeTheme.shouldUseDarkColors;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('theme', dark);
    // 保持窗口底色透明，避免再次盖死 acrylic 毛玻璃材质（之前这里会写回不透明底色，等于把毛玻璃关掉）。
    try { mainWindow.setBackgroundColor('#00000000'); } catch (e) {}
  }
});

ipcMain.on('win:minimize', () => mainWindow && mainWindow.minimize());
ipcMain.on('win:maximize', () => {
  if (!mainWindow) return;
  mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
});
ipcMain.on('win:close', () => mainWindow && mainWindow.close());
ipcMain.on('app:notify', (e, { title, body }) => {
  if (Notification.isSupported()) new Notification({ title, body }).show();
});

/* ---------------- 生命周期 ---------------- */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();   // 已有实例在跑，直接退出，不留启动标记
} else {
  markBooting();                       // 确认是唯一实例后才打启动标记
  app.on('second-instance', showWindow);
  app.on('before-quit', clearBootFlag); // 正常退出也清标记，避免误判

  app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId('com.guobowen.sentencemaster');

    const data = readData();
    const autoLaunched = process.argv.includes('--auto-launched');
    // 开机自启时：如果今天没学完，直接弹出窗口催促；学完了就静默待托盘
    let show = true;
    if (autoLaunched) {
      const plan = data.todayPlan || {};
      const finished = plan.date === todayStr() && (plan.doneIds || []).length >= data.settings.dailyGoal;
      show = data.settings.showOnLaunch && !finished;
    }

    // 应用用户保存的主题偏好（system/light/dark），让窗口 Mica 与内容一致
    const themeMode = (data.settings && data.settings.theme) || 'system';
    try { nativeTheme.themeSource = themeMode === 'system' ? 'system' : (themeMode === 'dark' ? 'dark' : 'light'); } catch (e) {}

    restoreDataIfMissing();   // 启动兜底：若更新后本地数据缺失/损坏，自动从更新前备份恢复，保证学习数据与设置项不丢
    createWindow(show);
    createTray();
    // 系统深浅色变化时，通知渲染层切换主题（处于"跟随系统"时随系统变化；手动模式不受影响）
    nativeTheme.on('updated', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('theme', nativeTheme.shouldUseDarkColors);
      }
    });
    // 启动后静默检查一次更新：有新版会自动下载，下完弹通知，不强制打扰
    if (app.isPackaged) { checkUpdate().catch(() => {}); }
    applyAutoLaunch(data.settings.autoLaunch);
    scheduleReminder();

    if (autoLaunched && show) {
      setTimeout(() => {
        if (Notification.isSupported()) {
          new Notification({
            title: '早上好，今天的句式在等你 📘',
            body: `连续打卡 ${data.streak.current} 天。10 分钟，拿下今天这一个。`
          }).show();
        }
      }, 3000);
    }
  });

  app.on('window-all-closed', () => { /* 常驻托盘，不退出 */ });
  app.on('activate', () => { if (!mainWindow) createWindow(true); });
  app.on('before-quit', () => { isQuitting = true; });
}
