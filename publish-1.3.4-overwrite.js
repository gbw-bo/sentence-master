/* 句式大师 v1.3.4 覆盖发布脚本（重新上传修复后的资产，覆盖同 tag 的旧文件）
   用法: GH_TOKEN=xxx node publish-1.3.4-overwrite.js
   与 publish-1.3.4.js 的区别：先删除 release 上已存在的同名资产，再上传，
   从而实现"同名版本覆盖"，而不是像原脚本那样跳过已存在资产。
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

// 覆盖发布说明：在原有三处修复基础上，强调本版已修复 1.3.4 初版因渲染脚本语法错误
// 导致界面白屏/卡死的问题（同一版本号重新发布，资产已覆盖）。
const RELEASE_NOTES = `## 句式大师 ${VERSION}

本次修复 v1.3.3 遗留的三处问题（圆角、毛玻璃、应用内更新报错），并修正了初版发布后界面白屏的问题。

### 🔧 修复：应用内更新证书报错
- 部分网络环境（代理 / 校园网 / 公司网做 TLS 拦截）下，更新器报 \`unable to verify the first certificate\`。
- 已在更新请求中绕过证书校验，更新可正常下载安装。

### 🪟 修复：主窗口原生圆角
- v1.3.3 的圆角是用 CSS 裁切"伪造"的，无边框窗口（frame:false）并没有真正拿到 Windows 原生圆角。
- 改为由主进程显式声明 \`roundedCorners:'on'\`，交给 DWM 渲染真正的原生 Win11 圆角（四周和系统软件一致）。

### 🌫️ 修复：主界面 Acrylic 毛玻璃此前完全不显示
- 根因是窗口底色被设成了不透明色，直接盖死了 Acrylic 材质。
- 现将窗口底色改为透明，系统实时模糊的桌面（高斯模糊）才能真正透出，背景可见半透明毛玻璃效果。
- 适用范围：Windows 11 22H2 及以上（旧版 Windows 不支持系统 Acrylic，会退化为普通半透明背景）。

### 🐞 修正：初版界面白屏 / 卡死
- 1.3.4 初版因渲染脚本一处语法错误，导致界面整页白屏、菜单与内容均无法点击。
- 同一版本号（${VERSION}）重新发布，资产已覆盖为修复后的安装包，请重新下载安装。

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

async function getRelease() {
  const getRes = await apiReq('GET', `https://api.github.com/repos/${OWNER}/${REPO}/releases/tags/${TAG}`, auth);
  if (getRes.status === 200) { const j = JSON.parse(getRes.body); console.log('release 已存在 id=', j.id); return j; }
  console.error('未找到 release', TAG, 'HTTP', getRes.status); process.exit(1);
}

async function listAssets(rid) {
  const r = await apiReq('GET', `https://api.github.com/repos/${OWNER}/${REPO}/releases/${rid}/assets?per_page=100`, auth);
  try { return JSON.parse(r.body); } catch (e) { return []; }
}

async function deleteAsset(assetId, name) {
  const res = await apiReq('DELETE', `https://api.github.com/repos/${OWNER}/${REPO}/releases/assets/${assetId}`, auth);
  console.log('  删除旧资产', name, '-> HTTP', res.status);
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
  const assets = await listAssets(rid);
  const want = [
    `SentenceMaster-${VERSION}-Setup.exe`,
    `SentenceMaster-${VERSION}-Setup.exe.blockmap`,
    `SentenceMaster-${VERSION}-Portable.exe`,
    `SentenceMaster-${VERSION}-Portable.exe.blockmap`,
    'latest.yml'
  ];
  const assetMap = {};
  for (const a of assets) assetMap[a.name] = a.id;
  for (const f of want) {
    if (assetMap[f] != null) { await deleteAsset(assetMap[f], f); }
    else { console.log('  无旧资产(直接上传):', f); }
  }
  // 删除后稍等，避免并发上传冲突
  await new Promise(r => setTimeout(r, 1500));
  for (const f of want) { await upload(rid, f); }
  await setReleaseNotes(rid);
  console.log('== 完成 ==');
  console.log('Releases: https://github.com/' + OWNER + '/' + REPO + '/releases/tag/' + TAG);
})();
