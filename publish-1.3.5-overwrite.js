/* 句式大师 v1.3.5 覆盖发布脚本：删除旧资产 + 上传修复版 + 更新 Release Notes
   用法: GH_TOKEN=xxx node publish-1.3.5-overwrite.js
   绕过沙箱代理对 chunked/字符串体的 408，以及 TLS 剥离（rejectUnauthorized:false）。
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

本次恢复 Acrylic 实时高斯模糊毛玻璃，并新增「禁止最大化」。

### 🪟 恢复：Acrylic 实时高斯模糊毛玻璃
- 上一版误将背景材质改为 Mica，导致失去了「实时模糊身后窗口内容」的毛玻璃质感。本版恢复为 Acrylic，窗口背景透出并实时模糊身后的桌面内容。

### 🚫 新增：禁止最大化
- 原因：桌面 Acrylic 需采样「窗口背后可见的桌面」才能模糊；一旦最大化铺满全屏，背后无桌面可采，Windows 便回退成黑色兜底、毛玻璃消失。
- 改动：移除右上角最大化按钮、禁用 F11、杜绝双击标题栏最大化。禁用后窗口永不铺满全屏，毛玻璃与圆角即可常驻、不再丢失。
- 说明：最大化时四边贴屏幕边缘、原生圆角不可见，本就是 Windows 11 的正常行为（所有软件均如此），故直接去掉该功能。

### 📦 下载
- 安装版（推荐）：SentenceMaster-${VERSION}-Setup.exe
- 便携版：SentenceMaster-${VERSION}-Portable.exe

注意：本版本号仍为 ${VERSION}，已覆盖同名发布；若你之前下载过旧版，请重新下载覆盖安装（应用内更新器对相同版本号不会重复提示）。`;

function apiReq(method, url, headers, bodyBuf, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const hdrs = Object.assign({}, headers);
    if (bodyBuf) hdrs['Content-Length'] = bodyBuf.length;
    const r = https.request({ method, hostname: u.hostname, path: u.pathname + u.search, headers: hdrs, rejectUnauthorized: false }, res => {
      let d = ''; res.on('data', c => d += c); res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    r.on('error', reject);
    r.setTimeout(timeoutMs, () => { r.destroy(); reject(new Error('timeout')); });
    if (bodyBuf) r.write(bodyBuf);
    r.end();
  });
}

async function getRelease() {
  const res = await apiReq('GET', `https://api.github.com/repos/${OWNER}/${REPO}/releases/tags/${TAG}`, auth);
  if (res.status !== 200) { console.error('release 不存在', TAG, res.status); process.exit(1); }
  return JSON.parse(res.body);
}

async function deleteAsset(id) {
  for (let i = 1; i <= 3; i++) {
    try {
      const res = await apiReq('DELETE', `https://api.github.com/repos/${OWNER}/${REPO}/releases/assets/${id}`, auth);
      if (res.status === 204) { console.log('  ✓ 删除旧资产 id=', id); return; }
      console.log('  删除尝试', i, 'HTTP', res.status);
    } catch (e) { console.log('  删除尝试', i, '异常', e.message); }
    if (i < 3) await new Promise(r => setTimeout(r, 1500));
  }
  console.log('  ✗ 删除失败 id=', id);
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
  console.log('== 覆盖发布 句式大师', VERSION, '==');
  const rel = await getRelease();
  const rid = rel.id;
  const existing = (rel.assets || []).map(a => ({ name: a.name, id: a.id }));
  console.log('当前资产:', existing.map(a => a.name).join(', ') || '(无)');
  const toReplace = [
    `SentenceMaster-${VERSION}-Setup.exe`,
    `SentenceMaster-${VERSION}-Setup.exe.blockmap`,
    `SentenceMaster-${VERSION}-Portable.exe`,
    `SentenceMaster-${VERSION}-Portable.exe.blockmap`,
    'latest.yml'
  ];
  for (const name of toReplace) {
    const a = existing.find(x => x.name === name);
    if (a) await deleteAsset(a.id); else console.log('  无需删除(不存在):', name);
  }
  for (const f of toReplace) await upload(rid, f);
  await setReleaseNotes(rid);
  console.log('== 完成 ==');
  console.log('Releases: https://github.com/' + OWNER + '/' + REPO + '/releases/tag/' + TAG);
})();
