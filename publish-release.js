const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TOKEN = process.env.GH_TOKEN;
const OWNER = 'gbw-bo';
const REPO = 'sentence-master';
const VERSION = process.argv[2] || '1.0.0';
const TAG = 'v' + VERSION;
const DIST = path.join(__dirname, 'dist');
const KEEP_LATEST = 'v1.0.1'; // 永远让 1.0.1 作为自动更新入口

function req(method, url, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const r = https.request({ method, hostname: u.hostname, path: u.pathname + u.search, headers }, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    r.on('error', reject);
    if (body) {
      if (Buffer.isBuffer(body) || typeof body === 'string') { r.write(body); r.end(); }
      else { body.pipe(r); }
    } else { r.end(); }
  });
}

function sha512File(fp) {
  const h = crypto.createHash('sha512');
  h.update(fs.readFileSync(fp));
  return h.digest('base64');
}

async function main() {
  if (!TOKEN) { console.error('GH_TOKEN missing'); process.exit(1); }
  const auth = { Authorization: `token ${TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'publish-script' };

  const cnSetup = `句式大师-${VERSION}-安装版.exe`;
  const cnPortable = `句式大师-${VERSION}-便携版.exe`;
  const cnBlk = `句式大师-${VERSION}-安装版.exe.blockmap`;
  const asciiSetup = `english-sentence-master-setup-${VERSION}.exe`;
  const asciiBlk = `english-sentence-master-setup-${VERSION}.exe.blockmap`;

  // 生成 ASCII 名副本（electron-updater 按 latest.yml 里的 ASCII 名下载）
  fs.copyFileSync(path.join(DIST, cnSetup), path.join(DIST, asciiSetup));
  fs.copyFileSync(path.join(DIST, cnBlk), path.join(DIST, asciiBlk));
  console.log('ASCII copies created for', VERSION);

  // 生成 latest.yml（自动更新索引）
  const size = fs.statSync(path.join(DIST, asciiSetup)).size;
  const hash = sha512File(path.join(DIST, asciiSetup));
  const yml =
    `version: ${VERSION}\n` +
    `files:\n` +
    `  - url: ${asciiSetup}\n` +
    `    sha512: ${hash}\n` +
    `    size: ${size}\n` +
    `path: ${asciiSetup}\n` +
    `sha512: ${hash}\n` +
    `releaseDate: '${new Date().toISOString()}'\n`;
  const ymlTmp = path.join(DIST, `latest-${VERSION}.yml`);
  fs.writeFileSync(ymlTmp, yml);
  console.log('latest.yml generated for', VERSION);

  const assets = [cnSetup, asciiSetup, cnPortable, cnBlk, asciiBlk, path.basename(ymlTmp)];

  // 创建 release（已存在则取 id）。1.0.0 不应抢占 Latest 标记
  let releaseId;
  const createRes = await req('POST', `https://api.github.com/repos/${OWNER}/${REPO}/releases`,
    { ...auth, 'Content-Type': 'application/json' },
    JSON.stringify({
      tag_name: TAG, name: TAG,
      body: `句式大师 ${VERSION}`,
      draft: false, prerelease: false
    }));
  if (createRes.status === 201) { releaseId = JSON.parse(createRes.body).id; console.log('release created id=', releaseId); }
  else if (createRes.status === 422) {
    console.error('create returned 422, detail:', createRes.body.slice(0, 300));
    const getRes = await req('GET', `https://api.github.com/repos/${OWNER}/${REPO}/releases/tags/${TAG}`, auth);
    if (getRes.status === 200) { releaseId = JSON.parse(getRes.body).id; console.log('release already exists id=', releaseId); }
    else { console.error('not exists either, abort'); process.exit(1); }
  } else { console.error('create release failed', createRes.status, createRes.body); process.exit(1); }

  // 上传资产
  for (const a of assets) {
    const uploadName = (a === path.basename(ymlTmp)) ? 'latest.yml' : a;
    const fp = path.join(DIST, a);
    const stat = fs.statSync(fp);
    const url = `https://uploads.github.com/repos/${OWNER}/${REPO}/releases/${releaseId}/assets?name=${encodeURIComponent(uploadName)}`;
    const upRes = await req('POST', url,
      { ...auth, 'Content-Type': 'application/octet-stream', 'Content-Length': stat.size },
      fs.createReadStream(fp));
    const ok = upRes.status === 201;
    console.log(`${uploadName} -> HTTP ${upRes.status} ${ok ? 'OK' : upRes.body.slice(0, 160)}`);
  }
  console.log('DONE publishing', TAG);

  // 确保 1.0.1 始终是 Latest（不影响自动更新链路）
  if (TAG !== KEEP_LATEST) {
    const getRes = await req('GET', `https://api.github.com/repos/${OWNER}/${REPO}/releases/tags/${KEEP_LATEST}`, auth);
    if (getRes.status === 200) {
      const id101 = JSON.parse(getRes.body).id;
      const patchRes = await req('PATCH', `https://api.github.com/repos/${OWNER}/${REPO}/releases/${id101}`,
        { ...auth, 'Content-Type': 'application/json' }, JSON.stringify({ make_latest: true }));
      console.log('ensured', KEEP_LATEST, 'is latest ->', patchRes.status);
    }
  }
}
main().catch(e => { console.error(e); process.exit(1); });
