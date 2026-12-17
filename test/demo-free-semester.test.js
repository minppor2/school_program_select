'use strict';
/* 자유학기 체험: 가상 학교에 접수가 열린 자유학기 묶음을 만들고, QR로 들어오는 사람마다 다른 학번을 받아 신청한다 */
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
      const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') }, body: body ? JSON.stringify(body) : undefined });
      for (const c of res.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); jar.set(k, v); }
      const text = await res.text();
      let data; try { data = JSON.parse(text); } catch { data = text; }
      return { status: res.status, data };
    };
  };
  return { session, close: () => { app.server.closeAllConnections(); app.server.close(); } };
}

test('자유학기 체험: 열린 묶음 하나, 가상 학생 일부 신청, 손님마다 다른 학번, 배정까지 겹치지 않는다', async () => {
  const { session, close } = await setup();
  try {
    const t = session();
    assert.equal((await t('GET', '/api/teacher/me')).data.demoFree, true);
    const key = (await t('POST', '/api/demo/start', { kind: 'free' })).data.group;
    assert.ok(key);
    const me = (await t('GET', '/api/teacher/me')).data.teacher;
    assert.deepEqual([me.demo, me.demoGroup], [true, key]);
    const g = (await t('GET', `/api/teacher/groups/${key}`)).data;
    assert.equal(g.rounds.length, 12);
    assert.ok(g.rounds.every((r) => r.status === 'OPEN' && r.students === 96));
    const info = (await session()('GET', `/api/public/groups/${key}`)).data;
    assert.equal(info.trialClaim, true);

    const seen = new Set(), cohorts = new Set(), guests = [];
    for (let i = 0; i < 10; i++) {
      const s = session();
      const got = await s('POST', '/api/student/portal/trial-claim', { slug: info.schoolSlug });
      assert.equal(got.status, 200);
      seen.add(`${got.data.class}-${got.data.number}`); cohorts.add(got.data.class <= 4 ? 'A' : 'B');
      assert.equal((await s('POST', '/api/student/enter', { slug: info.loginSlug })).status, 200);
      const v = (await s('GET', `/api/student/group/${key}`)).data;
      assert.equal(v.slots.length, 6);
      assert.ok(v.slots.every((x) => x.claim === null)); // 가상 학생의 번호는 나가지 않는다
      assert.ok(v.slots.some((x) => x.programs.some((p) => p.left < p.capacity)));
      guests.push({ s, v });
    }
    assert.equal(seen.size, 10);
    assert.deepEqual([...cohorts].sort(), ['A', 'B']); // 앞반·뒷반이 골고루

    const { s, v } = guests[0];
    const p = v.slots[0].programs.find((x) => x.left > 0);
    const r = await s('POST', `/api/student/group/${key}/apply`, { requestId: 'demo-free-test-01', picks: [{ slug: v.slots[0].slug, programId: p.id }] });
    assert.equal(r.data.outcomes[0].ok, true);

    const total = async () => (await s('GET', `/api/student/group/${key}`)).data.slots.flatMap((x) => x.programs).reduce((n, x) => n + x.left, 0);
    const before = await total();
    assert.equal((await t('POST', '/api/demo/crowd', {})).data.count, 24);
    assert.ok((await total()) < before);
    let n = 0; for (let i = 0; i < 8; i++) n += (await t('POST', '/api/demo/crowd', {})).data.count; // 다 떨어질 때까지 눌러도 손님 자리는 남는다
    assert.ok(n > 0);
    const late = session();
    assert.equal((await late('POST', '/api/student/portal/trial-claim', { slug: info.schoolSlug })).status, 200);
    for (const x of g.rounds) assert.equal((await t('POST', `/api/teacher/rounds/${x.id}/close`, {})).status, 200);
    assert.equal((await t('POST', '/api/demo/crowd', {})).status, 409);
    const a = await t('POST', `/api/teacher/groups/${key}/allocate`, {});
    assert.deepEqual([a.status, a.data.forced], [200, 0]);
  } finally { close(); }
});

