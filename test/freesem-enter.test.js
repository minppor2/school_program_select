'use strict';
/* 자유학기 사이트에서 넘어오기: 연동 키로 서명한 일회용 입장권이 맞을 때만 그 학교 선생님으로 로그인된다 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { createApp } = require('../src/server');

const KEY = 'fs_' + 'A'.repeat(43);

/** 자유학기 사이트가 만드는 것과 같은 입장권 */
function ticket(iss, over = {}, key = KEY) {
  const now = Date.now();
  const body = Buffer.from(JSON.stringify({ v: 1, iss, sid: 7, name: '김가온', admin: false, kind: '교사', iat: now, exp: now + 180000, n: crypto.randomBytes(16).toString('hex'), ...over })).toString('base64url');
  return body + '.' + crypto.createHmac('sha256', crypto.createHash('sha256').update(key).digest()).update('freesem-enter-v1.' + body).digest('base64url');
}

async function setup(opts) {
  const site = http.createServer((req, res) => {
    const ok = req.headers.authorization === `Bearer ${KEY}`;
    res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(ok ? { ok: true, school: '시험 중학교', year: 2027 } : { error: 'x' }));
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const iss = `http://127.0.0.1:${site.address().port}`;
  const app = createApp({ dbPath: ':memory:', codeOnly: true, freesemAllowLocal: true, ...opts });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const session = () => {
    const jar = new Map();
    const call = async (method, p, body) => {
      const res = await fetch(base + p, { method, redirect: 'manual', headers: { 'Content-Type': 'application/json', Origin: base, Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') }, body: body ? JSON.stringify(body) : undefined });
      for (const c of res.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); jar.set(k, v); }
      const text = await res.text();
      let data; try { data = JSON.parse(text); } catch { data = text; }
      return { status: res.status, data, headers: res.headers, cookie: res.headers.getSetCookie().join(';') };
    };
    call.jar = jar;
    return call;
  };
  const admin = session();
  const loginId = 'adm' + Math.random().toString(36).slice(2, 8);
  assert.equal((await admin('POST', '/api/teacher/signup', { schoolName: '시험 중학교', name: '담당', loginId, password: 'Tt!' + Math.random().toString(36).slice(2, 12) + '9x' })).status, 200);
  return { admin, session, iss, loginId, link: () => admin('PUT', '/api/teacher/freesem', { url: iss, key: KEY }), close: () => { app.server.closeAllConnections(); app.server.close(); site.closeAllConnections(); site.close(); } };
}
const enter = (s, t) => s('GET', '/freesem/enter?t=' + t);
const me = async (s) => (await s('GET', '/api/teacher/me')).data.teacher;

test('맞는 입장권: 선생님 계정이 저절로 만들어지고 로그인된 채 교사 화면으로 넘어간다', async () => {
  const x = await setup();
  try {
    assert.equal((await x.link()).status, 200);
    const key = (await x.admin('POST', '/api/teacher/groups', { title: '자유학기', year: 2027, terms: 1, grade: 1 })).data.key;
    const s = x.session();
    const r = await enter(s, ticket(x.iss));
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), '/teacher'); // 주소창에 입장권이 남지 않는다
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    assert.match(r.cookie, /tt=[^;]+; Path=\/; HttpOnly; SameSite=Strict/);
    const t = await me(s);
    assert.equal(t.name, '김가온');
    assert.equal(t.admin, false);
    assert.equal(t.viaFreesem, true);
    assert.equal(t.schoolName, '시험 중학교');
    // 같은 학교의 자유학기 묶음이 바로 보인다
    const list = (await s('GET', '/api/teacher/rounds')).data;
    assert.ok(list.groups.some((g) => g.key === key));
    // 다시 넘어오면 같은 계정(이름이 바뀌었으면 따라 바뀐다), 계정이 늘지 않는다
    const s2 = x.session();
    await enter(s2, ticket(x.iss, { name: '김가온2' }));
    assert.equal((await me(s2)).name, '김가온2');
    const staff = (await x.admin('GET', '/api/teacher/school/teachers')).data.teachers;
    assert.equal(staff.length, 2);
    const linked = staff.find((t2) => t2.viaFreesem);
    assert.equal(linked.loginId, '자유학기 사이트');
    // 학교 설정(연동 바꾸기)은 관리자만
    assert.equal((await s('POST', '/api/teacher/freesem/delete', {})).status, 403);
    // 비밀번호가 없는 계정: 관리자가 임시 비밀번호를 만들 수 없다
    assert.equal((await x.admin('POST', `/api/teacher/school/teachers/${linked.id}/reset-password`, { password: 'x' })).status, 400);
  } finally { x.close(); }
});

test('담당자(admin) 입장권은 학교 관리자로 들어온다. 계정은 새로 생기지 않는다', async () => {
  const x = await setup();
  try {
    await x.link();
    const s = x.session();
    assert.equal((await enter(s, ticket(x.iss, { admin: true, name: '다른 이름', kind: '교사' }))).status, 302);
    const t = await me(s);
    assert.equal(t.admin, true);
    assert.equal(t.loginId, x.loginId);
    assert.equal(t.name, '담당'); // 관리자 계정의 이름은 건드리지 않는다
    assert.equal((await x.admin('GET', '/api/teacher/school/teachers')).data.teachers.length, 1);
  } finally { x.close(); }
});

test('틀린 입장권은 로그인되지 않는다: 고친 내용·다른 키·만료·미래·두 번째 사용·강사·다른 주소', async () => {
  const x = await setup();
  try {
    await x.link();
    const out = async (t) => {
      const s = x.session();
      const r = await enter(s, t);
      assert.equal(r.status, 302);
      assert.equal(r.headers.get('location'), '/teacher');
      assert.equal(r.cookie, '');
      assert.equal(await me(s), null);
    };
    const good = ticket(x.iss);
    const [b, sig] = good.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(b, 'base64url')), admin: true })).toString('base64url');
    await out(forged + '.' + sig);                                   // 내용을 고침
    await out(ticket(x.iss, {}, 'fs_' + 'B'.repeat(43)));            // 다른 키
    await out(ticket(x.iss, { iat: Date.now() - 400000, exp: Date.now() - 1000 })); // 만료
    await out(ticket(x.iss, { iat: Date.now() + 300000, exp: Date.now() + 480000 })); // 미래
    await out(ticket(x.iss, { exp: Date.now() + 86400000 }));        // 지나치게 긴 유효 시간
    await out(ticket(x.iss, { v: 2 }));
    await out(ticket(x.iss, { n: 'short' }));
    await out(ticket(x.iss, { sid: 0 }));
    await out(ticket(x.iss, { kind: '개인위탁' }));                   // 외부 강사
    await out(ticket('https://other.example'));                      // 연동하지 않은 주소
    await out('');
    await out('a.b');
    // 한 번 쓴 입장권은 다시 쓸 수 없다
    const s = x.session();
    await enter(s, good);
    assert.ok(await me(s));
    await out(good);
    // 비밀번호 로그인으로는 그 계정에 들어갈 수 없다
    assert.equal((await x.session()('POST', '/api/teacher/login', { loginId: 'fs:1:7', password: 'whatever-123' })).status, 401);
  } finally { x.close(); }
});

test('연동하지 않은 학교, 자유학기를 끈 사이트에서는 받지 않는다. 여러 번 틀리면 잠긴다', async () => {
  const a = await setup();
  try {
    const s = a.session();
    await enter(s, ticket(a.iss)); // 연동 전
    assert.equal(await me(s), null);
    await a.link();
    await a.admin('POST', '/api/teacher/freesem/delete', {});
    await enter(s, ticket(a.iss)); // 연동을 끊은 뒤
    assert.equal(await me(s), null);
    await a.link();
    for (let i = 0; i < 25; i++) await enter(a.session(), 'x'.repeat(30) + '.' + 'y'.repeat(43));
    await enter(s, ticket(a.iss)); // 잠긴 동안에는 맞는 입장권도 받지 않는다
    assert.equal(await me(s), null);
  } finally { a.close(); }
  const b = await setup({ freeSemester: false });
  try {
    const s = b.session();
    await enter(s, ticket(b.iss));
    assert.equal(await me(s), null);
  } finally { b.close(); }
});
