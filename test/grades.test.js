'use strict';
/* 모집 대상 학년: 전교생 · 한 학년 · 여러 학년(초등 1~6학년) */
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
  await t('POST', '/api/teacher/signup', { schoolName: '가상중학교', name: '교사', loginId: 'gradetest1', password: 'virtual-pass-2026' });
  const slug = (await t('GET', '/api/teacher/rounds')).data.schoolUrl.split('/s/')[1];
  return { app, t, session, slug, close: () => { app.server.closeAllConnections(); app.server.close(); } };
}
const numbers = (g, c, n) => Array.from({ length: n }, (_, i) => ({ grade: g, class: c, number: i + 1 }));

test('대상 학년: 여러 학년을 고를 수 있고, 예전 값(0~6)은 그대로이며, 이상한 값은 거절한다', async () => {
  const { t, close } = await setup({});
  try {
    const make = (grade) => t('POST', '/api/teacher/rounds', { title: '가상 모집', year: 2026, grade });
    const gradeOf = async (r) => (await t('GET', `/api/teacher/rounds/${r.data.id}`)).data.round.grade;
    assert.equal(await gradeOf(await make(0)), 0);
    assert.equal(await gradeOf(await make(2)), 2);
    assert.equal(await gradeOf(await make([2, 1])), 12); // 배열은 순서와 상관없이
    assert.equal(await gradeOf(await make(12)), 12);
    assert.equal(await gradeOf(await make([4, 5, 6])), 456); // 초등 고학년
    assert.equal(await gradeOf(await make([])), 0);
    for (const bad of [7, 21, 112, -1, 1.5, [0, 1], [7], 'x', 1234567]) assert.equal((await make(bad)).status, 400, JSON.stringify(bad));
    // 이름·대상 바꾸기
    const r = await make(1);
    const cur = (await t('GET', `/api/teacher/rounds/${r.data.id}`)).data.round;
    assert.equal((await t('PUT', `/api/teacher/rounds/${r.data.id}/settings`, { title: cur.title, year: cur.year, grade: 23, contact: cur.contact, deadlineAt: cur.deadlineAt })).status, 200);
    assert.equal(await gradeOf(r), 23);
  } finally { close(); }
});

test('대상 학년: 학생 공통 화면은 여러 학년 모집을 그 학년들에 모두 보여 준다', async () => {
  const { t, session, slug, close } = await setup({ codeOnly: true });
  try {
    const nums = [1, 2, 3].flatMap((g) => [{ grade: g, class: 1, number: 1 }]);
    await t('PUT', '/api/teacher/school/numbers', { students: nums });
    const codes = (await t('POST', '/api/teacher/school/codes', { mode: 'missing' })).data.codes;
    const r = (await t('POST', '/api/teacher/rounds', { title: '1·2학년 동아리', year: 2026, grade: [1, 2] })).data;
    await t('PUT', `/api/teacher/rounds/${r.id}/school-students`, { students: nums.filter((x) => x.grade <= 2) });
    await t('PUT', `/api/teacher/rounds/${r.id}/programs`, { programs: [{ name: '가', target: 5 }] });
    assert.equal((await t('POST', `/api/teacher/rounds/${r.id}/open`, {})).status, 200);
    const pub = (await session()('GET', `/api/public/schools/${slug}`)).data;
    const it = pub.items.find((x) => x.title === '1·2학년 동아리');
    assert.deepEqual(it.grades, [1, 2]);
    const see = async (g) => { const s = session(); await s('POST', '/api/student/portal/login', { slug, code: codes.find((x) => x.grade === g).code }); return (await s('GET', `/api/public/schools/${slug}`)).data.items.some((x) => x.title === '1·2학년 동아리'); };
    assert.equal(await see(1), true);
    assert.equal(await see(2), true);
    assert.equal(await see(3), false);
  } finally { close(); }
});
