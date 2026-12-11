'use strict';
/* 이름 저장 잠금(CODE_ONLY): 학교 밖 서버에 올렸을 때 학생 이름이 서버에 들어갈 길을 모두 막는다.
   자동 삭제(AUTO_DELETE_DAYS): 결과를 발표하고 정한 날수가 지난 모집은 서버에서 지운다. */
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
      return { status: res.status, data: await res.json() };
    };
  };
  const t = session();
  await t('POST', '/api/teacher/signup', { schoolName: '가상중학교', name: '교사', loginId: 'lockteacher', password: 'virtual-pass-2026' });
  return { app, t, session, close: () => { app.server.closeAllConnections(); app.server.close(); } };
}
const CSV = '학년,반,번호,이름\n1,1,1,김하늘\n1,1,2,이바다';

test('이름 저장 잠금: 이름이 든 명단·학교 명단·다른 입장 방법·묶음을 모두 거절하고, 코드만 모집은 된다', async () => {
  const { app, t, close } = await setup({ codeOnly: true });
  try {
    assert.equal((await t('GET', '/api/teacher/me')).data.teacher.codeOnly, true);
    const { data: { id } } = await t('POST', '/api/teacher/rounds', { title: '동아리', year: 2026 });
    const R = `/api/teacher/rounds/${id}`;
    assert.equal((await t('GET', R)).data.round.authMode, 'ANON'); // 새 모집은 처음부터 코드만
    for (const [m, p, b] of [
      ['PUT', `${R}/roster`, { csv: CSV }],
      ['PUT', '/api/teacher/school/roster', { csv: CSV }],
      ['PUT', `${R}/auth`, { authMode: 'NAME' }],
      ['PUT', `${R}/auth`, { authMode: 'CODE' }],
      ['PUT', `${R}/auth`, { authMode: 'OPEN' }],
      ['POST', '/api/teacher/groups', { title: '자유학기', year: 2026, terms: 2 }],
      ['PUT', `${R}/bundle`, { csv: CSV }],
    ]) {
      const res = await t(m, p, b);
      assert.ok(res.status === 400 || res.status === 404, `${m} ${p} → ${res.status}`);
    }
    assert.equal(app.db.get('SELECT COUNT(*) AS n FROM students').n, 0);
    assert.equal(app.db.get('SELECT COUNT(*) AS n FROM school_students').n, 0);
    // 코드만 방식은 그대로 된다
    assert.equal((await t('PUT', `${R}/auth`, { authMode: 'ANON', count: 3 })).status, 200);
    const names = app.db.all('SELECT name, grade, class FROM students');
    assert.equal(names.length, 3);
    assert.ok(names.every((s) => s.name === '' && s.grade === 0 && s.class === 0));
    assert.equal(JSON.stringify(app.db.all('SELECT * FROM students')).includes('김하늘'), false);
  } finally { close(); }
});

test('잠금을 켜지 않은 서버는 예전처럼 이름이 든 명단을 받는다', async () => {
  const { t, close } = await setup({});
  try {
    const { data: { id } } = await t('POST', '/api/teacher/rounds', { title: '동아리', year: 2026 });
    assert.equal((await t('PUT', `/api/teacher/rounds/${id}/roster`, { csv: CSV })).status, 200);
    assert.equal((await t('GET', '/api/teacher/me')).data.teacher.codeOnly, false);
  } finally { close(); }
});

