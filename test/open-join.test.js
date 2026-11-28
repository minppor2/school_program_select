'use strict';
/* 누구나 체험: 명단 없이, 들어오면서 학번·이름을 정하면 명단에 더해진다(선착순 티켓팅처럼) */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/server');

test('누구나 체험: 들어오면 명단이 생기고, 자리 수만큼 차면 마감, 같은 번호는 다른 이름으로 못 쓴다', async () => {
  const app = createApp({ dbPath: ':memory:' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const client = () => {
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
  try {
    const t = client();
    await t('POST', '/api/teacher/signup', { schoolName: '가상중', name: '김교사', loginId: 'openjoin', password: 'open-join-pw-1' });
    // 희망 조사 모집에서는 고를 수 없다
    const lot = (await t('POST', '/api/teacher/rounds', { title: '희망 조사', year: 2026 })).data.id;
    assert.equal((await t('PUT', `/api/teacher/rounds/${lot}/auth`, { authMode: 'OPEN' })).status, 400);

    const { id } = (await t('POST', '/api/teacher/rounds', { title: '연수 체험', year: 2026 })).data;
    const R = `/api/teacher/rounds/${id}`;
    await t('PUT', `${R}/programs`, { programs: [{ name: '축구', target: 2 }, { name: '탁구', target: 2 }] });
    await t('PUT', `${R}/mode`, { mode: 'FCFS' });
    assert.equal((await t('PUT', `${R}/auth`, { authMode: 'OPEN' })).status, 200);
    let d = (await t('GET', R)).data;
    const slug = d.joinUrl.split('/r/')[1];
    const key = d.round.groupKey;
    // 시작 전에는 들어올 수 없다
    assert.equal((await client()('POST', '/api/student/login', { slug, grade: 1, class: 1, number: 1, name: '하늘' })).data.error.code, 'NOT_OPEN');
    // 명단 없이 접수를 시작할 수 있다
    assert.equal((await t('POST', `${R}/open`, {})).status, 200);

    const a = client();
    assert.equal((await a('POST', '/api/student/login', { slug, grade: 1, class: 1, number: 1, name: ' 하늘 ' })).status, 200);
    // 같은 번호를 다른 이름으로는 못 쓴다, 같은 이름이면 다시 들어온다
    const b = client();
    const taken = await b('POST', '/api/student/login', { slug, grade: 1, class: 1, number: 1, name: '바다' });
    assert.deepEqual([taken.status, taken.data.error.code], [401, 'TAKEN']);
    assert.equal((await client()('POST', '/api/student/login', { slug, grade: 1, class: 1, number: 1, name: '하늘' })).status, 200);
    // 잘못된 값
    assert.equal((await client()('POST', '/api/student/login', { slug, grade: 0, class: 1, number: 2, name: '구름' })).status, 400);
    assert.equal((await client()('POST', '/api/student/login', { slug, grade: 1, class: 1, number: 2, name: 'x'.repeat(21) })).status, 400);
    assert.equal((await client()('POST', '/api/student/login', { slug, grade: 1, class: 1, number: 2, name: '   ' })).status, 400);
    // 들어와서 바로 신청한다
    const pid = d.programs[0].id;
    const r = await a('POST', `/api/student/group/${key}/apply`, { picks: [{ slug, programId: pid }], requestId: 'openjoin01' });
    assert.equal(r.data.outcomes[0].ok, true);
    // 자리 수(4)만큼 차면 더 못 들어온다
    for (const [n, name] of [[2, '바다'], [3, '구름'], [4, '별']]) assert.equal((await client()('POST', '/api/student/login', { slug, grade: 1, class: 2, number: n, name })).status, 200);
    assert.equal((await client()('POST', '/api/student/login', { slug, grade: 1, class: 3, number: 1, name: '늦음' })).data.error.code, 'FULL');
    d = (await t('GET', R)).data;
    assert.deepEqual(d.students.map((s) => s.name).sort(), ['구름', '바다', '별', '하늘']);
    // 마감하고 배정하면 신청하지 않은 사람도 남은 자리로
    await t('POST', `${R}/close`, {});
    const al = await t('POST', `/api/teacher/groups/${key}/allocate`, {});
    assert.equal(al.status, 200, JSON.stringify(al.data));
    // 희망 조사로 되돌리면 학번+이름으로 바뀐다(준비 단계에서만 바꿀 수 있으므로 새 모집으로 확인)
    const id2 = (await t('POST', '/api/teacher/rounds', { title: '되돌리기', year: 2026 })).data.id;
    await t('PUT', `/api/teacher/rounds/${id2}/mode`, { mode: 'FCFS' });
    await t('PUT', `/api/teacher/rounds/${id2}/auth`, { authMode: 'OPEN' });
    await t('PUT', `/api/teacher/rounds/${id2}/mode`, { mode: 'LOTTERY' });
    assert.equal((await t('GET', `/api/teacher/rounds/${id2}`)).data.round.authMode, 'NAME');
  } finally {
    app.server.closeAllConnections();
    app.server.close();
  }
});

test('누구나 체험: 한 기기(IP)가 만들 수 있는 가짜 학생 수가 제한된다(대량 생성 차단)', async () => {
  process.env.OPEN_JOIN_PER_IP = '5';
  const app = createApp({ dbPath: ':memory:' });
  delete process.env.OPEN_JOIN_PER_IP;
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    let cookie = ''; const set = res.headers.getSetCookie(); if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, cookie };
  };
  const t = (() => { let ck = ''; return async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', Cookie: ck }, body: b ? JSON.stringify(b) : undefined }); const s = r.headers.getSetCookie(); if (s.length) ck = s.map((c) => c.split(';')[0]).join('; '); const x = await r.text(); let d; try { d = JSON.parse(x); } catch { d = x; } return { status: r.status, data: d }; }; })();
  try {
    await t('POST', '/api/teacher/signup', { schoolName: '가상중', name: '김교사', loginId: 'floodcap', password: 'flood-cap-pw-1' });
    const { id } = (await t('POST', '/api/teacher/rounds', { title: '체험', year: 2026 })).data;
    const R = `/api/teacher/rounds/${id}`;
    await t('PUT', `${R}/programs`, { programs: [{ name: '축구', target: 50 }] });
    await t('PUT', `${R}/mode`, { mode: 'FCFS' });
    await t('PUT', `${R}/auth`, { authMode: 'OPEN' });
    await t('POST', `${R}/open`, {});
    const slug = (await t('GET', R)).data.joinUrl.split('/r/')[1];
    let made = 0;
    for (let i = 0; i < 12; i++) if ((await call('POST', '/api/student/login', { slug, grade: 3, class: 1, number: i + 1, name: '봇' + i })).status === 200) made++;
    assert.equal(made, 5, '한 기기에서 상한(5명)까지만 만들어진다');
    assert.equal((await call('POST', '/api/student/login', { slug, grade: 3, class: 2, number: 1, name: '봇끝' })).status, 429);
    // 교사 작업 기록에 자가 등록(SELF_JOIN)이 남아 수상한 몰림을 알아볼 수 있다
    assert.ok(app.db.get("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'SELF_JOIN'").n >= 5);
  } finally {
    app.server.closeAllConnections();
    app.server.close();
  }
});
