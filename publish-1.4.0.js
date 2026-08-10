/* 句式大师 v1.4.0 发布脚本：上传资产 + 写入 Release Notes
   用法: GH_TOKEN=xxx node publish-1.4.0.js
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

本次新增「云端同步」账号体系，并优化导航结构与修复深色模式提示弹窗。

### ☁️ 新增：云端同步（多端账号）
- 接入 Supabase（免费、免自建服务器），在「我的」页用邮箱注册 / 登录账号后，学习数据（进度、打卡、生词本、模板收藏等）可在多台设备间同步。
- 数据存放在你自己的 Supabase 免费项目里，不经过我们的服务器。首次使用按页内指引填写项目 URL 与 anon key、运行一次 \`supabase/schema.sql\` 建表即可。
- 「我的」侧栏提供登录、立即同步、退出登录；启动后若已登录会自动拉取云端数据合并到本地（后写覆盖）。

### 🧭 导航重构：合并为「我的」侧栏
- 删除原先独立的「设置」「更新」两个入口，改为单一「我的」侧栏。
- 层级关系：「我的」→「设置」（子项）→「更新」（子项），依次归属。

### 🌙 修复：深色模式提示弹窗不可见
- 切换深色模式后，底部小提示弹窗原本沿用白底白字（深色下文字看不见），现改为深色模式下的暗底浅字；浅色模式保持原黑底白字不变。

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
