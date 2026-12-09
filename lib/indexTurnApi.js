const { waitUntil } = require('@vercel/functions');
const { matchesSecret } = require('./investmentAlerts');
const { sendPushplus } = require('./pushplus');
const { clockInfo, publicSnapshot, refresh, readPublic, verifySource } = require('./indexTurnService');
const { acceptReceipt, publicBatch, publicFirst, validDate } = require('./indexTurnNotices');
const seed = require('./indexTurnSeed.json');

module.exports = async function indexTurnApi(req, res, { store, cron, sendJson }) {
  const mode = req.query?.mode;
  if (mode === 'receipt') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: '只支持 POST' });
    let body;
    try {
      if (!/^application\/json(?:;|$)/i.test(req.headers?.['content-type'] || '')) {
        return sendJson(res, 415, { error: '只支持 JSON 回执' });
      }
      body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    } catch {
      return sendJson(res, 400, { error: '回执格式无效' });
    }
    try {
      const code = await acceptReceipt(store, { date: req.query.date, key: req.query.key, body });
      return sendJson(res, code, { ok: code === 200 });
    } catch {
      return sendJson(res, 503, { error: '回执暂时无法写入' });
    }
  }
  const scheduled = req.query?.scheduled === '1';
  const monitor = matchesSecret(req.headers?.authorization, process.env.MONITOR_SECRET && 'Bearer ' + process.env.MONITOR_SECRET);
  const send = payload => sendPushplus(payload, {
    env: { ...process.env, PUSHPLUS_TIMEOUT_MS: '10000' },
  });
  const options = { store, seed, send };
  if (req.method === 'POST' || scheduled) {
    if (!((req.method === 'GET' && cron) || (req.method === 'POST' && (cron || monitor)))) {
      return sendJson(res, 401, { error: '未授权' });
    }
    try {
      if (req.query?.probe === '1') return sendJson(res, 200, await verifySource(options));
      const result = await refresh(options);
      return sendJson(res, result.state === 'failed' || ['failed', 'uncertain'].includes(result.delivery) ? 503 : 200, result);
    } catch (error) {
      console.warn('Index turn refresh:', error.message);
      return sendJson(res, 503, { error: '宽基变盘刷新未完成' });
    }
  }
  if (req.method !== 'GET') return sendJson(res, 405, { error: '只支持 GET' });
  if (mode === 'alert' && !validDate(req.query.date)) return sendJson(res, 400, { error: '请选择有效交易日' });
  try {
    const { summary, snapshot, canRefresh } = await readPublic(options);
    if (canRefresh) waitUntil(refresh(options).catch(error => console.warn('Index turn catch-up:', error.message)));
    if (mode === 'first') return sendJson(res, 200, await publicFirst(store, snapshot));
    if (mode === 'alert') return sendJson(res, 200, await publicBatch(store, snapshot, req.query.date));
    return sendJson(res, 200, summary);
  } catch (error) {
    console.warn('Index turn read:', error.message);
    if (mode) return sendJson(res, 503, { error: '暂时无法读取信号档案' });
    return sendJson(res, 200, publicSnapshot(seed, {
      expected: clockInfo().expected, state: 'failed', detail: '暂时无法读取更新，显示发布时快照',
    }));
  }
};