test('자유학기 체험: 꺼 둔 사이트에서는 만들 수 없고, 체험이 아닌 학교·로그인하지 않은 사람은 가상 신청을 넣을 수 없다', async () => {
  const off = await setup({ freeSemester: false });
  try {
    const t = off.session();
    assert.equal((await t('GET', '/api/teacher/me')).data.demoFree, false);
    assert.equal((await t('POST', '/api/demo/start', { kind: 'free' })).status, 403);
    assert.equal((await t('POST', '/api/demo/start', {})).status, 200); // 보통 체험은 그대로
    assert.equal((await t('POST', '/api/demo/crowd', {})).status, 404);
  } finally { off.close(); }
  const on = await setup();
  try {
    assert.equal((await on.session()('POST', '/api/demo/crowd', {})).status, 401);
    const t = on.session();
    assert.equal((await t('POST', '/api/teacher/signup', { schoolName: '진짜중', name: '교사', loginId: 'realteacher', password: 'Passw0rd!x9' })).status, 200);
    assert.equal((await t('POST', '/api/demo/crowd', {})).status, 404);
    assert.equal((await t('GET', '/api/teacher/me')).data.teacher.demoGroup, null);
  } finally { on.close(); }
});

test('자유학기 체험 버전 2: 손님은 누구나 다섯 칸만 신청되고, 교사가 정원을 늘려 남은 칸에 넣는다', async () => {
  const { session, close } = await setup();
  try {
    const t = session();
    await t('POST', '/api/demo/start', { kind: 'free' });
    const list = (await t('GET', '/api/teacher/rounds')).data;
    const tight = list.groups.find((g) => /^버전 2/.test(g.title));
    assert.deepEqual(list.groups.map((g) => g.title.slice(0, 4)).sort(), ['버전 1', '버전 2']);
    const slug = new URL(list.schoolUrl).pathname.split('/').pop();
    for (let guest = 0; guest < 32; guest++) {
      const s = session();
      assert.equal((await s('POST', '/api/student/portal/trial-claim', { slug })).status, 200);
      assert.equal((await s('GET', `/api/public/schools/${slug}`)).data.items.length, 2);
      if (guest % 8 > 1) continue; // 앞반·뒷반 여덟 명만 끝까지 신청해 본다
      const info = (await s('GET', `/api/public/groups/${tight.key}`)).data;
      await s('POST', '/api/student/enter', { slug: info.loginSlug });
      const v = (await s('GET', `/api/student/group/${tight.key}`)).data;
      const picks = [], used = new Set();
      for (const x of v.slots) {
        const base = (p) => p.name.replace(/ [12]기$/, '');
        const p = x.programs.find((y) => y.left > 0 && !used.has(base(y)));
        if (p) { used.add(base(p)); picks.push({ slug: x.slug, programId: p.id }); }
      }
      assert.equal(picks.length, 5);
      const r = await s('POST', `/api/student/group/${tight.key}/apply`, { requestId: 'tight-guest-' + guest, picks });
      assert.ok(r.data.outcomes.every((o) => o.ok), JSON.stringify(r.data.outcomes));
      assert.equal((await s('GET', `/api/public/schools/${slug}`)).data.items.find((x) => x.url.endsWith(tight.key)).submitted, true);
      const me = r.data.group.student;
      const seats = (await t('GET', `/api/teacher/groups/${tight.key}/seats`)).data;
      const w = seats.waiting.find((x) => x.class === me.class && x.number === me.number);
      assert.deepEqual([w.slots.length, w.slots[0].stuck], [1, true]);
      const p = seats.slots.find((x) => x.id === w.slots[0].roundId).programs.find((y) => !w.slots[0].blocked.includes(y.id));
      const put = await t('POST', `/api/teacher/groups/${tight.key}/place`, { roundId: w.slots[0].roundId, grade: 1, class: me.class, number: me.number, programId: p.id, raise: true, requestId: 'tight-teacher-' + guest });
      assert.deepEqual([put.status, put.data.raised], [200, true]);
    }
    assert.notEqual((await session()('POST', '/api/student/portal/trial-claim', { slug })).status, 200); // 33번째 손님: 가상 학생 번호는 나가지 않는다
  } finally { close(); }
});

test('자유학기 체험 출석부: 배정 전에도 예시 자료가 나온다', async () => {
  const { session, close } = await setup();
  try {
    const t = session();
    const { group } = (await t('POST', '/api/demo/start', { kind: 'free' })).data;
    const tbl = async (q) => (await t('GET', `/api/teacher/groups/${group}/table${q}`)).data.lessons;
    assert.equal((await tbl('')).length, 0);
    const rows = await tbl('?sample=1');
    assert.equal(rows.length, 48 * 6);
    assert.ok(rows.every((x) => x.term && x.area && x.time && x.cohort && x.program && x.name === ''));
  } finally { close(); }
});