test('자동 삭제: 결과 발표 후 정한 날수가 지난 모집만 지워지고, 발표 전·기한 전 모집은 남는다', async () => {
  let clock = new Date('2026-03-02T00:00:00Z');
  const { app, t, session, close } = await setup({ codeOnly: true, autoDeleteDays: 30, now: () => clock });
  try {
    const make = async (title) => {
      const { data: { id } } = await t('POST', '/api/teacher/rounds', { title, year: 2026 });
      const R = `/api/teacher/rounds/${id}`;
      await t('PUT', `${R}/auth`, { authMode: 'ANON', count: 2 });
      await t('PUT', `${R}/programs`, { programs: [{ name: '축구', target: 1 }, { name: '탁구', target: 1 }] });
      const { data: { codes } } = await t('POST', `${R}/codes`, { mode: 'missing' });
      await t('POST', `${R}/open`, {});
      const d = (await t('GET', R)).data, slug = d.joinUrl.split('/r/')[1];
      for (let i = 0; i < 2; i++) { const s = session(); await s('POST', '/api/student/login', { slug, code: codes[i].code }); await s('POST', '/api/student/application', { prefs: [d.programs[i].id, null, null], requestId: `auto-del-${id}-${i}-aaaa`, baseVersion: 0 }); }
      return { id, R };
    };
    const a = await make('발표한 모집'), b = await make('아직 접수 중');
    await t('POST', `${a.R}/close`, {});
    assert.equal((await t('POST', `${a.R}/allocate`, {})).status, 200);
    const run = (await t('GET', a.R)).data.run;
    assert.equal((await t('POST', `${a.R}/publish`, { runId: run.id })).status, 200);

    clock = new Date('2026-03-31T00:00:00Z'); // 29일 뒤: 아직
    assert.equal(app.purgeOld(true), 0);
    const relogin = () => t('POST', '/api/teacher/login', { loginId: 'lockteacher', password: 'virtual-pass-2026' }); // 시계를 돌려 로그인이 끝났으므로
    await relogin();
    assert.equal((await t('GET', a.R)).status, 200);
    clock = new Date('2026-04-02T00:00:00Z'); // 31일 뒤: 지운다
    assert.equal(app.purgeOld(true), 1);
    assert.equal((await relogin()).status, 200);
    assert.equal((await t('GET', a.R)).status, 404);
    assert.equal((await t('GET', b.R)).status, 200); // 발표하지 않은 모집은 남는다
    assert.equal(app.db.get('SELECT COUNT(*) AS n FROM students WHERE round_id = ?', a.id).n, 0);
    assert.equal(app.db.get('SELECT COUNT(*) AS n FROM applications WHERE round_id = ?', a.id).n, 0);
    assert.equal(app.db.get("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'ROUND_AUTO_DELETED'").n, 1);
  } finally { close(); }
});

test('자동 삭제를 모집마다 켜고 끈다: 끈 모집은 남고, 서버에 날수를 정하지 않아도 켠 모집은 30일 뒤 지워진다', async () => {
  let clock = new Date('2026-03-02T00:00:00Z');
  const { app, t, session, close } = await setup({ now: () => clock });
  try {
    const make = async (title) => {
      const { data: { id } } = await t('POST', '/api/teacher/rounds', { title, year: 2026 });
      const R = `/api/teacher/rounds/${id}`;
      await t('PUT', `${R}/auth`, { authMode: 'ANON', count: 2 });
      await t('PUT', `${R}/programs`, { programs: [{ name: '축구', target: 1 }, { name: '탁구', target: 1 }] });
      const { data: { codes } } = await t('POST', `${R}/codes`, { mode: 'missing' });
      await t('POST', `${R}/open`, {});
      const d = (await t('GET', R)).data, slug = d.joinUrl.split('/r/')[1];
      for (let i = 0; i < 2; i++) { const s = session(); await s('POST', '/api/student/login', { slug, code: codes[i].code }); await s('POST', '/api/student/application', { prefs: [d.programs[i].id, null, null], requestId: `each-del-${id}-${i}-aaaa`, baseVersion: 0 }); }
      await t('POST', `${R}/close`, {});
      await t('POST', `${R}/allocate`, {});
      assert.equal((await t('POST', `${R}/publish`, { runId: (await t('GET', R)).data.run.id })).status, 200);
      return { id, R };
    };
    const on = await make('켠 모집'), off = await make('끈 모집'), dflt = await make('그대로 둔 모집');
    // 서버에 날수를 정하지 않았으면 기본은 꺼짐, 날수는 30일
    const before = (await t('GET', on.R)).data.round;
    assert.equal(before.autoDelete, false);
    assert.equal(before.autoDeleteDays, 30);
    assert.equal((await t('PUT', `${on.R}/auto-delete`, { on: 'yes' })).status, 400);
    assert.equal((await t('PUT', `${on.R}/auto-delete`, { on: true })).status, 200);
    assert.equal((await t('PUT', `${off.R}/auto-delete`, { on: true })).status, 200);
    assert.equal((await t('PUT', `${off.R}/auto-delete`, { on: false })).status, 200);
    assert.equal((await t('GET', on.R)).data.round.autoDelete, true);
    // 다른 학교 선생님은 바꿀 수 없다
    const other = session();
    await other('POST', '/api/teacher/signup', { schoolName: '다른가상중', name: '남', loginId: 'otherteacher', password: 'virtual-pass-2026' });
    assert.equal((await other('PUT', `${on.R}/auto-delete`, { on: false })).status, 404);
    assert.equal((await session()('PUT', `${on.R}/auto-delete`, { on: false })).status, 401);

    clock = new Date('2026-04-02T00:00:00Z'); // 31일 뒤
    assert.equal(app.purgeOld(true), 1);
    const ids = app.db.all('SELECT id FROM rounds').map((r) => r.id);
    assert.deepEqual(ids.sort(), [off.id, dflt.id].sort());
    assert.equal(app.db.get("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'ROUND_AUTO_DELETE_SET'").n, 3);
  } finally { close(); }
});

