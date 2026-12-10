'use strict';
/* 연수·강당 시연용 가짜 학번과 「내 체험 번호 바로 받기」, 대조표 병합, 교실 모드 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/server');

async function setup(opts) {
  const app = createApp({ dbPath: ':memory:', ...opts });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const session = () => {
    let cookie = '';
    return async (method, p, body) => {
      const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
      const set = res.headers.getSetCookie();
      if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
      const text = await res.text();
      let data; try { data = JSON.parse(text); } catch { data = text; }
      return { status: res.status, data };
    };
  };
  const t = session();
  await t('POST', '/api/teacher/signup', { schoolName: '가상중학교', name: '교사', loginId: 'trialtest1', password: 'virtual-pass-2026' });
  const slug = (await t('GET', '/api/teacher/rounds')).data.schoolUrl.split('/s/')[1];
  return { app, t, session, slug, close: () => { app.server.closeAllConnections(); app.server.close(); } };
}
const numbers = (g, c, n) => Array.from({ length: n }, (_, i) => ({ grade: g, class: c, number: i + 1 }));

test('체험 번호: 켜야만 받고, 동시에 몰려도 같은 번호가 두 번 나가지 않으며, 실제 학생은 나가지 않는다', async () => {
  const { app, t, session, slug, close } = await setup({ codeOnly: true });
  try {
    await t('PUT', '/api/teacher/school/numbers', { students: numbers(1, 1, 5) });
    assert.equal((await session()('POST', '/api/student/portal/trial-claim', { slug })).status, 404); // 꺼져 있으면 못 받는다
    assert.equal((await t('PUT', '/api/teacher/school/trial-claim', { on: true })).status, 400); // 가짜 학번이 없으면 켤 수 없다
    assert.equal((await t('POST', '/api/teacher/school/trial', { action: 'make', count: 501 })).status, 400);
    assert.equal((await t('POST', '/api/teacher/school/trial', { action: 'make', count: 30 })).data.count, 30);
    assert.equal((await t('PUT', '/api/teacher/school/trial-claim', { on: true })).status, 200);
    const pub = (await session()('GET', `/api/public/schools/${slug}`)).data;
    assert.equal(pub.trialClaim, true);
    // 35명이 한꺼번에(같은 공유기) 누른다: 30명만 받고, 번호는 모두 다르며 9학년뿐이다
    const res = await Promise.all(Array.from({ length: 35 }, () => session()('POST', '/api/student/portal/trial-claim', { slug })));
    const ok = res.filter((r) => r.status === 200).map((r) => r.data);
    assert.equal(ok.length, 30);
    assert.equal(res.filter((r) => r.status === 409).length, 5);
    assert.equal(new Set(ok.map((x) => `${x.grade}-${x.class}-${x.number}`)).size, 30);
    assert.equal(new Set(ok.map((x) => x.code)).size, 30);
    assert.ok(ok.every((x) => x.grade === 9));
    // 받은 코드로 다시 들어올 수 있다
    assert.equal((await session()('POST', '/api/student/portal/login', { slug, code: ok[0].code })).status, 200);
    // 학교 명단 숫자·코드 일괄 발급에는 끼지 않는다
    const ros = (await t('GET', '/api/teacher/school/roster')).data;
    assert.equal(ros.students.filter((x) => !x.trial).length, 5);
    assert.deepEqual([ros.trial.count, ros.trial.claimed, ros.trial.claimOn], [30, 30, true]);
    assert.equal((await t('POST', '/api/teacher/school/codes', { mode: 'missing' })).data.codes.length, 5);
    // 명단을 다시 올려도 가짜 학번은 지워지지 않고, 9학년과 겹치면 거절
    await t('PUT', '/api/teacher/school/numbers', { students: numbers(1, 1, 4) });
    assert.equal(app.db.all('SELECT COUNT(*) AS n FROM school_students WHERE trial = 1')[0].n, 30);
    assert.equal((await t('PUT', '/api/teacher/school/numbers', { students: [...numbers(1, 1, 4), { grade: 9, class: 1, number: 1 }] })).status, 400);
    // 이름은 어디에도 없다
    assert.equal(app.db.all("SELECT COUNT(*) AS n FROM school_students WHERE name <> ''")[0].n, 0);
    // 지우면 받기도 꺼지고, 받아 간 코드로 못 들어온다
    assert.equal((await t('POST', '/api/teacher/school/trial', { action: 'clear' })).data.removed, 30);
    assert.equal((await session()('POST', '/api/student/portal/login', { slug, code: ok[1].code })).status, 401);
    assert.equal((await session()('POST', '/api/student/portal/trial-claim', { slug })).status, 404);
  } finally { close(); }
});

test('체험 번호: 관리자가 아니면 만들거나 켤 수 없고, 9학년에 실제 학번이 있으면 만들지 않는다', async () => {
  const { t, session, close } = await setup({ codeOnly: true });
  try {
    assert.equal((await session()('POST', '/api/teacher/school/trial', { action: 'make', count: 10 })).status, 401);
    await t('PUT', '/api/teacher/school/numbers', { students: [{ grade: 9, class: 1, number: 1 }] });
    assert.equal((await t('POST', '/api/teacher/school/trial', { action: 'make', count: 10 })).status, 400);
  } finally { close(); }
});

test('학교 명단 병합: 전입은 더하고 전출은 빼되, 남은 학생의 코드·제출한 지망은 그대로', async () => {
  const { app, t, session, slug, close } = await setup({ codeOnly: true });
  try {
    await t('PUT', '/api/teacher/school/numbers', { students: numbers(1, 1, 5) });
    const codes = (await t('POST', '/api/teacher/school/codes', { mode: 'missing' })).data.codes;
    const r = (await t('POST', '/api/teacher/rounds', { title: '동아리', year: 2026, grade: 0 })).data;
    await t('PUT', `/api/teacher/rounds/${r.id}/school-students`, { students: numbers(1, 1, 5) });
    await t('PUT', `/api/teacher/rounds/${r.id}/programs`, { programs: [{ name: '가', target: 5 }, { name: '나', target: 5 }] });
    await t('POST', `/api/teacher/rounds/${r.id}/open`, {});
    const round = (await t('GET', `/api/teacher/rounds/${r.id}`)).data;
    const rslug = round.joinUrl.split('/r/')[1];
    const s1 = session();
    assert.equal((await s1('POST', '/api/student/login', { slug: rslug, code: codes[0].code })).status, 200);
    assert.equal((await s1('POST', '/api/student/application', { prefs: [round.programs[1].id], requestId: 'merge-test-0001', baseVersion: 0 })).status, 200);
    // 1-1-5 전출, 1-1-6 전입
    const m = (await t('PUT', '/api/teacher/school/numbers', { students: [...numbers(1, 1, 4), { grade: 1, class: 1, number: 6 }] })).data;
    assert.deepEqual([m.added, m.removed], [1, 1]);
    const added = (await t('POST', '/api/teacher/school/codes', { mode: 'missing' })).data.codes;
    assert.deepEqual(added.map((x) => x.number), [6]); // 새 학생만 발급
    assert.equal((await session()('POST', '/api/student/portal/login', { slug, code: codes[0].code })).status, 200); // 남은 학생 코드 그대로
    assert.equal((await session()('POST', '/api/student/portal/login', { slug, code: codes[4].code })).status, 401); // 전출생 코드는 못 씀
    const app1 = (await t('GET', `/api/teacher/rounds/${r.id}`)).data.students.find((x) => x.number === 1);
    assert.equal(app1.app.kind, 'SUBMITTED'); // 제출한 지망 그대로
    assert.equal(app.db.all("SELECT COUNT(*) AS n FROM school_students WHERE name <> ''")[0].n, 0);
  } finally { close(); }
});

test('교실 모드: 같은 공유기에서 스스로 들어오는 상한이 15명 → 500명', async () => {
  const { t, session, close } = await setup({});
  try {
    const r = (await t('POST', '/api/teacher/rounds', { title: '체험', year: 2026, grade: 0 })).data;
    await t('PUT', `/api/teacher/rounds/${r.id}/programs`, { programs: [{ name: '가', target: 40 }] });
    await t('PUT', `/api/teacher/rounds/${r.id}/mode`, { mode: 'FCFS' });
    const auth = await t('PUT', `/api/teacher/rounds/${r.id}/auth`, { authMode: 'OPEN' });
    assert.equal(auth.status, 200, JSON.stringify(auth.data));
    await t('POST', `/api/teacher/rounds/${r.id}/open`, {});
    const rslug = (await t('GET', `/api/teacher/rounds/${r.id}`)).data.joinUrl.split('/r/')[1];
    const join = (i) => session()('POST', '/api/student/login', { slug: rslug, grade: 1, class: 1, number: i, name: `가상${i}` });
    for (let i = 1; i <= 15; i++) assert.equal((await join(i)).status, 200);
    assert.equal((await join(16)).status, 429); // 기본 15명
    assert.equal((await t('PUT', `/api/teacher/rounds/${r.id}/classroom`, { on: true })).data.limit, 500);
    assert.equal((await t('GET', `/api/teacher/rounds/${r.id}`)).data.round.classroom, true);
    for (let i = 16; i <= 30; i++) assert.equal((await join(i)).status, 200);
  } finally { close(); }
});
