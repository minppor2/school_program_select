'use strict';
/* 4가지 배정 조건 검사(전원 배정·정원 충족·참여 제한 준수·지망 기록 일치)가 실제 결과와 맞는지 따로 계산해 견준다.
   그리고 전원 배정이 안 되는 상황을 성공처럼 넘기지 않는지(접수 시작 차단, 공개 차단) 확인한다. */
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine');
const { createApp } = require('../src/server');

const seedOf = (n) => n.toString(16).padStart(64, '0');
/** 엔진의 verify 를 쓰지 않고 4가지를 직접 센다 */
function independent(input, assignments) {
  const seen = new Map();
  for (const a of assignments) seen.set(a.studentId, (seen.get(a.studentId) || 0) + 1);
  const everyone = input.students.every((s) => seen.get(s.id) === 1) && assignments.length === input.students.length;
  const targets = input.programs.every((p) => assignments.filter((a) => a.programId === p.id).length === p.target);
  const banned = new Set((input.forbidden || []).map(([s, p]) => s + '\u0000' + p));
  const restrictions = assignments.every((a) => !banned.has(a.studentId + '\u0000' + a.programId));
  const prefs = new Map(input.students.map((s) => [s.id, s.prefs || []]));
  const stages = assignments.every((a) => a.stage === 'R' || prefs.get(a.studentId)[Number(a.stage) - 1] === a.programId);
  return [everyone, targets, restrictions, stages];
}

test('4가지 검사 이름과 판정이 따로 센 결과와 100% 같다(무작위 200회 + 일부러 망가뜨린 결과)', () => {
  let rnd = 12345;
  const next = (n) => { rnd = (rnd * 1103515245 + 12345) & 0x7fffffff; return rnd % n; };
  let ran = 0;
  for (let round = 0; round < 200; round++) {
    const k = 3 + next(4), n = k * (3 + next(8)) + next(k);
    const targets = Array(k).fill(Math.floor(n / k)).map((t, i) => t + (i < n % k ? 1 : 0));
    const programs = targets.map((target, i) => ({ id: 'P' + i, target }));
    const students = Array.from({ length: n }, (_, i) => {
      const order = programs.map((p) => p.id).sort(() => next(3) - 1);
      const kind = next(10);
      return kind === 0 ? { id: 'S' + i, prefs: [], noPreference: true } : { id: 'S' + i, prefs: order.slice(0, 1 + next(3)) };
    });
    const forbidden = [];
    for (let i = 0; i < next(4); i++) {
      const s = students[next(n)], p = programs[next(k)].id;
      if (!(s.prefs || []).includes(p) && !forbidden.some(([a, b]) => a === s.id && b === p)) forbidden.push([s.id, p]);
    }
    const input = { programs, students, forbidden };
    let out;
    try { out = E.allocate(input, seedOf(round + 1)); } catch (e) { assert.ok(e instanceof E.AllocationError, String(e)); continue; }
    ran++;
    assert.deepEqual(out.verification.checks.map((c) => c.label), ['전원 배정', '정원 충족', '참여 제한 준수', '지망 기록 일치']);
    assert.deepEqual(out.verification.checks.map((c) => c.ok), independent(input, out.assignments));
    assert.deepEqual(independent(input, out.assignments), [true, true, true, true]);
    // 망가뜨린 결과: 엔진 검사와 따로 센 결과가 같은 항목을 가리켜야 한다
    const copy = () => out.assignments.map((a) => ({ ...a }));
    const cases = [];
    cases.push(copy().slice(1)); // 한 명 누락
    { const c = copy(); const other = programs.find((p) => p.id !== c[0].programId); c[0].programId = other.id; c[0].stage = 'R'; cases.push(c); } // 정원 어긋남
    { const c = copy(); c[0].stage = c[0].stage === '1' ? '2' : '1'; cases.push(c); } // 지망 기록 어긋남
    if (forbidden.length) { const c = copy(); const a = c.find((x) => x.studentId === forbidden[0][0]); a.programId = forbidden[0][1]; a.stage = 'R'; cases.push(c); } // 참여 제한 위반
    for (const c of cases) {
      const mine = independent(input, c), theirs = E.verify(input, c);
      assert.deepEqual(theirs.checks.map((x) => x.ok), mine);
      assert.equal(theirs.ok, mine.every(Boolean));
      assert.equal(theirs.ok, false);
    }
  }
  assert.ok(ran >= 150, `실행된 배정 ${ran}회`);
});

