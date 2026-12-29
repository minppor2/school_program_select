'use strict';
/* 신입생 안내 · 연습: 접수 전에 정한 시각부터 프로그램을 보여 주고 연습을 열어 준다. 연습은 서버에 아무것도 남기지 않는다 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/server');

async function setup(opts) {
  const app = createApp({ dbPath: ':memory:', codeOnly: true, ...opts });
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
  return { app, session, close: () => { app.server.closeAllConnections(); app.server.close(); } };
}

/** 앞반(1·2반)·뒷반(3·4반)으로 나눈 자유학기 묶음 */
async function bundle(t) {
  assert.equal((await t('POST', '/api/teacher/signup', { schoolName: '시험 중학교', name: '담당', loginId: 'gd' + Math.random().toString(36).slice(2, 8), password: 'Tt!' + Math.random().toString(36).slice(2, 12) + '9x' })).status, 200);
  const students = [];
  for (let c = 1; c <= 4; c++) for (let n = 1; n <= 3; n++) students.push({ grade: 1, class: c, number: n });
  assert.equal((await t('PUT', '/api/teacher/school/numbers', { students })).status, 200);
  const key = (await t('POST', '/api/teacher/groups', { title: '1학년 자유학기', year: 2027, terms: 2, grade: 1 })).data.key;
  const prog = (name, time, cohort, term) => ({ name, time, cohort, term, capacity: 6, place: '1층', clash: [] });
  const set = await t('PUT', `/api/teacher/groups/${key}/setup`, { cohorts: [{ name: 'A', classes: [1, 2] }, { name: 'B', classes: [3, 4] }],
    programs: { 주제선택: [prog('앞 가 1', '월5,6', 'A', 1), prog('앞 나 1', '월5,6', 'A', 1), prog('앞 가 2', '월5,6', 'A', 2), prog('뒤 가 1', '화5,6', 'B', 1), prog('뒤 가 2', '화5,6', 'B', 2)],
      진로탐색: [prog('앞 진로 1', '수5,6', 'A', 1), prog('앞 진로 2', '수5,6', 'A', 2), prog('뒤 진로 1', '목5,6', 'B', 1), prog('뒤 진로 2', '목5,6', 'B', 2)] } });
  assert.equal(set.status, 200, JSON.stringify(set.data));
  const slug = (await t('GET', '/api/teacher/rounds')).data.schoolUrl.split('/s/')[1];
  return { key, slug };
}
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
const later = (min) => new Date(Date.now() + min * 60000).toISOString();

test('안내를 정하지 않으면 학생 화면에 아무것도 나오지 않고, 안내·연습 주소도 열리지 않는다', async () => {
  const { session, close } = await setup();
  try {
    const t = session(), pub = session();
    const { key, slug } = await bundle(t);
    assert.deepEqual((await pub('GET', `/api/public/schools/${slug}`)).data.guides, []);
    assert.equal((await pub('GET', `/api/public/groups/${key}/guide`)).status, 404);
    assert.equal((await pub('GET', `/api/public/groups/${key}/trial?cohort=0`)).status, 404);
  } finally { close(); }
});

