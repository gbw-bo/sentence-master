/* 重新生成 dist/latest.yml（electron-builder 本次未覆盖，手动按官方格式写入）
   仅用于本地/发布附带，本软件内置更新器实际直连 GitHub Release 取资产，不依赖此文件。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIST = path.join(__dirname, 'dist');
const VERSION = require('./package.json').version;
const setup = path.join(DIST, `SentenceMaster-${VERSION}-Setup.exe`);
const buf = fs.readFileSync(setup);
const sha512 = crypto.createHash('sha512').update(buf).digest('base64');
const size = buf.length;
const releaseDate = new Date().toISOString();

const yml = `version: ${VERSION}
files:
  - url: SentenceMaster-${VERSION}-Setup.exe
    sha512: ${sha512}
    size: ${size}
path: SentenceMaster-${VERSION}-Setup.exe
sha512: ${sha512}
releaseDate: '${releaseDate}'
`;
fs.writeFileSync(path.join(DIST, 'latest.yml'), yml, 'utf8');
console.log('written dist/latest.yml');
console.log(yml);
