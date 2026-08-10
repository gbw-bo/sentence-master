/* 句式大师 · 文档发布脚本
   用法: GH_TOKEN=xxx node publish-docs.js
   - 用 Contents API 更新 README.md（需提供远端 sha）
   - 用 Releases API PATCH 各版本 Release Notes
   关键点：所有请求体用显式 Content-Length 的 Buffer 发送，绕开沙箱代理的 408。
*/
const https = require('https');
const fs = require('fs');
const path = require('path');

const OWNER = 'gbw-bo';
const REPO = 'sentence-master';
const TOKEN = process.env.GH_TOKEN;
if (!TOKEN) { console.error('缺少 GH_TOKEN 环境变量'); process.exit(1); }
const auth = { Authorization: 'token ' + TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'sm-doc' };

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
function getJSON(url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const r = https.request({ method: 'GET', hostname: u.hostname, path: u.pathname + u.search, headers: auth }, res => {
      let d = ''; res.on('data', c => d += c); res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    });
    r.on('error', reject); r.end();
  });
}
function retry(fn, times, label) {
  return (async () => {
    let lastErr;
    for (let i = 1; i <= times; i++) {
      try { return await fn(); } catch (e) { lastErr = e; console.log('  ' + label + ' 尝试 ' + i + ' 异常: ' + e.message); if (i < times) await new Promise(r => setTimeout(r, 1500)); }
    }
    throw lastErr;
  })();
}

const RELEASE_NOTES = {
  366694406: `## 句式大师 v1.0.0（首个正式版）

首个公开发布版本，搭建完整的「每日一句式」学习闭环。

### ✨ 新增功能
- **六步学习法**：认识结构 → 例句精析 → 联想创造 → 易错辨析 → 仿写练习 → 落地成文，每步带例句、要点、易错提示与随堂小练。
- **分阶句式库（通用基础 A/B 类）** + 10 篇作文模板库。
- **SM-2 间隔重复复习**：按掌握度自动排期回顾，告别背了就忘。
- **每日打卡**与连续打卡（Streak）统计。
- **系统托盘常驻、开机自启、最小化到托盘**。
- **学习数据导出 / 导入备份**。
- **基于 GitHub Releases 的应用内自动更新**。

### 📦 下载
前往 Releases 下载 \`SentenceMaster-1.0.0-Setup.exe\`（安装版）或 \`SentenceMaster-1.0.0-Portable.exe\`（便携版）。`,

  366685426: `## 句式大师 v1.0.1

围绕「发布与更新通道」的稳定性改进，让自动更新真正可用。

### 🐛 修复
- 修复自动更新源配置，使应用内「检查更新」可正确检测并下载后续版本。
- 修正安装包命名与发布流程，提升安装与启动的稳定性。

### ⚙️ 优化
- 发布产物与更新索引（latest.yml）规范化，确保增量更新可靠。`,

  366803088: `## 句式大师 v1.1.0

功能升级：新增学习阶段选择、扩充高中重点句式，并大幅增强学习交互。

### ✨ 新增功能
- **学习阶段选择**：学习页与句式库均支持「全部 / 通用基础 / 高中重点」筛选。
- **新增 50 条「高中重点」高级句式**（读后续写 + 高考写作实用句型），覆盖情感 / 动作 / 环境 / 过渡 / 主旨 / 现象 / 观点 / 建议等维度。
- **写句子（落地成文）新增「💾 保存这句」与「📜 查看历史」**，写作内容带时间戳留存。
- **完成每日打卡后播放彩带庆祝动画 + 小宠物弹跳鼓励**。
- **每日 22:00 触发 Windows 通知**，点击后弹出带「催促小宠物」的打卡提醒弹窗。
- **六步学习流程步骤条支持点击跳转**，并加入进入动效。

### ⚙️ 优化
- 句式库其余内容保持不变，A/B 类句式自动归入「通用基础」。`,

  367077115: `## 句式大师 v1.1.3

修复 4 个已知体验问题，提升桌面集成的稳定性。

### 🐛 修复
1. **托盘图标显示为空白**：根因为图标未打包进应用，现已将图标资源正确打入安装包并增强多源回退，托盘与窗口图标正常显示。
2. **学习数据保存目录固定不可更改**：新增「更改保存地址」功能，可在设置中自定义数据目录，切换时历史数据自动迁移至新位置（旧文件迁移成功后清理）。
3. **写句子查看历史提示文案仍为「第 5 步」**：已更正为「第 6 步」（落地成文为第六步）。
4. **窗口大小与位置关闭重开后无法记忆**：已实现界面尺寸与位置的持久化记忆（含多屏越界保护，最大化 / 最小化态不记录）。

### ⚙️ 优化
- 启动健壮性：修正数据目录变量引用，避免极端情况下的启动异常。`
};

(async () => {
  // 1) 更新 README.md
  console.log('== 更新 README.md ==');
  const readmePath = path.join(__dirname, 'README.md');
  const content = fs.readFileSync(readmePath, 'utf8');
  const meta = await getJSON(`https://api.github.com/repos/${OWNER}/${REPO}/contents/README.md`);
  const putBody = Buffer.from(JSON.stringify({
    message: 'docs: 完善项目 README 介绍',
    content: Buffer.from(content, 'utf8').toString('base64'),
    sha: meta.sha
  }));
  const putRes = await retry(() => apiReq('PUT', `https://api.github.com/repos/${OWNER}/${REPO}/contents/README.md`,
    { ...auth, 'Content-Type': 'application/json' }, putBody), 4, 'README');
  console.log('  README -> HTTP', putRes.status, putRes.status === 200 ? 'OK' : putRes.body.slice(0, 120));

  // 2) PATCH 各版本 Release Notes
  console.log('== 更新 Release Notes ==');
  for (const [id, body] of Object.entries(RELEASE_NOTES)) {
    const b = Buffer.from(JSON.stringify({ body }));
    const res = await retry(() => apiReq('PATCH', `https://api.github.com/repos/${OWNER}/${REPO}/releases/${id}`,
      { ...auth, 'Content-Type': 'application/json' }, b), 4, 'release ' + id);
    console.log('  release ' + id + ' -> HTTP', res.status, res.status === 200 ? 'OK' : res.body.slice(0, 120));
  }
  console.log('== 完成 ==');
  console.log('README: https://github.com/' + OWNER + '/' + REPO);
  console.log('Releases: https://github.com/' + OWNER + '/' + REPO + '/releases');
})();