test('전원 배정이 안 되는 상황: 정원이 모자라면 접수 시작을 막고, 미배정이 있으면 공개를 막는다', async () => {
  const app = createApp({ dbPath: ':memory:' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  let cookie = '';
  const t = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.getSetCookie();
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data };
  };
  try {
    await t('POST', '/api/teacher/signup', { schoolName: '가상중', name: '김교사', loginId: 'verify1', password: 'password-1234' });
    const csv = '학년,반,번호,이름\n1,1,1,가\n1,1,2,나\n1,1,3,다\n1,1,4,라';
    const { id } = (await t('POST', '/api/teacher/rounds', { title: '동아리', year: 2026 })).data;
    const R = `/api/teacher/rounds/${id}`;
    // 정원 3 < 학생 4: 시작 차단, 이유가 문장으로 온다
    let r = await t('PUT', `${R}/bundle`, { csv, programs: [{ name: '축구', target: 2 }, { name: '탁구', target: 1 }] });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await t('PUT', `${R}/auth`, { authMode: 'NAME' });
    r = await t('POST', `${R}/open`, {});
    assert.equal(r.status, 409);
    assert.equal(r.data.error.code, 'NOT_READY');
    assert.match(r.data.error.message, /모자랍니다/);
    assert.equal((await t('GET', R)).data.round.status, 'PREP');
    // 정원을 맞추면 시작·마감·배정이 되고 4가지 검사가 모두 통과
    r = await t('PUT', `${R}/programs`, { programs: (await t('GET', R)).data.programs.map((p) => ({ id: p.id, name: p.name, description: '', place: '', target: 2, maxCapacity: null })) });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal((await t('POST', `${R}/open`, {})).status, 200);
    assert.equal((await t('POST', `${R}/close`, {})).status, 200);
    assert.equal((await t('POST', `${R}/allocate`, { includeUnsubmitted: true })).status, 200);
    let d = (await t('GET', R)).data;
    assert.deepEqual(d.run.verification.checks.map((c) => [c.label, c.ok]), [['전원 배정', true], ['정원 충족', true], ['참여 제한 준수', true], ['지망 기록 일치', true]]);
    // 화면에 보이는 배정과 검사 결과가 맞는지 직접 센다
    assert.equal(d.students.filter((s) => s.result).length, 4);
    for (const p of d.programs) assert.equal(d.students.filter((s) => s.result.programId === p.id).length, 2);
    // 결과 한 줄이 빠진 상태(있어서는 안 되는 상태)를 만들면 공개가 막힌다
    const run = app.db.get('SELECT id FROM runs WHERE round_id = ?', id);
    const gone = app.db.get('SELECT rowid AS rid, * FROM results WHERE run_id = ? LIMIT 1', run.id);
    app.db.run('DELETE FROM results WHERE run_id = ? AND student_id = ?', run.id, gone.student_id);
    r = await t('POST', `${R}/publish`, { runId: run.id });
    assert.equal(r.status, 409);
    assert.equal(r.data.error.code, 'INCOMPLETE');
    assert.match(r.data.error.message, /배정되지 않은 학생이 1명/);
    assert.equal((await t('GET', R)).data.round.status, 'REVIEW');
    // 되돌리면 공개된다
    app.db.run('INSERT INTO results (run_id, student_id, program_id, stage, trail) VALUES (?,?,?,?,?)', run.id, gone.student_id, gone.program_id, gone.stage, gone.trail);
    assert.equal((await t('POST', `${R}/publish`, { runId: run.id })).status, 200);
  } finally {
    await app.close();
  }
});
