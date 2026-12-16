'use strict';
/* 필수 지망: 2지망·3지망까지 꼭 고르게 할 수 있다(희망 조사 · 추첨, 선착순 · 1~3지망).
   선생님 화면 자료에는 학생이 몇 지망에 무엇을 냈는지가 들어 있다(선착순 · 1~3지망은 적어 낸 순서까지). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/server');

async function boot() {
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
  return { app, client, stop: () => { app.server.closeAllConnections(); app.server.close(); } };
}
const NAMES = ['김하늘', '이지호', '박서연', '최민준'];
const ROSTER = '학년,반,번호,이름\n' + NAMES.map((n, i) => `1,1,${i + 1},${n}`).join('\n');
let seq = 0;
const rid = () => `minp-test-${String(++seq).padStart(4, '0')}`;

test('희망 조사 · 추첨: 2지망·3지망 필수를 켜면 학생은 그만큼 골라야 하고, 선생님은 몇 지망에 무엇을 냈는지 본다', async () => {
  const { client, stop } = await boot();
  try {
    const t = client();
    await t('POST', '/api/teacher/signup', { schoolName: '가상중', name: '김교사', loginId: 'minp1', password: 'password-1234' });
    const { id } = (await t('POST', '/api/teacher/rounds', { title: '동아리', year: 2026 })).data;
    const R = `/api/teacher/rounds/${id}`;
    await t('PUT', `${R}/bundle`, { csv: ROSTER, programs: [{ name: '축구', target: 1 }, { name: '탁구', target: 1 }, { name: '밴드', target: 1 }, { name: '코딩', target: 1 }] });
    await t('PUT', `${R}/auth`, { authMode: 'NAME' });
    let d = (await t('GET', R)).data;
    assert.equal(d.round.minPrefs, 1); // 처음은 1지망만 필수
    assert.equal((await t('PUT', `${R}/min-prefs`, { count: 4 })).status, 400);
    assert.equal((await t('PUT', `${R}/min-prefs`, { count: 0 })).status, 400);
    assert.equal((await t('PUT', `${R}/min-prefs`, { count: 2 })).status, 200);
    assert.equal((await t('GET', R)).data.round.minPrefs, 2);
    // 1지망만 받기로 바꾸면 필수도 1로 돌아가고, 2지망 필수는 켤 수 없다
    await t('PUT', `${R}/max-prefs`, { count: 1 });
    assert.equal((await t('GET', R)).data.round.minPrefs, 1);
    assert.equal((await t('PUT', `${R}/min-prefs`, { count: 2 })).status, 400);
    await t('PUT', `${R}/max-prefs`, { count: 3 });
    assert.equal((await t('PUT', `${R}/min-prefs`, { count: 3 })).status, 200);
    assert.equal((await client()('PUT', `${R}/min-prefs`, { count: 1 })).status, 401); // 로그인하지 않으면 못 바꾼다
    assert.equal((await t('POST', `${R}/open`, {})).status, 200);
    assert.equal((await t('PUT', `${R}/min-prefs`, { count: 1 })).status, 409); // 접수를 시작한 뒤에는 못 바꾼다

    d = (await t('GET', R)).data;
    const slug = d.joinUrl.split('/r/')[1];
    const pid = (name) => d.programs.find((p) => p.name === name).id;
    const enter = async (n) => { const s = client(); assert.equal((await s('POST', '/api/student/login', { slug, grade: 1, class: 1, number: n, name: NAMES[n - 1] })).status, 200); return s; };
    const s1 = await enter(1);
    assert.equal((await s1('GET', '/api/student/me')).data.minPrefs, 3);
    const send = (s, names, v = 0) => s('POST', '/api/student/application', { prefs: names.map(pid), requestId: rid(), baseVersion: v });
    let res = await send(s1, ['축구']);
    assert.equal(res.status, 400);
    assert.equal(res.data.error.code, 'PREF_REQUIRED');
    assert.match(res.data.error.message, /3지망까지 반드시/);
    assert.equal((await send(s1, ['축구', '탁구'])).data.error.code, 'PREF_REQUIRED');
    assert.equal((await send(s1, ['축구', '탁구', '밴드'])).status, 200);
    // 선생님의 대신 입력은 적게 넣을 수 있다
    const st2 = d.students.find((x) => x.number === 2);
    assert.equal((await t('POST', `${R}/students/${st2.id}/application`, { kind: 'SUBMITTED', prefs: [pid('코딩')], note: '', requestId: rid(), baseVersion: 0 })).status, 200);
    // 선생님 화면 자료: 낸 순서 그대로
    d = (await t('GET', R)).data;
    assert.deepEqual(d.students.find((x) => x.number === 1).app.prefs, [pid('축구'), pid('탁구'), pid('밴드')]);
    assert.deepEqual(d.students.find((x) => x.number === 2).app.prefs, [pid('코딩')]);
  } finally { stop(); }
});

test('프로그램이 필수 지망 수보다 적으면 있는 만큼만 고르면 된다', async () => {
  const { client, stop } = await boot();
  try {
    const t = client();
    await t('POST', '/api/teacher/signup', { schoolName: '가상중', name: '김교사', loginId: 'minp2', password: 'password-1234' });
    const { id } = (await t('POST', '/api/teacher/rounds', { title: '동아리', year: 2026 })).data;
    const R = `/api/teacher/rounds/${id}`;
    await t('PUT', `${R}/bundle`, { csv: ROSTER, programs: [{ name: '축구', target: 2 }, { name: '탁구', target: 2 }] });
    await t('PUT', `${R}/auth`, { authMode: 'NAME' });
    await t('PUT', `${R}/min-prefs`, { count: 3 });
    await t('POST', `${R}/open`, {});
    const d = (await t('GET', R)).data;
    const slug = d.joinUrl.split('/r/')[1];
    const s = client();
    await s('POST', '/api/student/login', { slug, grade: 1, class: 1, number: 1, name: NAMES[0] });
    assert.equal((await s('GET', '/api/student/me')).data.minPrefs, 2);
    const ids = d.programs.map((p) => p.id);
    assert.equal((await s('POST', '/api/student/application', { prefs: [ids[0]], requestId: rid(), baseVersion: 0 })).data.error.code, 'PREF_REQUIRED');
    assert.equal((await s('POST', '/api/student/application', { prefs: ids, requestId: rid(), baseVersion: 0 })).status, 200);
  } finally { stop(); }
});

test('선착순 · 1~3지망: 필수 지망을 지키고, 학생이 적어 낸 1·2·3지망이 선생님 화면 자료에 남는다', async () => {
  const { client, stop } = await boot();
  try {
    const t = client();
    await t('POST', '/api/teacher/signup', { schoolName: '가상중', name: '김교사', loginId: 'minp3', password: 'password-1234' });
    const { id } = (await t('POST', '/api/teacher/rounds', { title: '방과후', year: 2026 })).data;
    const R = `/api/teacher/rounds/${id}`;
    await t('PUT', `${R}/bundle`, { csv: ROSTER, programs: [{ name: '축구', target: 1 }, { name: '탁구', target: 1 }, { name: '줄넘기', target: 2 }, { name: '코딩', target: 1 }] });
    await t('PUT', `${R}/mode`, { mode: 'FCFS' });
    assert.equal((await t('PUT', `${R}/min-prefs`, { count: 2 })).status, 400); // 하나 누르기 선착순에는 없다
    await t('PUT', `${R}/mode`, { mode: 'RANKED' });
    assert.equal((await t('PUT', `${R}/min-prefs`, { count: 2 })).status, 200);
    await t('POST', `${R}/open`, {});
    let d = (await t('GET', R)).data;
    assert.equal(d.round.minPrefs, 2);
    const slug = d.joinUrl.split('/r/')[1];
    const key = (await client()('GET', `/api/public/rounds/${slug}`)).data.round.groupKey;
    const pid = (name) => d.programs.find((p) => p.name === name).id;
    const enter = async (n) => { const s = client(); await s('POST', '/api/student/login', { slug, grade: 1, class: 1, number: n, name: NAMES[n - 1] }); return s; };
    const send = (s, names) => s('POST', `/api/student/group/${key}/apply-ranked`, { requestId: rid(), slug, prefs: names.map(pid) });
    const s1 = await enter(1), s2 = await enter(2);
    assert.equal((await s1('GET', `/api/student/group/${key}`)).data.minPrefs, 2);
    let res = await send(s1, ['축구']);
    assert.equal(res.status, 400);
    assert.equal(res.data.error.code, 'PREF_REQUIRED');
    assert.equal((await send(s1, ['축구', '탁구'])).data.rank, 1);
    res = await send(s2, ['축구', '줄넘기', '코딩']); // 1지망은 찼으므로 2지망으로
    assert.equal(res.data.rank, 2);
    d = (await t('GET', R)).data;
    const a1 = d.students.find((x) => x.number === 1).app, a2 = d.students.find((x) => x.number === 2).app;
    assert.deepEqual(a1.prefs, [pid('축구')]);
    assert.deepEqual(a1.wish, [pid('축구'), pid('탁구')]);
    assert.deepEqual(a2.prefs, [pid('줄넘기')]);
    assert.deepEqual(a2.wish, [pid('축구'), pid('줄넘기'), pid('코딩')]);
    // 선생님이 고쳐 넣으면 학생이 적어 낸 지망은 지워진다(더는 맞지 않으므로)
    const st2 = d.students.find((x) => x.number === 2);
    assert.equal((await t('POST', `${R}/students/${st2.id}/application`, { kind: 'SUBMITTED', prefs: [pid('코딩')], note: '', requestId: rid(), baseVersion: a2.version })).status, 200);
    assert.equal((await t('GET', R)).data.students.find((x) => x.number === 2).app.wish, null);
    // 학생에게는 적어 낸 지망을 돌려주지 않는다(자기 자리만)
    assert.equal(JSON.stringify((await s1('GET', `/api/student/group/${key}`)).data).includes('wish'), false);
  } finally { stop(); }
});
