const {createHash, timingSafeEqual} = require('node:crypto');
const {sameOrigin, sendJson, jsonBody} = require('./siteHttp');

// Production stores a proof digest and an AES-GCM wrapped data key.
// Passwords and the unwrapped key never cross this endpoint.
const version = 'b87088a3e1b532fee3262b6cd36e3dfde1850c88c6648d6fc75611586bdfb853';
const digest = data => createHash('sha256').update(data).digest();
module.exports = async function studyPack(req, res) {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  if (req.method !== 'POST') return sendJson(res, 405, {error:'Method not allowed'});
  sameOrigin(req);
  const [verifier, envelope] = (process.env.STUDY_PASSWORD_V1 || '').trim().split('.');
  const proof = req.headers['x-study-proof'];
  if (typeof proof !== 'string' || !/^[a-f0-9]{64}$/.test(proof) ||
      !/^[a-f0-9]{64}$/.test(verifier) || !/^[A-Za-z0-9+/]{95}=$/.test(envelope) ||
      !timingSafeEqual(digest(proof), Buffer.from(verifier,'hex'))) {
    return sendJson(res, 401, {error:'学习密码不正确'});
  }
  if (req.query.sync === '1') return syncProgress(req,res);
  if(req.query.read!==undefined)return sendJson(res,410,{error:'旧资料已停用'});
  res.setHeader('X-Study-Envelope',envelope);
  if(req.query.local==='1')return sendJson(res,200,{ok:true});
  const upstream = await fetch('https://finance.688680.xyz/assets/read-'+version.slice(0,24)+'.bin', {
    redirect:'error', signal:AbortSignal.timeout(15000), headers:{'User-Agent':'Mozilla/5.0 (compatible; StudyReader/1.0)'}
  });
  if (!upstream.ok) return sendJson(res, 503, {error:'资料暂时不可用'});
  const buf = Buffer.from(await upstream.arrayBuffer());
  if (digest(buf).toString('hex') !== version) return sendJson(res, 502, {error:'资料版本校验失败'});
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('Content-Type','application/octet-stream');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.statusCode = 200;
  res.end(buf);
};

async function syncProgress(req,res) {
  const body=jsonBody(req,3000100);
  const {rev,value}=body;
  if (!Number.isSafeInteger(rev) || rev < -1 ||
      Object.keys(body).some(k=>k!=='rev' && k!=='value') ||
      (value!==undefined && (rev<0 || typeof value!=='string' || value.length<40 ||
        value.length>3000000 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(value)))) {
    return sendJson(res,400,{error:'进度格式无效'});
  }
  const service=(process.env.STUDY_SYNC_SERVICE||'').trim();
  if (/^[0-9a-f]{64}$/.test(service)) {
    try {
      const upstream=await fetch('https://finance.688680.xyz/api/study/sync',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
        headers:{'User-Agent':'Mozilla/5.0 (compatible; StudyReader/1.0)',
          'Content-Type':'application/json','X-Study-Service':service},
        body:JSON.stringify({rev,value})
      });
      if ([200,409].includes(upstream.status)) {
        const data=await upstream.json();
        if (Number.isSafeInteger(data.rev) && data.rev>=0) {
          return sendJson(res,upstream.status,{rev:data.rev,value:data.value});
        }
      }
    } catch { /* Keep upstream details private. */ }
  }
  return sendJson(res,503,{error:'个人服务器暂时无法同步'});
}
