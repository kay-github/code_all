const { waitUntil } = require('@vercel/functions');
const { matchesSecret } = require('./investmentAlerts');
const { sendPushplus } = require('./pushplus');
const { clockInfo, publicSnapshot, refresh, readPublic, verifySource } = require('./indexTurnService');
const seed = require('./indexTurnSeed.json');

module.exports = async function indexTurnApi(req, res, { store, cron, sendJson }) {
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
      return sendJson(res, result.state === 'failed' || result.delivery === 'uncertain' ? 503 : 200, result);
    } catch (error) {
      console.warn('Index turn refresh:', error.message);
      return sendJson(res, 503, { error: '宽基变盘刷新未完成' });
    }
  }
  if (req.method !== 'GET') return sendJson(res, 405, { error: '只支持 GET' });
  try {
    const { summary, canRefresh } = await readPublic(options);
    if (canRefresh) waitUntil(refresh(options).catch(error => console.warn('Index turn catch-up:', error.message)));
    return sendJson(res, 200, summary);
  } catch (error) {
    console.warn('Index turn read:', error.message);
    return sendJson(res, 200, publicSnapshot(seed, {
      expected: clockInfo().expected, state: 'failed', detail: '暂时无法读取更新，显示发布时快照',
    }));
  }
};
