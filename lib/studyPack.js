const {createHash, timingSafeEqual} = require('node:crypto');
const {sameOrigin, sendJson} = require('./siteHttp');

// Only a digest of the access proof is stored here. The independent decryption
// key stays in the browser. The origin hosts ciphertext only.
const verifier = '38e6ebd8ef18c3dbc4374526dd1b1c69d3a7e9ee443dcbc7c4ea62fa5fee7dd3';
const version = '68b00727d57086dc5be54cc7b0200c34665a3beccbee1158dbffa82a52054d73';
const digest = data => createHash('sha256').update(data).digest();
module.exports = async function studyPack(req, res) {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  if (req.method !== 'POST') return sendJson(res, 405, {error:'Method not allowed'});
  sameOrigin(req);
  const proof = req.headers['x-study-proof'];
  if (typeof proof !== 'string' || !/^[a-f0-9]{64}$/.test(proof) ||
      !timingSafeEqual(digest(proof), Buffer.from(verifier,'hex'))) {
    return sendJson(res, 401, {error:'请核对个人密钥'});
  }
  const upstream = await fetch('https://finance.688680.xyz/sk-'+version.slice(0,20)+'.bin', {
    redirect:'error', signal:AbortSignal.timeout(8000), headers:{'User-Agent':'Mozilla/5.0 (compatible; StudyReader/1.0)'}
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