test('자동 삭제 날수를 모집마다 고른다(7·14·30·60·90·180일): 7일을 고른 모집은 8일 뒤 지워지고, 고르지 않은 모집은 30일', async () => {
  let clock = new Date('2026-03-02T00:00:00Z');
  const { app, t, session, close } = await setup({ now: () => clock });
  try {
    const make = async (title) => {
      const { data: { id } } = await t('POST', '/api/teacher/rounds', { title, year: 2026 });
      const R = `/api/teacher/rounds/${id}`;
      await t('PUT', `${R}/auth`, { authMode: 'ANON', count: 1 });
      await t('PUT', `${R}/programs`, { programs: [{ name: '축구', target: 1 }] });
      const { data: { codes } } = await t('POST', `${R}/codes`, { mode: 'missing' });
      await t('POST', `${R}/open`, {});
      const d = (await t('GET', R)).data, slug = d.joinUrl.split('/r/')[1];
      const s = session(); await s('POST', '/api/student/login', { slug, code: codes[0].code }); await s('POST', '/api/student/application', { prefs: [d.programs[0].id, null, null], requestId: `days-del-${id}-aaaaaaaa`, baseVersion: 0 });
      await t('POST', `${R}/close`, {}); await t('POST', `${R}/allocate`, {});
      assert.equal((await t('POST', `${R}/publish`, { runId: (await t('GET', R)).data.run.id })).status, 200);
      return { id, R };
    };
    const week = await make('일주일'), month = await make('한 달');
    for (const bad of [0, 5, 31, 365, '7', -7]) assert.equal((await t('PUT', `${week.R}/auto-delete`, { on: true, days: bad })).status, 400, String(bad));
    assert.equal((await t('PUT', `${week.R}/auto-delete`, { on: true, days: 7 })).status, 200);
    assert.equal((await t('PUT', `${month.R}/auto-delete`, { on: true })).status, 200);
    const w = (await t('GET', week.R)).data.round;
    assert.equal(w.autoDeleteDays, 7);
    assert.deepEqual(w.deleteDayChoices, [7, 14, 30, 60, 90, 180]);
    assert.equal((await t('GET', month.R)).data.round.autoDeleteDays, 30);
    clock = new Date('2026-03-08T00:00:00Z'); // 6일 뒤
    assert.equal(app.purgeOld(true), 0);
    clock = new Date('2026-03-10T00:00:00Z'); // 8일 뒤: 일주일 모집만
    assert.equal(app.purgeOld(true), 1);
    assert.deepEqual(app.db.all('SELECT id FROM rounds').map((r) => r.id), [month.id]);
    clock = new Date('2026-04-02T00:00:00Z'); // 31일 뒤
    assert.equal(app.purgeOld(true), 1);
  } finally { close(); }
});

test('서버에 자동 삭제 날수를 정해 두면 기본은 켜짐이고, 끈 모집만 남는다', async () => {
  const { app, t, close } = await setup({ codeOnly: true, autoDeleteDays: 30 });
  try {
    const { data: { id } } = await t('POST', '/api/teacher/rounds', { title: '동아리', year: 2026 });
    const R = `/api/teacher/rounds/${id}`;
    assert.equal((await t('GET', R)).data.round.autoDelete, true);
    assert.equal((await t('PUT', `${R}/auto-delete`, { on: false })).status, 200);
    assert.equal((await t('GET', R)).data.round.autoDelete, false);
    assert.equal(app.db.get('SELECT auto_delete FROM rounds WHERE id = ?', id).auto_delete, 0);
  } finally { close(); }
});
