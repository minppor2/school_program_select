'use strict';
/* 자유학기 운영지원시스템으로 배정 결과를 보낸다(서버 → 서버).
   교사가 적은 주소로 이 서버가 요청하게 되므로, 안쪽 망을 건드리지 못하게 막는다:
   https 만 · 기본 포트만 · 주소는 사이트 이름까지만 · 사설·내부 IP 는 거절 · 확인한 IP 로만 접속 · 넘겨주기(3xx)는 따르지 않는다. */
const dns = require('node:dns').promises;
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');

const PATH = '/api/integrations/zzimkong';
const KEY = /^fs_[A-Za-z0-9_-]{43}$/;
const MAX_REPLY = 1024 * 1024;

class LinkError extends Error {}

/** 바깥 인터넷 주소가 아니면 true (사설·루프백·링크 로컬·예약 대역) */
function isPrivate(ip) {
  const v = net.isIP(ip);
  if (v === 4) {
    const [a, b, c] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 198 && (b === 18 || b === 19))
      || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113);
  }
  if (v === 6) {
    const s = ip.toLowerCase();
    const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivate(mapped[1]);
    const first = parseInt(s.split(':')[0] || '0', 16);
    if (!(first >= 0x2000 && first <= 0x3fff)) return true; // 전역 주소(2000::/3)만 받는다
    return s.startsWith('2001:db8:') || s.startsWith('2002:') || /^2001:0?0?0?0:/.test(s) || s.startsWith('2001::');
  }
  return true;
}

/** 교사가 적은 주소 → "https://사이트이름". 올바르지 않으면 LinkError */
function normalizeBase(input, allowLocal) {
  let text = String(input == null ? '' : input).trim();
  if (!text) throw new LinkError('자유학기 사이트 주소를 적어 주세요.');
  if (text.length > 200) throw new LinkError('주소가 너무 깁니다.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'https://' + text;
  let u;
  try { u = new URL(text); } catch { throw new LinkError('주소를 확인해 주세요. 예: https://freesem.vercel.app'); }
  if (u.protocol !== 'https:' && !(allowLocal && u.protocol === 'http:')) throw new LinkError('https:// 로 시작하는 주소만 쓸 수 있습니다.');
  if (u.username || u.password) throw new LinkError('주소에 아이디나 비밀번호를 넣을 수 없습니다.');
  if (u.search || u.hash || !['', '/', PATH, PATH + '/'].includes(u.pathname)) throw new LinkError('주소는 사이트 이름까지만 적어 주세요. 예: https://freesem.vercel.app');
  if (u.port && !allowLocal) throw new LinkError('포트 번호가 붙은 주소는 쓸 수 없습니다.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!allowLocal && (net.isIP(host) ? isPrivate(host) : (!host.includes('.') || /(^|\.)(localhost|local|internal|lan|home|corp)$/i.test(host)))) throw new LinkError('이 주소로는 보낼 수 없습니다.');
  return u.origin;
}

const cleanKey = (key) => {
  const k = String(key == null ? '' : key).trim();
  if (!KEY.test(k)) throw new LinkError('연동 키를 확인해 주세요. 자유학기 사이트 [수강 배정] 화면에서 만든 fs_ 로 시작하는 키입니다.');
  return k;
};

/**
 * 자유학기 사이트에 요청한다. → { status, data }
 * 이름 풀이로 나온 주소를 모두 확인한 뒤, 확인한 그 주소로만 접속한다(풀이 결과가 그사이 바뀌어도 속지 않는다).
 */
async function call({ base, key, method = 'GET', body, allowLocal = false, timeoutMs = 30000 }) {
  const u = new URL(normalizeBase(base, allowLocal) + PATH);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  let addrs;
  try { addrs = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await dns.lookup(host, { all: true }); } catch { throw new LinkError('자유학기 사이트 주소를 찾지 못했습니다. 주소를 확인해 주세요.'); }
  if (!addrs.length) throw new LinkError('자유학기 사이트 주소를 찾지 못했습니다. 주소를 확인해 주세요.');
  if (!allowLocal && addrs.some((a) => isPrivate(a.address))) throw new LinkError('이 주소로는 보낼 수 없습니다.');
  const to = addrs[0];
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const headers = { Authorization: `Bearer ${key}`, Accept: 'application/json', 'User-Agent': 'jjimkong' };
  if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = payload.length; }
  return new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? https : http).request({
      protocol: u.protocol, hostname: host, port: u.port || (u.protocol === 'https:' ? 443 : 80), path: u.pathname, method, headers, agent: false,
      lookup: (h, o, cb) => (o && o.all ? cb(null, [{ address: to.address, family: to.family }]) : cb(null, to.address, to.family)),
    }, (res) => {
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > MAX_REPLY) { req.destroy(); reject(new LinkError('자유학기 사이트의 응답이 너무 깁니다.')); } else chunks.push(c); });
      res.on('end', () => {
        if (res.statusCode >= 300 && res.statusCode < 400) return reject(new LinkError('자유학기 사이트 주소가 다른 곳으로 넘어갑니다. 주소를 확인해 주세요.'));
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* JSON 이 아닌 응답 */ }
        resolve({ status: res.statusCode, data: data && typeof data === 'object' ? data : {} });
      });
      res.on('error', () => reject(new LinkError('자유학기 사이트의 응답을 읽지 못했습니다.')));
    });
    req.setTimeout(timeoutMs, () => { req.destroy(); reject(new LinkError('자유학기 사이트가 응답하지 않습니다. 잠시 뒤 다시 보내 주세요.')); });
    req.on('error', () => reject(new LinkError('자유학기 사이트에 연결하지 못했습니다. 주소를 확인해 주세요.')));
    if (payload) req.write(payload);
    req.end();
  });
}

/** 받는 쪽이 보낸 글을 화면에 보일 만큼만 추린다(남의 서버가 준 글이므로 길이와 모양을 믿지 않는다) */
const line = (v, max = 300) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max) : '');
const lines = (v) => (Array.isArray(v) ? v.map((x) => line(x, 200)).filter(Boolean).slice(0, 200) : []);

module.exports = { PATH, LinkError, isPrivate, normalizeBase, cleanKey, call, line, lines };
