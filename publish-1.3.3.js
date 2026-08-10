/* 句式大师 v1.3.3 发布脚本：上传资产 + 写入 Release Notes
   用法: GH_TOKEN=xxx node publish-1.3.3.js
   绕过沙箱代理对 chunked/字符串体的 408，以及 TLS 剥离。
*/
const https = require('https');
const fs = require('fs');
const path = require('path');

const OWNER = 'gbw-bo';
const REPO = 'sentence-master';
const TOKEN = process.env.GH_TOKEN;
if (!TOKEN) { console.error('缺少 GH_TOKEN 环境变量'); process.exit(1); }
const VERSION = require('./package.json').version;
const TAG = 'v' + VERSION;
const DIST = path.join(__dirname, 'dist');
const auth = { Authorization: 'token ' + TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'sm-publish' };

const RELEASE_NOTES = `## 句式大师 ${VERSION}

本次更新打磨主界面原生观感，并修复弹窗交互问题。

### 🪟 窗口圆角（修复）
- 恢复主界面四周的**原生圆角**，弧度与内部各板块内容物的圆角保持一致。
- 排查根因：无边框窗口（frame:false）的窗口底色此前覆盖在内容之上、未随内容裁切，导致四周圆角丢失；现通过渲染层 body 圆角裁切 + 透明边角透出背景，恢复原生 Win11 圆角观感。

### 🌫️ 主界面毛玻璃背景（修复 + 高斯模糊）
- 主界面背景改为 Win11 **Acrylic 真实高斯模糊（毛玻璃）**：单开软件时桌面内容可透过背景可见并被实时模糊，呈现毛玻璃视觉形态。
- 纠正透明度作用范围：**透明度仅作用于主界面背景，而非弹窗**；弹窗背景改为始终实心，保证内容清晰易读。

### ❌ 弹窗关闭按钮（修复）
- 弹窗右上角新增**悬浮关闭按钮**，始终固定在角落、内容向下滚动时也不移动，查看任意内容时均可一键点击关闭。

### 📦 下载
- 安装版（推荐）：\`SentenceMaster-${VERSION}-Setup.exe\`
- 便携版：\`SentenceMaster-${VERSION}-Portable.exe\`

升级用户可通过内置更新器自动获取本版本。`;

function apiReq(method, url, headers, bodyBuf, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const hdrs = Object.assign({}, headers);
    if (bodyBuf) hdrs['Content-Length'] = bodyBuf.length;
    const r = https.request({ method, hostname: u.hostname, path: u.pathname + u.search, headers: hdrs }, res => {
      let d = ''; res.on('data', c => d += c); res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    r.on('error', reject);
    r.setTimeout(timeoutMs, () => { r.destroy(); reject(new Error('timeout')); });
    if (bodyBuf) r.write(bodyBuf);
    r.end();
  });
}

async function getOrCreateRelease() {
  const getRes = await apiReq('GET', `https://api.github.com/repos/${OWNER}/${REPO}/releases/tags/${TAG}`, auth);
  if (getRes.status === 200) { const j = JSON.parse(getRes.body); console.log('release 已存在 id=', j.id); return j.id; }
  console.log('创建 release', TAG);
  const body = Buffer.from(JSON.stringify({ tag_name: TAG, name: TAG, body: RELEASE_NOTES, draft: false, prerelease: false }));
  let rid = null;
  for (let attempt = 1; attempt <= 5 && !rid; attempt++) {
    try {
      const res = await apiReq('POST', `https://api.github.com/repos/${OWNER}/${REPO}/releases`, { ...auth, 'Content-Type': 'application/json' }, body);
      if (res.status === 201) { rid = JSON.parse(res.body).id; console.log('release 创建 id=', rid, '(尝试', attempt, ')'); break; }
      console.log('  创建尝试', attempt, 'HTTP', res.status, res.body.slice(0, 120));
    } catch (e) { console.log('  创建尝试', attempt, '异常', e.message); }
    if (!rid && attempt < 5) await new Promise(r => setTimeout(r, 2000 * attempt));
  }
  if (!rid) { console.error('创建 release 失败'); process.exit(1); }
  return rid;
}

async function listAssets(rid) {
  const r = await apiReq('GET', `https://api.github.com/repos/${OWNER}/${REPO}/releases/${rid}/assets`, auth);
  try { return JSON.parse(r.body).map(a => a.name); } catch (e) { return []; }
}

async function upload(rid, file) {
  const fp = path.join(DIST, file);
  if (!fs.existsSync(fp)) { console.log('  跳过(不存在):', file); return; }
  const buf = fs.readFileSync(fp);
  const url = `https://uploads.github.com/repos/${OWNER}/${REPO}/releases/${rid}/assets?name=${encodeURIComponent(file)}`;
  for (let i = 1; i <= 4; i++) {
    try {
      const res = await apiReq('POST', url, { ...auth, 'Content-Type': 'application/octet-stream' }, buf);
      if (res.status === 201) { console.log('  ✓', file, `(${(buf.length / 1024 / 1024).toFixed(1)}MB)`); return; }
      console.log('  尝试', i, file, '-> HTTP', res.status, res.body.slice(0, 80));
    } catch (e) { console.log('  尝试', i, file, '异常', e.message); }
    if (i < 4) await new Promise(r => setTimeout(r, 2000));
  }
  console.log('  ✗ 上传失败:', file);
}

async function setReleaseNotes(rid) {
  const body = Buffer.from(JSON.stringify({ body: RELEASE_NOTES }));
  const res = await apiReq('PATCH', `https://api.github.com/repos/${OWNER}/${REPO}/releases/${rid}`, { ...auth, 'Content-Type': 'application/json' }, body);
  console.log('  Release Notes PATCH -> HTTP', res.status);
}

(async () => {
  console.log('== 发布 句式大师', VERSION, '==');
  const rid = await getOrCreateRelease();
  const existing = await listAssets(rid);
  const candidates = [
    `SentenceMaster-${VERSION}-Setup.exe`,
    `SentenceMaster-${VERSION}-Setup.exe.blockmap`,
    `SentenceMaster-${VERSION}-Portable.exe`,
    `SentenceMaster-${VERSION}-Portable.exe.blockmap`,
    'latest.yml'
  ];
  for (const f of candidates) {
    if (existing.includes(f)) { console.log('  已存在，跳过:', f); continue; }
    await upload(rid, f);
  }
  await setReleaseNotes(rid);
  console.log('== 完成 ==');
  console.log('Releases: https://github.com/' + OWNER + '/' + REPO + '/releases/tag/' + TAG);
})();
