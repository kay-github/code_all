const {createHash, timingSafeEqual} = require('node:crypto');
const {sameOrigin, sendJson, jsonBody} = require('./siteHttp');

// Production stores a proof digest and an AES-GCM wrapped data key.
// Passwords and the unwrapped key never cross this endpoint.
const version = '68b00727d57086dc5be54cc7b0200c34665a3beccbee1158dbffa82a52054d73';
const readingParts = Object.freeze({
  "1": "269d13ba7340665551c94fc63a34f12ef866163fc38ab9906f8147c139f18e88",
  "2": "3d616344806e2bea428d681154d741cfd3c63e4e58da7a637139ba02b8708e4e",
  "3": "57fa1a630a768dba9eb0dfeefd0d2e6cfd92b2ce633a70da4892d8f14fa0b058",
  "4": "cb4d9cfcabf7966a6fb6a64de93728950d0de610c9e89ca3ec2f4b36abcf223b",
  "5": "891e0dcbb861b351d9b66f16926f7c2ed0a5be1c38adc80862296331feca7c16",
  "6": "ba7752297949c852c6bd99c9f2d30d235b333a5cee8b371759c8ba4cd9ad9c2b",
  "7": "6bfacaabc2861956065584fa77cfdc0634b4413f5b3cdaede22512e4516b007c",
  "8": "86fef2786e88b7a693067957e1da507971686d9fdd50cf8d151666ff68b6d9bf",
  "book": "c51ed9af1e5c53f35dee793e152a8f67e3235cc774ee543555ded2264a2e9a3c"
});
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
  const part=req.query.read;
  let expected=version;
  let path='sk-'+version.slice(0,20);
  if (part!==undefined) {
    if (typeof part!=='string'||!Object.hasOwn(readingParts,part)) return sendJson(res,404,{error:'无此章节'});
    expected=readingParts[part];
    path='assets/read-'+expected.slice(0,24);
  } else {
    res.setHeader('X-Study-Envelope', envelope);
    if (req.query.local === '1') return sendJson(res, 200, {ok:true});
  }
  const upstream = await fetch('https://finance.688680.xyz/'+path+'.bin'+(part===undefined?'':'?v=3'), {
    redirect:'error', signal:AbortSignal.timeout(15000), headers:{'User-Agent':'Mozilla/5.0 (compatible; StudyReader/1.0)'}
  });
  if (!upstream.ok) return sendJson(res, 503, {error:'资料暂时不可用'});
  const buf = Buffer.from(await upstream.arrayBuffer());
  if (digest(buf).toString('hex') !== expected) return sendJson(res, 502, {error:'资料版本校验失败'});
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
