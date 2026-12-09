const { GridError } = require('./gridService');
const { sendJson, sameOrigin, jsonBody, sessionToken, service, handleError } = require('./gridHttp');
const store = require('./gridStore');

function makeMarketOpinionsHandler({ authenticate = req => service().me(sessionToken(req)), storage = store, now = Date.now } = {}) {
  return async function marketOpinions(req, res) {
    try {
      if (req.method !== 'GET' && req.method !== 'PUT') {
        throw new GridError(405, 'method', '不支持的请求方法');
      }
      if (req.method === 'PUT') sameOrigin(req);
      const user = await authenticate(req);
      const pathname = `market-opinions/v1/accounts/${user.id}.json`;
      if (req.method === 'GET') {
        const saved = (await storage.read(pathname))?.value;
        return sendJson(res, 200, { user, rev: saved?.rev ?? null, people: saved?.people ?? [] });
      }
      if (req.headers['x-opinions-account'] !== user.id) {
        throw new GridError(401, 'account_changed', '账号已切换，请重新打开看板');
      }
      const { applyOperation, BoardError, LIMITS, validId } = await import('../tools/market-opinions/model.mjs');
      const { baseRev, operationId, operation } = jsonBody(req) || {};
      if (!validId(operationId) || (baseRev !== null && (!Number.isSafeInteger(baseRev) || baseRev < 1))) {
        throw new GridError(400, 'operation', '保存请求格式无效');
      }
      const row = await storage.read(pathname);
      const saved = row?.value;
      const rev = saved?.rev ?? null;
      if (saved?.operations.includes(operationId)) {
        return sendJson(res, 200, { rev, people: saved.people });
      }
      if (rev !== baseRev) throw new GridError(409, 'conflict', '其他设备已更新看板');
      const current = saved?.people ?? [];
      let people;
      try {
        people = applyOperation(current, operation, new Date(now()).toISOString());
      } catch (error) {
        if (error instanceof BoardError) throw new GridError(400, 'data', error.message);
        throw error;
      }
      if (people === current) return sendJson(res, 200, { rev, people });
      const next = { rev: (rev ?? 0) + 1, people, operations: [...(saved?.operations ?? []).slice(-63), operationId] };
      if (Buffer.byteLength(JSON.stringify(next)) > LIMITS.bytes) {
        throw new GridError(413, 'too_large', '看板容量已满，请导出备份后精简记录');
      }
      try {
        await storage.write(pathname, next, row?.etag ?? null);
      } catch (error) {
        const latest = (await storage.read(pathname))?.value;
        if (latest?.operations.includes(operationId)) {
          return sendJson(res, 200, { rev: latest.rev, people: latest.people });
        }
        if (storage.isConflict?.(error) || (latest?.rev ?? null) !== rev) {
          throw new GridError(409, 'conflict', '其他设备已更新看板');
        }
        throw error;
      }
      return sendJson(res, 200, { rev: next.rev, people });
    } catch (error) {
      return handleError(res, error);
    }
  };
}

module.exports = { marketOpinions: makeMarketOpinionsHandler(), makeMarketOpinionsHandler };