test('여는 시각 전에는 날짜만 보이고, 안내가 먼저 · 연습이 나중에 열린다', async () => {
  const { session, close } = await setup();
  try {
    const t = session(), pub = session();
    const { key, slug } = await bundle(t);
    assert.equal((await pub('PUT', `/api/teacher/groups/${key}/guide`, { guideAt: ago(1), trialAt: ago(1) })).status, 401); // 교사만 정한다
    assert.equal((await t('PUT', `/api/teacher/groups/${key}/guide`, { guideAt: later(60), trialAt: later(30) })).status, 400); // 안내가 연습보다 늦을 수 없다
    assert.equal((await t('PUT', `/api/teacher/groups/${key}/guide`, { guideAt: later(30), trialAt: later(60), note: '입학식 날 3교시' })).status, 200);
    let g = (await pub('GET', `/api/public/schools/${slug}`)).data.guides;
    assert.equal(g.length, 1);
    assert.deepEqual([g[0].title, g[0].guideOpen, g[0].trialOpen, g[0].note], ['1학년 자유학기', false, false, '입학식 날 3교시']);
    assert.deepEqual(g[0].cohorts.map((c) => c.label), ['앞반 (1~2반)', '뒷반 (3~4반)']);
    assert.equal((await pub('GET', `/api/public/groups/${key}/guide`)).status, 403); // 시각 전에는 프로그램을 주지 않는다
    assert.equal((await pub('GET', `/api/public/groups/${key}/trial?cohort=0`)).status, 403);

    // 안내만 열림
    assert.equal((await t('PUT', `/api/teacher/groups/${key}/guide`, { guideAt: ago(1), trialAt: later(60) })).status, 200);
    g = (await pub('GET', `/api/public/schools/${slug}`)).data.guides[0];
    assert.deepEqual([g.guideOpen, g.trialOpen], [true, false]);
    const list = (await pub('GET', `/api/public/groups/${key}/guide`)).data;
    assert.deepEqual(list.cohorts[0].slots.map((x) => `${x.term}기 ${x.area} ${x.time}: ${x.programs.map((p) => p.name).join('·')}`),
      ['1기 주제선택 월5,6: 앞 가 1·앞 나 1', '1기 진로탐색 수5,6: 앞 진로 1', '2기 주제선택 월5,6: 앞 가 2', '2기 진로탐색 수5,6: 앞 진로 2']);
    assert.ok(list.cohorts[1].slots.every((x) => x.programs.every((p) => p.name.startsWith('뒤')))); // 뒷반에는 뒷반 것만
    assert.equal((await pub('GET', `/api/public/groups/${key}/trial?cohort=0`)).status, 403); // 연습은 아직

    // 연습도 열림
    assert.equal((await t('PUT', `/api/teacher/groups/${key}/guide`, { guideAt: ago(2), trialAt: ago(1) })).status, 200);
    const a = (await pub('GET', `/api/public/groups/${key}/trial?cohort=0`)).data, b = (await pub('GET', `/api/public/groups/${key}/trial?cohort=1`)).data;
    assert.equal(a.view.trial, '앞반 (1~2반)');
    assert.equal(a.view.slots.length, 4);
    assert.ok(a.view.slots.every((x) => x.status === 'open' && x.claim === null && x.programs.every((p) => p.left === p.capacity)));
    assert.ok(b.view.slots.every((x) => x.programs.every((p) => p.name.startsWith('뒤'))));
    assert.equal(a.portal, `/s/${slug}`);
    assert.equal((await pub('GET', `/api/public/groups/${key}/trial?cohort=2`)).status, 404);
    assert.equal((await pub('GET', `/api/public/groups/${key}/trial?cohort=x`)).status, 404);
  } finally { close(); }
});

test('연습은 서버에 아무것도 남기지 않고, 실제 접수를 시작하면 안내가 내려간다', async () => {
  const { app, session, close } = await setup();
  try {
    const t = session(), pub = session();
    const { key, slug } = await bundle(t);
    assert.equal((await t('PUT', `/api/teacher/groups/${key}/guide`, { guideAt: ago(2), trialAt: ago(1) })).status, 200);
    const before = app.db.get('SELECT COUNT(*) AS n FROM applications').n;
    await pub('GET', `/api/public/groups/${key}/trial?cohort=0`);
    assert.equal((await pub('POST', `/api/student/group/${key}/apply`, { requestId: 'trial-try-0001', picks: [] })).status, 401); // 연습 화면에서 실제 신청 길은 열리지 않는다
    assert.equal(app.db.get('SELECT COUNT(*) AS n FROM applications').n, before);
    assert.equal(app.db.get('SELECT COUNT(*) AS n FROM student_sessions').n + app.db.get('SELECT COUNT(*) AS n FROM portal_sessions').n, 0);

    // 묶음 설정을 다시 저장해도 안내 시각은 그대로
    assert.equal((await t('PUT', `/api/teacher/groups/${key}/setup`, { settings: { authMode: 'SCHOOL', deviceLock: false, openAt: null, deadlineAt: null, contact: '', notice: '' } })).status, 200);
    assert.equal((await pub('GET', `/api/public/schools/${slug}`)).data.guides.length, 1);

    // 실제 접수를 시작하면 안내·연습은 내려가고, 보통의 신청 줄이 나온다
    const rounds = (await t('GET', '/api/teacher/rounds')).data.rounds.filter((r) => r.groupKey === key);
    await t('POST', '/api/teacher/school/codes', { mode: 'missing' });
    for (const r of rounds) { const o = await t('POST', `/api/teacher/rounds/${r.id}/open`, {}); assert.equal(o.status, 200, JSON.stringify(o.data)); }
    assert.deepEqual((await pub('GET', `/api/public/schools/${slug}`)).data.guides, []);
    assert.equal((await pub('GET', `/api/public/groups/${key}/trial?cohort=0`)).status, 404);
    assert.equal((await pub('GET', `/api/public/groups/${key}/guide`)).status, 404);
  } finally { close(); }
});

