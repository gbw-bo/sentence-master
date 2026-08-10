const https = require('https');
const fs = require('fs');
const path = require('path');

const TOKEN = process.env.GH_TOKEN;
const OWNER = 'gbw-bo';
const REPO = 'sentence-master';
const TAG = 'v1.0.1';
const DIST = path.join(__dirname, 'dist');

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
      else { body.pipe(r); } // pipe ends automatically
    } else { r.end(); }
  });
}

async function main() {
  if (!TOKEN) { console.error('GH_TOKEN missing'); process.exit(1); }
  const auth = { Authorization: `token ${TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'publish-script' };

  // 生成 ASCII 名副本供 electron-updater 使用（latest.yml 指向 ASCII 名）
  const setupCn = '句式大师-1.0.1-安装版.exe';
  const setupAscii = 'english-sentence-master-setup-1.0.1.exe';
  const blkCn = '句式大师-1.0.1-安装版.exe.blockmap';
  const blkAscii = 'english-sentence-master-setup-1.0.1.exe.blockmap';
  fs.copyFileSync(path.join(DIST, setupCn), path.join(DIST, setupAscii));
  fs.copyFileSync(path.join(DIST, blkCn), path.join(DIST, blkAscii));
  console.log('ASCII copies created');

  const assets = [setupCn, setupAscii, '句式大师-1.0.1-便携版.exe', blkCn, blkAscii, 'latest.yml'];

  // 创建 release（已存在则取 id）
  let releaseId;
  const createRes = await req('POST', `https://api.github.com/repos/${OWNER}/${REPO}/releases`,
    { ...auth, 'Content-Type': 'application/json' },
    JSON.stringify({ tag_name: TAG, name: TAG, body: '句式大师 1.0.1 - 新增基于 GitHub 的自动更新能力', draft: false, prerelease: false }));
  if (createRes.status === 201) { releaseId = JSON.parse(createRes.body).id; console.log('release created id=', releaseId); }
  else if (createRes.status === 422) {
    const getRes = await req('GET', `https://api.github.com/repos/${OWNER}/${REPO}/releases/tags/${TAG}`, auth);
    releaseId = JSON.parse(getRes.body).id; console.log('release already exists id=', releaseId);
  } else { console.error('create release failed', createRes.status, createRes.body); process.exit(1); }

  // 上传资产
  for (const a of assets) {
    const fp = path.join(DIST, a);
    const stat = fs.statSync(fp);
    const url = `https://uploads.github.com/repos/${OWNER}/${REPO}/releases/${releaseId}/assets?name=${encodeURIComponent(a)}`;
    const upRes = await req('POST', url,
      { ...auth, 'Content-Type': 'application/octet-stream', 'Content-Length': stat.size },
      fs.createReadStream(fp));
    const ok = upRes.status === 201;
    console.log(`${a} -> HTTP ${upRes.status} ${ok ? 'OK' : upRes.body.slice(0, 160)}`);
  }
  console.log('DONE');
}
main().catch(e => { console.error(e); process.exit(1); });
