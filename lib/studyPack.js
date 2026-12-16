const { sendJson } = require('./siteHttp');

// 2026-12-16：/sk 改为公开自习室。
// 旧的密码门禁、加密学习包下发（/api/site/config?study=1）与进度云同步已下线：
// 复习资料以公开静态文件发布在 /tools/sk/ 下，学习记录只保存在本机浏览器 localStorage。
module.exports = async function studyPack(req, res) {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return sendJson(res, 405, { error: 'Method not allowed' });
  }
  return sendJson(res, 410, { ok: false, error: '旧版加密学习包已停用，请直接访问公开自习室 /sk' });
};