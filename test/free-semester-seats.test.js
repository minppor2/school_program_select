'use strict';
/* 자유학기 자리 현황: 막힌 학생 찾기, 정원 늘려 넣기, 배정 뒤 옮길 때도 중복 불가 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/server');

async function setup() {
  const app = createApp({ dbPath: ':memory:', codeOnly: true });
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
let n = 0;
const rid = () => `seat-test-${String(++n).padStart(4, '0')}`;

/** 1학년 1반 4명, 월2,3 한 시간대에 1기·2기. 「가」는 1기·2기 중복 불가 */
async function small(session, loginId, title) {
  const t = session();
  assert.equal((await t('POST', '/api/teacher/signup', { schoolName: title, name: '교사', loginId, password: 'Passw0rd!x9' })).status, 200);
  await t('PUT', '/api/teacher/school/numbers', { students: [1, 2, 3, 4].map((x) => ({ grade: 1, class: 1, number: x })) });
  await t('POST', '/api/teacher/school/codes', { mode: 'missing' });
  const { key } = (await t('POST', '/api/teacher/groups', { title: '자유학기', year: 2026, terms: 2, grade: 1 })).data;
  const p = (term, name, capacity, clash = []) => ({ term, name, time: '월2,3', cohort: '전체', capacity, place: '', description: '', clash });
  const r = await t('PUT', `/api/teacher/groups/${key}/setup`, { programs: { 주제선택: [p(1, '가 1기', 2, ['가 2기']), p(1, '나 1기', 2), p(2, '가 2기', 2, ['가 1기']), p(2, '나 2기', 2), p(2, '다 2기', 1)], 진로탐색: [] } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const g = (await t('GET', `/api/teacher/groups/${key}`)).data;
  for (const x of g.rounds) assert.equal((await t('POST', `/api/teacher/rounds/${x.id}/open`, {})).status, 200);
  return { t, key };
}

test('자리 현황: 겹치는 것만 남은 학생을 찾아내고, 정원을 한 명 늘려 넣는다. 중복 불가는 교사도 못 어긴다', async () => {
  const { session, close } = await setup();
  try {
    const { t, key } = await small(session, 'seatteacher', '가중');
    const seats = async () => (await t('GET', `/api/teacher/groups/${key}/seats`)).data;
    let v = await seats();
    const [s1, s2] = v.slots;
    const id = (slot, name) => slot.programs.find((p) => p.name === name).id;
    const place = (number, slot, name, raise) => t('POST', `/api/teacher/groups/${key}/place`, { roundId: slot.id, grade: 1, class: 1, number, programId: id(slot, name), raise, requestId: rid() });
    assert.equal(v.waiting.length, 4);
    assert.ok(v.waiting.every((s) => s.slots.every((x) => !x.stuck)));
    assert.equal((await place(1, s1, '가 1기')).data.raised, false);
    assert.equal((await place(1, s2, '가 2기')).data.error.code, 'SEAT_DUPLICATE'); // 교사도 중복은 못 넣는다
    assert.equal((await place(1, s2, '가 2기', true)).data.error.code, 'SEAT_DUPLICATE');
    for (const [k, name] of [[2, '나 2기'], [3, '나 2기']]) assert.equal((await place(k, s2, name)).status, 200);
    // 4번이 「다 2기」를 가져가면 1번은 겹치는 것만 남는다: 서버가 미리 거절하고, 늘려 넣는 것만 받는다
    assert.equal((await place(4, s2, '다 2기')).data.error.code, 'NEED_RAISE');
    assert.equal((await place(4, s2, '가 2기')).status, 200);
    v = await seats();
    assert.deepEqual(v.waiting.filter((s) => s.slots.some((x) => x.stuck)).map((s) => s.number), [1, 4]); // 4번은 1기 「가」가 중복이라 한 곳뿐이다
    const one = v.waiting.find((s) => s.number === 1);
    assert.deepEqual(one.slots.map((x) => [x.roundId, x.stuck, x.blocked]), [[s2.id, true, [id(s2, '가 2기')]]]); // 「가 2기」는 중복이라 「다 2기」 한 곳뿐이다
    const no = await place(1, s2, '나 2기');
    assert.deepEqual([no.status, no.data.error.code], [409, 'NEED_RAISE']);
    const bad = await t('POST', `/api/teacher/groups/${key}/place`, { roundId: s2.id, grade: 1, class: 1, number: 1, programId: id(s2, '나 2기'), raise: true, requestId: 'x' });
    assert.equal(bad.status, 400); // 넣기에 실패하면 정원도 그대로다
    assert.equal((await seats()).slots[1].programs[1].capacity, 2);
    const yes = await place(1, s2, '나 2기', true);
    const again = await t('POST', `/api/teacher/groups/${key}/place`, { roundId: s2.id, grade: 1, class: 1, number: 1, programId: id(s2, '나 2기'), raise: true, requestId: `seat-test-${String(n).padStart(4, '0')}` });
    assert.deepEqual([again.status, again.data.raised, again.data.receipt], [200, false, yes.data.receipt]); // 같은 요청이 두 번 와도 한 번만 늘린다
    assert.deepEqual([yes.status, yes.data.raised, yes.data.capacity], [200, true, 3]);
    assert.equal((await place(1, s2, '다 2기', true)).data.error.code, 'ALREADY_PICKED');
    v = await seats();
    assert.ok(!v.waiting.some((s) => s.number === 1));
    assert.deepEqual(v.slots[1].programs.map((p) => [p.name, p.taken, p.capacity]), [['가 2기', 1, 2], ['나 2기', 3, 3], ['다 2기', 0, 1]]);

    // 정원 바꾸기: 신청한 사람보다 줄일 수 없고, 준비 단계로 되돌렸다 저장해도 늘린 정원이 남는다
    const cap = (pid, capacity) => t('PUT', `/api/teacher/groups/${key}/capacity`, { programId: pid, capacity });
    assert.equal((await cap(id(s2, '나 2기'), 2)).data.error.code, 'CAPACITY_TAKEN');
    assert.equal((await cap(id(s1, '나 1기'), 1)).data.error.code, 'CAPACITY_NEEDED'); // 남은 세 명이 들어갈 자리가 모자란다
    assert.equal((await cap(id(s1, '나 1기'), 0)).status, 400);
    assert.equal((await cap(id(s1, '나 1기'), 4)).status, 200);
    const g = (await t('GET', `/api/teacher/groups/${key}`)).data;
    assert.deepEqual(g.group.programs['주제선택'].map((p) => p.capacity), [2, 4, 2, 3, 1]);

    // 배정 뒤에는 이 길로 못 바꾼다. 배정 결과를 옮길 때도 중복은 막는다
    for (const x of g.rounds) assert.equal((await t('POST', `/api/teacher/rounds/${x.id}/close`, {})).status, 200);
    assert.equal((await t('POST', `/api/teacher/groups/${key}/allocate`, {})).data.forced, 0);
    assert.equal((await cap(id(s1, '나 1기'), 5)).status, 409);
    const d = (await t('GET', `/api/teacher/rounds/${s2.id}`)).data;
    const st = d.students.find((x) => x.number === 1);
    const move = await t('PUT', `/api/teacher/rounds/${s2.id}/students/${st.id}/result`, { programId: id(s2, '가 2기') });
    assert.deepEqual([move.status, move.data.error.code], [409, 'SEAT_DUPLICATE']);
    assert.equal((await t('PUT', `/api/teacher/rounds/${s2.id}/students/${st.id}/result`, { programId: id(s2, '다 2기') })).status, 200);
  } finally { close(); }
});

test('자리 현황: 다른 학교 선생님과 로그인하지 않은 사람은 보지도 고치지도 못한다', async () => {
  const { session, close } = await setup();
  try {
    const { t, key } = await small(session, 'seatowner', '나중');
    const v = (await t('GET', `/api/teacher/groups/${key}/seats`)).data;
    const other = session();
    await other('POST', '/api/teacher/signup', { schoolName: '남의중', name: '남', loginId: 'seatother', password: 'Passw0rd!x9' });
    const pid = v.slots[0].programs[0].id;
    for (const [who, code] of [[other, 404], [session(), 401]]) {
      assert.equal((await who('GET', `/api/teacher/groups/${key}/seats`)).status, code);
      assert.equal((await who('PUT', `/api/teacher/groups/${key}/capacity`, { programId: pid, capacity: 9 })).status, code);
      assert.equal((await who('POST', `/api/teacher/groups/${key}/place`, { roundId: v.slots[0].id, grade: 1, class: 1, number: 1, programId: pid, requestId: rid() })).status, code);
    }
    // 내 묶음 주소로 남의 프로그램 번호를 넣어도 안 된다
    const b = await small(session, 'seatthird', '다중');
    assert.equal((await b.t('PUT', `/api/teacher/groups/${b.key}/capacity`, { programId: pid, capacity: 9 })).status, 404);
    assert.equal((await b.t('POST', `/api/teacher/groups/${b.key}/place`, { roundId: v.slots[0].id, grade: 1, class: 1, number: 1, programId: pid, requestId: rid() })).status, 404);
  } finally { close(); }
});

test('고른 것까지만 신청: 다른 시간이 비게 되어도 고른 것은 받고, 막힌 학생이 여럿이어도 교사가 한 명씩 늘려 넣는다', async () => {
  const { session, close } = await setup();
  try {
    const { t, key } = await small(session, 'seatblank', '라중');
    const seats = async () => (await t('GET', `/api/teacher/groups/${key}/seats`)).data;
    const [s1, s2] = (await seats()).slots;
    const id = (slot, name) => slot.programs.find((p) => p.name === name).id;
    const place = (number, slot, name, raise) => t('POST', `/api/teacher/groups/${key}/place`, { roundId: slot.id, grade: 1, class: 1, number, programId: id(slot, name), raise, requestId: rid() });
    for (const [k, name] of [[3, '나 2기'], [4, '나 2기']]) assert.equal((await place(k, s2, name)).status, 200);
    // 1·2번이 모두 「가 1기」를 고르면 2기에는 「다 2기」 한 자리뿐이다: 그래도 둘 다 받는다
    assert.equal((await place(1, s1, '가 1기')).status, 200);
    const second = await place(2, s1, '가 1기');
    assert.deepEqual([second.status, second.data.raised], [200, false]);
    for (const k of [1, 2]) { const x = await place(k, s2, '나 2기', true); assert.deepEqual([k, x.status, x.data.raised], [k, 200, true]); }
    const v = await seats();
    assert.deepEqual(v.slots[1].programs.map((p) => [p.taken, p.capacity]), [[0, 2], [4, 4], [0, 1]]);
  } finally { close(); }
});

test('빈 칸이 남은 채 마감해도: 전원 배정, 겹침 없음, 정원을 넘긴 자리는 알려 주고, 공개까지 된다', async () => {
  const { session, close } = await setup();
  try {
    const { t, key } = await small(session, 'seatfinal', '마중');
    const [s1, s2] = (await t('GET', `/api/teacher/groups/${key}/seats`)).data.slots;
    const id = (slot, name) => slot.programs.find((p) => p.name === name).id;
    for (const [k, slot, name] of [[3, s2, '나 2기'], [4, s2, '나 2기'], [1, s1, '가 1기'], [2, s1, '가 1기']]) {
      assert.equal((await t('POST', `/api/teacher/groups/${key}/place`, { roundId: slot.id, grade: 1, class: 1, number: k, programId: id(slot, name), requestId: rid() })).status, 200);
    }
    for (const x of [s1, s2]) assert.equal((await t('POST', `/api/teacher/rounds/${x.id}/close`, {})).status, 200);
    assert.equal((await t('POST', `/api/teacher/groups/${key}/allocate`, {})).data.forced, 1); // 1·2번에게 「다 2기」 한 자리뿐: 한 명은 정원을 넘긴다
    const table = (await t('GET', `/api/teacher/groups/${key}/table`)).data;
    assert.equal(table.lessons.length, 8);
    for (const n of [1, 2]) assert.ok(!table.lessons.some((x) => x.number === n && x.program === '가 2기'));
    for (const x of [s1, s2]) {
      const d = (await t('GET', `/api/teacher/rounds/${x.id}`)).data;
      const p = await t('POST', `/api/teacher/rounds/${x.id}/publish`, { runId: d.run.id });
      assert.equal(p.status, 200, JSON.stringify(p.data));
    }
  } finally { close(); }
});

test('출석부 예시(배정 전)는 체험 학교에서만: 실제 학교는 배정한 것만 나온다', async () => {
  const { session, close } = await setup();
  try {
    const { t, key } = await small(session, 'seatroll', '바중');
    const [s1] = (await t('GET', `/api/teacher/groups/${key}/seats`)).data.slots;
    await t('POST', `/api/teacher/groups/${key}/place`, { roundId: s1.id, grade: 1, class: 1, number: 1, programId: s1.programs[0].id, requestId: rid() });
    assert.deepEqual((await t('GET', `/api/teacher/groups/${key}/table?sample=1`)).data.lessons, []);
  } finally { close(); }
});
