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
/** 잠깐의 연결 문제(받는 서버가 잠들어 있거나 느릴 때): 다시 보내면 될 수 있다 */
const flaky = (message) => Object.assign(new LinkError(message), { retry: true });

/** 자유학기 사이트가 읽는 요일·교시인지: 월~금 가운데 하나와 1~12 교시 숫자가 있어야 한다. "월5,6" · "수 2-3교시" → true */
function readableTime(raw) {
  const s = String(raw == null ? '' : raw).normalize('NFKC');
  const at = s.search(/[월화수목금]/);
  if (at < 0) return false;
  return [...s.slice(at + 1).matchAll(/\d+/g)].some((m) => Number(m[0]) >= 1 && Number(m[0]) <= 12);
}
const AREAS = ['주제선택', '진로탐색'];
/**
 * 보내기 전에 이쪽에서 먼저 걸러 낸다: 자유학기 사이트가 통째로 받지 않을 내용을 찜콩의 말로 알려 준다.
 * sessions: [{ area, time, name }] → 문제 글 목록(없으면 빈 배열)
 */
function problemsOf(sessions) {
  const out = [], times = new Set(), areaOf = new Map(), both = new Set();
  for (const x of sessions) {
    if (!AREAS.includes(x.area)) out.push(`영역 "${x.area}"은(는) 자유학기 사이트가 받지 않습니다. 주제선택 · 진로탐색만 보낼 수 있습니다.`);
    if (x.time && !readableTime(x.time)) times.add(x.time);
    const k = String(x.name).normalize('NFKC').replace(/\s+/g, ' ').trim();
    if (areaOf.has(k) && areaOf.get(k) !== x.area) both.add(k);
    areaOf.set(k, x.area);
  }
  for (const t of times) out.push(`요일·교시 "${t}"을(를) 자유학기 사이트가 읽지 못합니다. "월5,6"처럼 요일(월~금)과 교시 숫자로 적어 주세요.`);
  for (const n of both) out.push(`"${n}"이(가) 주제선택과 진로탐색에 모두 있습니다. 한쪽 이름을 다르게 해 주세요.`);
  return [...new Set(out)];
}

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
async function call({ base, key, method = 'GET', body, sub = '', allowLocal = false, timeoutMs = 30000 }) {
  const u = new URL(normalizeBase(base, allowLocal) + PATH + (sub === '/programs' ? sub : ''));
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
      res.on('error', () => reject(flaky('자유학기 사이트의 응답을 읽지 못했습니다.')));
    });
    req.setTimeout(timeoutMs, () => { req.destroy(); reject(flaky('자유학기 사이트가 응답하지 않습니다. 잠시 뒤 다시 보내 주세요.')); });
    req.on('error', () => reject(flaky('자유학기 사이트에 연결하지 못했습니다. 주소를 확인해 주세요.')));
    if (payload) req.write(payload);
    req.end();
  });
}

/** 받는 쪽이 보낸 글을 화면에 보일 만큼만 추린다(남의 서버가 준 글이므로 길이와 모양을 믿지 않는다) */
const line = (v, max = 300) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max) : '');
const lines = (v) => (Array.isArray(v) ? v.map((x) => line(x, 200)).filter(Boolean).slice(0, 200) : []);

/** 받는 쪽이 준 요약(무엇이 어떻게 들어가는지)을 화면에 보일 글 몇 줄로 바꾼다. 남의 서버가 준 값이므로 모양을 하나씩 확인한다 */
function notesOf(summary) {
  const s = summary && typeof summary === 'object' ? summary : {};
  const n = (v) => (Number.isInteger(v) && v >= 0 && v < 1e7 ? v : null);
  const out = [];
  const groups = lines(s.groups).slice(0, 10);
  if (groups.length) out.push('반 묶음: ' + groups.map((g) => g.replace(/^(\S+) /, '$1 · ')).join(' / '));
  if (Array.isArray(s.times)) for (const t of s.times.slice(0, 20)) {
    const label = line(t && t.label, 30), at = lines(t && t.times).slice(0, 10);
    if (label && at.length) out.push(`${label}: ${at.join(' / ')}`);
  }
  // 받는 쪽 명부에 없던 학번은 그쪽에서 학생으로 만들어진다(이름은 찜콩 서버에 없으므로 학번이 이름 자리에 들어간다)
  const fresh = n(s.newStudents);
  if (fresh) out.push(`새 학생 ${fresh.toLocaleString('ko-KR')}명: 학번으로 만들어집니다 · 이름은 자유학기 사이트에 명부를 붙여 넣으면 채워집니다`);
  // 찜콩 기준으로 맞춘다: 찜콩이 보낸 시간에 있는데 찜콩에는 없는 배정은 받는 쪽에서 빠진다
  const gone = n(s.removes);
  if (gone) out.push(`찜콩에 없는 배정 ${gone.toLocaleString('ko-KR')}건: 자유학기 사이트에서 빠집니다(그 출결 기록도 함께)`);
  const empty = n(s.emptyCourses);
  if (empty) out.push(`배정이 0명인 강좌 ${empty.toLocaleString('ko-KR')}개가 자유학기 사이트에 남아 있습니다 · 필요 없으면 그쪽에서 지웁니다`);
  const count = [['학생', n(s.students), '명'], ['프로그램', n(s.programs), '개'], ['강좌', n(s.courses), '개'], ['배정', n(s.enrolls), '건']].filter((x) => x[1] !== null).map((x) => `${x[0]} ${x[1].toLocaleString('ko-KR')}${x[2]}`);
  return { count: count.join(' · '), notes: out, warnings: lines(s.warnings).slice(0, 30) };
}

/** 자유학기 사이트의 프로그램 조사(선생님들이 보낸 영역 · 1기 · 2기 프로그램명). 남의 서버가 준 값이므로 모양을 하나씩 확인한다 */
function surveyOf(list) {
  const out = [];
  for (const x of Array.isArray(list) ? list.slice(0, 500) : []) {
    if (!x || typeof x !== 'object' || !['주제선택', '진로탐색'].includes(x.area)) continue;
    const tidy = (v) => line(v, 200).replace(/\s+/g, ' ').slice(0, 40).trim();
    const title1 = tidy(x.title1), title2 = tidy(x.title2);
    const half = ['앞반', '뒷반', '앞반 · 뒷반'].includes(x.half) ? x.half : ''; // 맡는 반(모름·없음은 뺀다)
    const room = tidy(x.room).slice(0, 30); // 담당자가 배정한 장소(없으면 뺀다)
    if (title1) out.push({ area: x.area, title1, title2, ...(half ? { half } : {}), ...(room ? { room } : {}) });
  }
  return out;
}

module.exports = { surveyOf, PATH, LinkError, isPrivate, normalizeBase, cleanKey, call, line, lines, readableTime, problemsOf, notesOf };
