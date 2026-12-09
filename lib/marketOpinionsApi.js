const { GridError } = require('./gridService');
const { sendJson, sameOrigin, jsonBody, handleError } = require('./gridHttp');
const store = require('./gridStore');

const PATHNAME = 'market-opinions/v1/shared.json';

function makeMarketOpinionsHandler({ storage = store, now = Date.now } = {}) {
  return async function marketOpinions(req, res) {
    try {
      if (req.method !== 'GET' && req.method !== 'PUT') {
        throw new GridError(405, 'method', '不支持的请求方法');
      }
      if (req.method === 'PUT') sameOrigin(req);
      if (req.method === 'GET') {
        const saved = (await storage.read(PATHNAME))?.value;
        return sendJson(res, 200, { rev: saved?.rev ?? null, people: saved?.people ?? [] });
      }
      const { applyOperation, BoardError, LIMITS, validId } = await import('../tools/market-opinions/model.mjs');
      const { baseRev, operationId, operation } = jsonBody(req) || {};
      if (!validId(operationId) || (baseRev !== null && (!Number.isSafeInteger(baseRev) || baseRev < 1))) {
        throw new GridError(400, 'operation', '保存请求格式无效');
      }
      const row = await storage.read(PATHNAME);
      const saved = row?.value;
      const rev = saved?.rev ?? null;
      if (saved?.operations.includes(operationId)) {
        return sendJson(res, 200, { rev, people: saved.people });
      }
      if (rev !== baseRev) throw new GridError(409, 'conflict', '看板已被更新');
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
        await storage.write(PATHNAME, next, row?.etag ?? null);
      } catch (error) {
        const latest = (await storage.read(PATHNAME))?.value;
        if (latest?.operations.includes(operationId)) {
          return sendJson(res, 200, { rev: latest.rev, people: latest.people });
        }
        if (storage.isConflict?.(error) || (latest?.rev ?? null) !== rev) {
          throw new GridError(409, 'conflict', '看板已被更新');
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