test('자유학기를 쓰지 않는 사이트에서는 안내 주소가 없다', async () => {
  const { session, close } = await setup({ freeSemester: false });
  try {
    const pub = session();
    assert.equal((await pub('GET', '/api/public/groups/abcdefghijkl/guide')).status, 404);
    assert.equal((await pub('GET', '/api/public/groups/abcdefghijkl/trial?cohort=0')).status, 404);
  } finally { close(); }
});

test('선생님은 그날 화면을 미리 해 볼 수 있고, 학생과 다른 학교 선생님에게는 통하지 않는다', async () => {
  const { session, close } = await setup();
  try {
    const t = session(), pub = session(), other = session();
    const { key, slug } = await bundle(t);
    await bundle(other); // 다른 학교 선생님
    assert.equal((await t('PUT', `/api/teacher/groups/${key}/guide`, { guideAt: later(30), trialAt: later(60) })).status, 200);
    // 선생님: 단계마다 그날 화면
    const at = async (who, n) => (await who('GET', `/api/public/schools/${slug}?as=${n}`)).data;
    const s0 = await at(t, 0), s1 = await at(t, 1), s2 = await at(t, 2);
    assert.deepEqual([s0.as, s0.guides[0].guideOpen, s0.guides[0].trialOpen], [0, false, false]);
    assert.deepEqual([s1.as, s1.guides[0].guideOpen, s1.guides[0].trialOpen], [1, true, false]);
    assert.deepEqual([s2.as, s2.guides[0].guideOpen, s2.guides[0].trialOpen], [2, true, true]);
    assert.equal((await t('GET', `/api/public/groups/${key}/guide?as=1`)).status, 200);
    assert.equal((await t('GET', `/api/public/groups/${key}/trial?cohort=0&as=1`)).status, 403); // 안내 단계에서는 연습이 아직 닫혀 있다
    const tr = await t('GET', `/api/public/groups/${key}/trial?cohort=1&as=2`);
    assert.equal(tr.status, 200);
    assert.ok(tr.data.portal.endsWith('?as=2')); // 연습을 끝내면 같은 미리보기로 돌아간다
    assert.equal((await t('GET', `/api/public/groups/${key}/guide`)).status, 403); // ?as 가 없으면 선생님도 실제 시각대로
    // 학생(로그인 없음)과 다른 학교 선생님: ?as 를 붙여도 그대로 닫혀 있다
    for (const who of [pub, other]) {
      const s = await at(who, 2);
      assert.equal(s.as, undefined);
      assert.deepEqual([s.guides[0].guideOpen, s.guides[0].trialOpen], [false, false]);
      assert.equal((await who('GET', `/api/public/groups/${key}/guide?as=2`)).status, 403);
      assert.equal((await who('GET', `/api/public/groups/${key}/trial?cohort=0&as=2`)).status, 403);
    }
    assert.equal((await at(t, 9)).as, undefined); // 정해진 값만 받는다
  } finally { close(); }
});
