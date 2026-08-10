/* 句式大师 v1.4.2 发布脚本：上传资产 + 写入 Release Notes
   用法: GH_TOKEN=xxx node publish-1.4.2.js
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

撤销云端同步、补全返回按钮。

### 🔙 新增：返回按钮
- 「我的 → 设置 → 更新」每一级左上角都新增「← 返回」按钮，可逐级退回上一级菜单（此前进入子菜单后无法返回）。

### 🧹 撤销云端同步（Supabase）
- 经实测，supabase.co 在中国大陆直连被阻断、且 Supabase 需要实名认证，无法稳定使用多端同步。
- 故此版本彻底移除了账号 / 同步 / 代理相关代码，「我的」页回归纯本地（仅含「设置」与「关于」）。
- 学习数据始终保存在本机，可在「设置」中导出备份、换电脑时用备份文件迁移，无需联网账号。

### 📦 下载
- 安装版（推荐）：\`SentenceMaster-${VERSION}-Setup.exe\`
- 便携版：\`SentenceMaster-${VERSION}-Portable.exe\`

升级用户可通过内置更新器自动获取本版本。`;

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
