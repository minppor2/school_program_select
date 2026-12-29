'use strict';
/* 자유학기 운영지원시스템 연동: 공개한 묶음의 배정을 학번만으로 보낸다. 이름과 연동 키는 밖으로 나가지 않는다 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../src/server');
const freesem = require('../src/freesem');

const KEY = 'fs_' + 'a'.repeat(43);

/** 가짜 자유학기 사이트: 받은 요청을 적어 두고, 정해 둔 대로 답한다 */
async function receiver(reply, wait = 0) {
  const got = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      got.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      const out = req.headers.authorization !== `Bearer ${KEY}` ? [401, { error: '연동 키가 맞지 않습니다.' }]
        : req.method === 'GET' ? [200, { ok: true, school: '시험 중학교', year: 2027 }] : reply(body);
      setTimeout(() => { res.writeHead(out[0], { 'Content-Type': 'application/json' }); res.end(JSON.stringify(out[1])); }, req.method === 'POST' ? wait : 0);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { got, url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

async function setup(opts) {
  const app = createApp({ dbPath: ':memory:', codeOnly: true, freesemAllowLocal: true, freesemDelay: 30, ...opts });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const session = () => {
    const jar = new Map();
    return async (method, p, body) => {
      const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Origin: base, Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') }, body: body ? JSON.stringify(body) : undefined });
      for (const c of res.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); jar.set(k, v); }
      const text = await res.text();
      let data; try { data = JSON.parse(text); } catch { data = text; }
      return { status: res.status, data, text };
    };
  };
  return { session, close: () => { app.server.closeAllConnections(); app.server.close(); } };
}

/** 학교를 만들고, 두 시간대짜리 자유학기 묶음을 배정해 검토 단계까지 가져간다 */
async function bundle(t) {
  assert.equal((await t('POST', '/api/teacher/signup', { schoolName: '시험 중학교', name: '담당', loginId: 'link' + Math.random().toString(36).slice(2, 8), password: 'Tt!' + Math.random().toString(36).slice(2, 12) + '9x' })).status, 200);
  const students = [];
  for (let c = 1; c <= 2; c++) for (let n = 1; n <= 4; n++) students.push({ grade: 1, class: c, number: n });
  assert.equal((await t('PUT', '/api/teacher/school/numbers', { students })).status, 200);
  const key = (await t('POST', '/api/teacher/groups', { title: '자유학기', year: 2027, terms: 1, grade: 1 })).data.key;
  const prog = (name, time) => ({ name, time, cohort: '전체', term: 1, capacity: 4, place: '1층', clash: [] });
  const set = await t('PUT', `/api/teacher/groups/${key}/setup`, { programs: { 주제선택: [prog('가', '월2,3'), prog('나', '월2,3')], 진로탐색: [prog('다', '수2,3'), prog('라', '수2,3')] } });
  assert.equal(set.status, 200, JSON.stringify(set.data));
  return key;
}

test('주소 확인: https 만, 사설·내부 주소와 포트·경로는 거절한다', () => {
  assert.equal(freesem.normalizeBase('freesem.vercel.app'), 'https://freesem.vercel.app');
  assert.equal(freesem.normalizeBase(' https://freesem.vercel.app/ '), 'https://freesem.vercel.app');
  for (const bad of ['http://freesem.vercel.app', 'https://localhost', 'https://127.0.0.1', 'https://10.0.0.5', 'https://192.168.0.10', 'https://169.254.169.254', 'https://[::1]', 'https://[fd00::1]',
    'https://intranet', 'https://db.internal', 'https://freesem.vercel.app:8443', 'https://freesem.vercel.app/other', 'https://a:b@freesem.vercel.app', 'https://freesem.vercel.app/?x=1', 'ftp://freesem.vercel.app', '']) {
    assert.throws(() => freesem.normalizeBase(bad), freesem.LinkError, bad);
  }
  for (const ip of ['10.1.2.3', '127.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fc00::1', '::ffff:10.0.0.1', '2001:db8::1']) assert.equal(freesem.isPrivate(ip), true, ip);
  for (const ip of ['76.76.21.21', '8.8.8.8', '172.32.0.1', '2606:4700::1111']) assert.equal(freesem.isPrivate(ip), false, ip);
  assert.throws(() => freesem.cleanKey('fs_short'), freesem.LinkError);
  assert.equal(freesem.cleanKey(` ${KEY} `), KEY);
});

test('올린 사이트(시험 허용을 켜지 않음)에서는 이 컴퓨터 주소로 연결하지 않는다', async () => {
  const r = await receiver(() => [200, { ok: true }]);
  const { session, close } = await setup({ freesemAllowLocal: false });
  try {
    const t = session();
    await bundle(t);
    const put = await t('PUT', '/api/teacher/freesem', { url: r.url, key: KEY });
    assert.equal(put.status, 400);
    assert.equal(r.got.length, 0); // 요청이 나가지 않았다
  } finally { close(); r.close(); }
});

test('연결 확인 뒤에만 저장하고, 키는 어떤 응답에도 나오지 않는다. 주소를 바꾸면 키를 다시 넣어야 한다', async () => {
  const r = await receiver(() => [200, { ok: true, message: '반영' }]);
  const { session, close } = await setup();
  try {
    const t = session();
    const key = await bundle(t);
    assert.deepEqual((await t('GET', '/api/teacher/freesem')).data, { available: true, canEdit: true, url: '', keySet: false, updatedAt: null });
    assert.equal((await t('PUT', '/api/teacher/freesem', { url: r.url, key: 'fs_' + 'b'.repeat(43) })).status, 400); // 틀린 키 → 저장하지 않음
    assert.equal((await t('GET', '/api/teacher/freesem')).data.keySet, false);
    const put = await t('PUT', '/api/teacher/freesem', { url: r.url, key: KEY });
    assert.deepEqual([put.status, put.data.school, put.data.year], [200, '시험 중학교', 2027]);
    const seen = [put, await t('GET', '/api/teacher/freesem'), await t('GET', `/api/teacher/groups/${key}/freesem`), await t('GET', `/api/teacher/groups/${key}`), await t('GET', '/api/teacher/rounds')];
    for (const x of seen) assert.ok(!x.text.includes(KEY), '연동 키가 응답에 들어 있다');
    assert.equal(seen[1].data.keySet, true);
    assert.equal((await t('PUT', '/api/teacher/freesem', { url: r.url })).status, 200); // 같은 주소면 키를 다시 넣지 않아도 된다
    assert.equal((await t('PUT', '/api/teacher/freesem', { url: 'http://localhost:' + r.url.split(':').pop() })).status, 400); // 다른 주소 → 키 필요
    assert.equal((await t('POST', '/api/teacher/freesem/delete')).status, 200);
    assert.equal((await t('GET', '/api/teacher/freesem')).data.keySet, false);
  } finally { close(); r.close(); }
});

test('공개하면 저절로 묶음 전체가 나가고, 학번만 간다. 다시 보내기도 된다', async () => {
  const r = await receiver((body) => [200, { ok: true, message: `학생 8명 · 배정 ${body.rows.length}건 반영`, failed: ['1학년 2반 4번: 학생 명부에 없습니다.'] }]);
  const { session, close } = await setup();
  try {
    const t = session();
    const key = await bundle(t);
    assert.equal((await t('PUT', '/api/teacher/freesem', { url: r.url, key: KEY })).status, 200);
    const empty = await t('POST', `/api/teacher/groups/${key}/freesem`, {});
    assert.deepEqual([empty.status, empty.data.ok], [200, false]); // 공개 전에는 보낼 것이 없다
    assert.match(empty.data.text, /공개한 시간대가 없습니다/);

    const rounds = (await t('GET', `/api/teacher/groups/${key}`)).data.rounds;
    assert.equal(rounds.length, 2);
    for (const x of rounds) assert.equal((await t('POST', `/api/teacher/rounds/${x.id}/open`, {})).status, 200);
    for (const x of rounds) assert.equal((await t('POST', `/api/teacher/rounds/${x.id}/close`, {})).status, 200);
    const alloc = await t('POST', `/api/teacher/groups/${key}/allocate`, {});
    assert.equal(alloc.status, 200, JSON.stringify(alloc.data));
    const before = r.got.length;
    for (const x of rounds) {
      const d = (await t('GET', `/api/teacher/rounds/${x.id}`)).data;
      const pub = await t('POST', `/api/teacher/rounds/${x.id}/publish`, { runId: d.run.id });
      assert.equal(pub.status, 200, JSON.stringify(pub.data));
    }
    await new Promise((res) => setTimeout(res, 400));
    const posts = r.got.slice(before).filter((x) => x.method === 'POST');
    assert.equal(posts.length, 1, '시간대 둘을 공개해도 전송은 한 번');
    const sent = posts[0];
    assert.deepEqual([sent.url, sent.auth, sent.body.year, sent.body.mode, sent.body.rows.length], ['/api/integrations/zzimkong', `Bearer ${KEY}`, 2027, 'apply', 16]);
    assert.deepEqual(Object.keys(sent.body.rows[0]).sort(), ['area', 'capacity', 'class', 'cohort', 'grade', 'number', 'place', 'program', 'term', 'time']); // 이름이 없다
    assert.ok(sent.body.rows.every((x) => x.grade === 1 && ['주제선택', '진로탐색'].includes(x.area) && ['월2,3', '수2,3'].includes(x.time) && x.capacity === 4 && x.place === '1층'));
    const slug = (await t('GET', '/api/teacher/privacy')).data.url.split('/privacy/')[1];
    assert.equal((await session()('GET', `/api/public/privacy/${slug}`)).data.sendsTo, r.url.replace('http://', '')); // 처리방침에 보내는 곳이 적힌다
    const last = (await t('GET', `/api/teacher/groups/${key}/freesem`)).data;
    assert.deepEqual([last.linked, last.last.ok, last.last.auto, last.last.rows, last.last.failed], [true, true, true, 16, ['1학년 2반 4번: 학생 명부에 없습니다.']]);

    const again = await t('POST', `/api/teacher/groups/${key}/freesem`, {});
    assert.deepEqual([again.status, again.data.ok, again.data.rows, again.data.auto], [200, true, 16, false]);
    const pre = await t('POST', `/api/teacher/groups/${key}/freesem`, { mode: 'preview' });
    assert.equal(r.got[r.got.length - 1].body.mode, 'preview');
    assert.equal(pre.data.ok, true);
    assert.equal((await t('GET', `/api/teacher/groups/${key}/freesem`)).data.last.auto, false); // 미리 보기는 기록을 바꾸지 않는다
  } finally { close(); r.close(); }
});

test('받는 쪽이 느려 전송이 가는 중에 다음 시간대를 공개해도, 마지막 전송에는 모든 시간대가 들어 있다', async () => {
  const r = await receiver((body) => [200, { ok: true, message: `배정 ${body.rows.length}건 반영` }], 300);
  const { session, close } = await setup();
  try {
    const t = session();
    const key = await bundle(t);
    assert.equal((await t('PUT', '/api/teacher/freesem', { url: r.url, key: KEY })).status, 200);
    const rounds = (await t('GET', `/api/teacher/groups/${key}`)).data.rounds;
    for (const x of rounds) await t('POST', `/api/teacher/rounds/${x.id}/open`, {});
    for (const x of rounds) await t('POST', `/api/teacher/rounds/${x.id}/close`, {});
    assert.equal((await t('POST', `/api/teacher/groups/${key}/allocate`, {})).status, 200);
    const before = r.got.length;
    const publish = async (x) => assert.equal((await t('POST', `/api/teacher/rounds/${x.id}/publish`, { runId: (await t('GET', `/api/teacher/rounds/${x.id}`)).data.run.id })).status, 200);
    await publish(rounds[0]);
    await new Promise((res) => setTimeout(res, 150)); // 첫 전송(8건)이 가는 중
    await publish(rounds[1]);
    await new Promise((res) => setTimeout(res, 1000));
    const posts = r.got.slice(before).filter((x) => x.method === 'POST');
    assert.deepEqual(posts.map((x) => x.body.rows.length), [8, 16]);
    assert.equal((await t('GET', `/api/teacher/groups/${key}/freesem`)).data.last.rows, 16);
  } finally { close(); r.close(); }
});

test('받는 쪽이 거절해도 공개는 그대로이고, 까닭을 교사에게 보여 준다', async () => {
  const r = await receiver(() => [409, { error: '학년도가 다릅니다. 자유학기 사이트는 2028학년도를 준비 중입니다.', problems: ['year'] }]);
  const { session, close } = await setup();
  try {
    const t = session();
    const key = await bundle(t);
    assert.equal((await t('PUT', '/api/teacher/freesem', { url: r.url, key: KEY })).status, 200);
    const rounds = (await t('GET', `/api/teacher/groups/${key}`)).data.rounds;
    for (const x of rounds) await t('POST', `/api/teacher/rounds/${x.id}/open`, {});
    for (const x of rounds) await t('POST', `/api/teacher/rounds/${x.id}/close`, {});
    await t('POST', `/api/teacher/groups/${key}/allocate`, {});
    for (const x of rounds) {
      const d = (await t('GET', `/api/teacher/rounds/${x.id}`)).data;
      assert.equal((await t('POST', `/api/teacher/rounds/${x.id}/publish`, { runId: d.run.id })).status, 200);
    }
    await new Promise((res) => setTimeout(res, 400));
    assert.ok((await t('GET', `/api/teacher/groups/${key}`)).data.rounds.every((x) => x.status === 'PUBLISHED'));
    const last = (await t('GET', `/api/teacher/groups/${key}/freesem`)).data.last;
    assert.deepEqual([last.ok, last.auto], [false, true]);
    assert.match(last.text, /학년도가 다릅니다/);
  } finally { close(); r.close(); }
});

test('체험 학교와 다른 학교는 쓸 수 없다', async () => {
  const r = await receiver(() => [200, { ok: true }]);
  const { session, close } = await setup();
  try {
    const demo = session();
    const demoKey = (await demo('POST', '/api/demo/start', { kind: 'free' })).data.group;
    assert.equal((await demo('GET', '/api/teacher/freesem')).data.available, false);
    assert.equal((await demo('PUT', '/api/teacher/freesem', { url: r.url, key: KEY })).status, 403);
    assert.equal((await demo('POST', `/api/teacher/groups/${demoKey}/freesem`, {})).status, 403);
    const a = session(), b = session();
    const key = await bundle(a);
    await bundle(b);
    assert.equal((await a('PUT', '/api/teacher/freesem', { url: r.url, key: KEY })).status, 200);
    assert.equal((await b('GET', '/api/teacher/freesem')).data.keySet, false); // 학교마다 따로
    assert.equal((await b('POST', `/api/teacher/groups/${key}/freesem`, {})).status, 404); // 남의 묶음
    assert.equal((await session()('GET', `/api/teacher/groups/${key}/freesem`)).status, 401);
    assert.equal(r.got.filter((x) => x.method === 'POST').length, 0);
  } finally { close(); r.close(); }
});
