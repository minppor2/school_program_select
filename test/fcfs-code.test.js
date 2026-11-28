'use strict';
/* 선착순에서도 개인 신청코드로 들어온다(친구 학번+이름만으로는 못 들어온다) */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/server');

test('선착순·1~3지망 모집에서 개인 신청코드로만 들어오고, 자유학기 묶음은 여전히 막는다', async () => {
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
    await t('POST', '/api/teacher/signup', { schoolName: '가상중', name: '김교사', loginId: 'fcfscode', password: 'fcfs-code-pw-1' });
    for (const mode of ['FCFS', 'RANKED']) {
      const { id } = (await t('POST', '/api/teacher/rounds', { title: '선착순 ' + mode, year: 2026 })).data;
      const R = `/api/teacher/rounds/${id}`;
      await t('PUT', `${R}/bundle`, { csv: '학년,반,번호,이름\n1,1,1,김하늘\n1,1,2,이지호', programs: [{ name: '축구', target: 1 }, { name: '탁구', target: 1 }] });
      // 선착순으로 바꾸면 기본은 학번+이름, 그 뒤 개인 신청코드를 고를 수 있다
      assert.equal((await t('PUT', `${R}/mode`, { mode })).status, 200);
      let d = (await t('GET', R)).data;
      assert.equal(d.round.authMode, 'NAME');
      assert.equal((await t('PUT', `${R}/auth`, { authMode: 'CODE', deviceLock: true })).status, 200);
      const codes = (await t('POST', `${R}/codes`, { mode: 'missing' })).data.codes;
      assert.equal(codes.length, 2);
      await t('POST', `${R}/open`, {});
      d = (await t('GET', R)).data;
      const slug = d.joinUrl.split('/r/')[1];
      const key = d.round.groupKey;
      const me = codes.find((c) => c.number === 1);

      // 학번+이름만으로는 못 들어온다, 다른 학생의 코드로도 못 들어온다
      const prank = client();
      assert.equal((await prank('POST', '/api/student/login', { slug, grade: 1, class: 1, number: 1, name: '김하늘' })).status, 401);
      assert.equal((await prank('POST', '/api/student/login', { slug, grade: 1, class: 1, number: 1, code: codes.find((c) => c.number === 2).code })).status, 401);
      // 본인 코드로 들어와 자리를 잡는다
      const s = client();
      assert.equal((await s('POST', '/api/student/login', { slug, grade: 1, class: 1, number: 1, code: me.code.toLowerCase() })).status, 200);
      const pid = d.programs[0].id;
      const r = mode === 'FCFS'
        ? await s('POST', `/api/student/group/${key}/apply`, { picks: [{ slug, programId: pid }], requestId: 'codefcfs01' })
        : await s('POST', `/api/student/group/${key}/apply-ranked`, { slug, prefs: [pid], requestId: 'coderank01' });
      assert.equal(r.status, 200);
      assert.equal(mode === 'FCFS' ? r.data.outcomes[0].ok : r.data.ok, true);
    }
    // 자유학기 묶음(시간대 여러 개)은 아직 개인 신청코드를 쓰지 않는다
    const g = (await t('POST', '/api/teacher/groups', { title: '자유학기', year: 2026, terms: 1 })).data;
    if (g && g.key) {
      const gd = (await t('GET', `/api/teacher/groups/${g.key}`)).data;
      const rid = gd && gd.rounds && gd.rounds[0] && gd.rounds[0].id;
      if (rid) assert.equal((await t('PUT', `/api/teacher/rounds/${rid}/auth`, { authMode: 'CODE' })).status, 400);
    }
  } finally {
    app.server.closeAllConnections();
    app.server.close();
  }
});
