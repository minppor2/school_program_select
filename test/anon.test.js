'use strict';
/* 코드만 쓰는 모집(이름 없는 명단): 서버에는 번호와 코드 확인값만 있고, 학생은 코드만으로 들어온다. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/server');

async function setup() {
  const app = createApp({ dbPath: ':memory:' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const session = () => {
    let cookie = '';
    return async (method, p, body) => {
      const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
      const set = res.headers.getSetCookie();
      if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
      return { status: res.status, data: await res.json() };
    };
  };
  const t = session();
  await t('POST', '/api/teacher/signup', { schoolName: '가상중학교', name: '교사', loginId: 'anonteacher', password: 'virtual-pass-2026' });
  const { data: { id } } = await t('POST', '/api/teacher/rounds', { title: '코드만 모집', year: 2026 });
  const R = `/api/teacher/rounds/${id}`;
  return { app, t, R, session, close: () => { app.server.closeAllConnections(); app.server.close(); } };
}

test('코드만: 번호만 있는 명단이 만들어지고, 이름·학년·반은 서버에 없다', async () => {
  const { app, t, R, close } = await setup();
  try {
    await t('PUT', `${R}/roster`, { csv: '학년,반,번호,이름\n1,1,1,김하늘\n1,1,2,이바다' });
    assert.equal((await t('PUT', `${R}/auth`, { authMode: 'ANON', count: 0 })).status, 400);
    assert.equal((await t('PUT', `${R}/auth`, { authMode: 'ANON', count: 1001 })).status, 400);
    const made = await t('PUT', `${R}/auth`, { authMode: 'ANON', count: 6 });
    assert.equal(made.status, 200);
    const rows = app.db.all('SELECT grade, class, number, name FROM students ORDER BY number');
    assert.equal(rows.length, 6);
    assert.ok(rows.every((s, i) => s.grade === 0 && s.class === 0 && s.number === i + 1 && s.name === ''));
    assert.equal(JSON.stringify(rows).includes('김하늘'), false);
    // 이름이 든 명단·전입은 받지 않는다
    const up = await t('PUT', `${R}/roster`, { csv: '학년,반,번호,이름\n1,1,1,김하늘' });
    assert.equal(up.status, 400);
    assert.equal(up.data.error.code, 'ANON_ROUND');
    // 선착순으로는 바꿀 수 없다
    assert.equal((await t('PUT', `${R}/mode`, { mode: 'FCFS' })).status, 400);
    // 인원을 줄이면 뒤 번호만 지워지고, 다른 방식으로 바꾸면 번호 명단은 비워진다
    await t('PUT', `${R}/auth`, { authMode: 'ANON', count: 4 });
    assert.equal(app.db.get('SELECT COUNT(*) AS n FROM students').n, 4);
    await t('PUT', `${R}/auth`, { authMode: 'NAME' });
    assert.equal(app.db.get('SELECT COUNT(*) AS n FROM students').n, 0);
  } finally { close(); }
});

test('코드만: 학생은 코드만으로 들어와 신청하고, 틀린 코드·남의 모집 코드는 통하지 않는다', async () => {
  const { app, t, R, session, close } = await setup();
  try {
    await t('PUT', `${R}/auth`, { authMode: 'ANON', count: 4 });
    await t('PUT', `${R}/programs`, { programs: [{ name: '축구', description: '', place: '', target: 2 }, { name: '탁구', description: '', place: '', target: 2 }] });
    // 준비 확인은 명부·프로그램만 본다(코드 발급 여부는 넣지 않는다)
    assert.ok(!(await t('GET', R)).data.openChecks.some((c) => /코드/.test(c.text)));
    const { data: { codes } } = await t('POST', `${R}/codes`, { mode: 'missing' });
    assert.equal(codes.length, 4);
    assert.ok(codes.every((c) => c.name === '' && c.grade === 0 && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(c.code)));
    assert.equal(JSON.stringify(app.db.all('SELECT * FROM students')).includes(codes[0].code.replace('-', '')), false); // 코드 원문은 저장하지 않는다
    assert.equal((await t('POST', `${R}/open`, {})).status, 200);
    const d = (await t('GET', R)).data;
    const slug = d.joinUrl.split('/r/')[1];
    const pub = await session()('GET', `/api/public/rounds/${slug}`);
    assert.equal(pub.data.round.auth, 'ANON');

    const s = session();
    assert.equal((await s('POST', '/api/student/login', { slug, code: 'AAAA-AAAA' })).status, 401);
    assert.equal((await s('POST', '/api/student/login', { slug, code: '' })).status, 401);
    assert.equal((await s('POST', '/api/student/login', { slug, code: { a: 1 } })).status, 401);
    assert.equal((await s('POST', '/api/student/login', { slug, grade: 0, class: 0, number: 1, name: '' })).status, 401); // 번호만으로는 못 들어온다
    const ok = await s('POST', '/api/student/login', { slug, code: codes[2].code.toLowerCase() });
    assert.equal(ok.status, 200);
    const me = (await s('GET', '/api/student/me')).data;
    assert.equal(me.student.number, codes[2].number);
    assert.equal(me.student.name, '');
    const progs = me.programs || d.programs;
    const sub = await s('POST', '/api/student/application', { prefs: [progs[0].id, null, null], requestId: 'anon-test-0001-aaaa', baseVersion: 0 });
    assert.equal(sub.status, 200, JSON.stringify(sub.data));
    assert.equal(app.db.get("SELECT COUNT(*) AS n FROM applications WHERE kind = 'SUBMITTED'").n, 1);
  } finally { close(); }
});

test('코드만: 계속 틀리면 잠긴다', async () => {
  const { t, R, session, close } = await setup();
  try {
    await t('PUT', `${R}/auth`, { authMode: 'ANON', count: 2 });
    await t('PUT', `${R}/programs`, { programs: [{ name: '축구', description: '', place: '', target: 1 }, { name: '탁구', description: '', place: '', target: 1 }] });
    const { data: { codes } } = await t('POST', `${R}/codes`, { mode: 'missing' });
    await t('POST', `${R}/open`, {});
    const slug = (await t('GET', R)).data.joinUrl.split('/r/')[1];
    const s = session();
    let last = 0;
    for (let i = 0; i < 301; i++) last = (await s('POST', '/api/student/login', { slug, code: 'ZZZZ-ZZZ' + (i % 9 + 1) })).status;
    assert.equal(last, 429);
    assert.equal((await s('POST', '/api/student/login', { slug, code: codes[0].code })).status, 429); // 잠긴 동안에는 맞는 코드도 받지 않는다
  } finally { close(); }
});
