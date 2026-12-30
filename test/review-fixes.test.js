'use strict';
/* AI 검토 회의 공통 지적 5가지(화면·문구·확인 창)를 고친 뒤 되돌아가지 않게 지키는 시험.
   배정 알고리즘·DB 구조·개인정보 처리는 바꾸지 않았으므로, 여기서는 표시·문구·체험 자료만 본다. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const RT = require('../public/review-text');
const { createApp } = require('../src/server');

const teacherJs = fs.readFileSync(path.join(__dirname, '../public/teacher.js'), 'utf8');
const teacherHtml = fs.readFileSync(path.join(__dirname, '../public/teacher.html'), 'utf8');

async function setup(opts) {
  const app = createApp({ dbPath: ':memory:', ...opts });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  let cookie = '';
  const t = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.getSetCookie();
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    return { status: res.status, data: await res.json() };
  };
  return { t, close: () => { app.server.closeAllConnections(); app.server.close(); } };
}

// ───────── 1. 검증 표시 ─────────
const UNSUB = { kind: 'NO_PREFERENCE_CONFIRMED', prefs: [], note: '미제출 — 배정 때 남은 자리로 처리' };
const student = (app, stage) => ({ app, result: { programId: 1, stage } });

test('1. 제출 0명으로 배정: 「확인 필요 없음」 대신 주의 · 미신청 수 · 반영률 없음(—)', () => {
  const students = Array.from({ length: 500 }, () => student(UNSUB, 'R'));
  const s = RT.allocationStats(students, { fcfs: false, maxPrefs: 3 });
  assert.equal(s.unsubmitted, 500);
  assert.equal(s.applied, 0);
  assert.equal(s.firstRate, null);
  assert.deepEqual(RT.reviewState(s, 0), { level: 'warn', text: '주의 · 미신청 500명' });
  assert.equal(RT.unsubmittedNote(s), '미신청 500명은 남은 자리에 무작위 배정됐어요');
  assert.equal(RT.statsLine(s), '신청 0명 · 미신청 500명 · 1지망 반영 — · 3지망 이내 —');
});

test('1. 신청 내역으로 1지망·3지망 이내 반영률을 센다(희망 없음·미신청은 분모에서 뺀다)', () => {
  const sub = (stage) => student({ kind: 'SUBMITTED', prefs: [1, 2, 3], note: null }, stage);
  const students = [sub('1'), sub('1'), sub('2'), sub('3'), sub('R'), student(UNSUB, 'R'), student({ kind: 'NO_PREFERENCE_CONFIRMED', prefs: [], note: null }, 'R'), { app: null, result: { programId: 1, stage: 'R' } }];
  const s = RT.allocationStats(students, { maxPrefs: 3 });
  assert.equal(s.applied, 5);
  assert.equal(s.unsubmitted, 2); // 신청 기록이 없거나 「미제출」 표시
  assert.equal(s.noPref, 1);
  assert.equal(s.firstRate, 40);
  assert.equal(s.withinRate, 80);
  assert.equal(RT.statsLine(s), '신청 5명 · 희망 없음 1명 · 미신청 2명 · 1지망 반영 40% (2명) · 3지망 이내 80% (4명)');
  // 1지망만 받는 모집은 「N지망 이내」를 따로 보이지 않는다
  assert.ok(!RT.statsLine(RT.allocationStats(students, { maxPrefs: 1 })).includes('지망 이내'));
  // 미신청이 없고 규칙 위반도 없을 때만 「확인 필요 없음」
  assert.equal(RT.reviewState(RT.allocationStats([sub('1')]), 0).text, '확인 필요 없음');
  assert.equal(RT.reviewState(s, 2).level, 'bad');
});

test('1. 검증 4개는 「규칙 확인 · 위반 없음」 제목과 규칙 이름으로 보인다(서버 기록은 그대로)', () => {
  const checks = ['ALL_ASSIGNED_ONCE', 'TARGETS_MET', 'RESTRICTIONS_RESPECTED', 'STAGE_CONSISTENT'].map((name) => ({ name, label: 'old', ok: true }));
  assert.equal(RT.rulesTitle(checks), '규칙 확인 · 위반 없음');
  assert.deepEqual(checks.map(RT.ruleLabel), ['빠짐·중복 없음', '배정 인원대로', '참여 제한 지킴', '지망 기록과 일치']);
  assert.equal(RT.rulesTitle([{ ok: false }, { ok: true }]), '규칙 확인 · 위반 1건');
  assert.equal(RT.ruleLabel({ name: 'FORCED', label: '조건을 풀어 배정 2명' }), '조건을 풀어 배정 2명'); // 모르는 항목은 서버 이름 그대로
  assert.ok(teacherHtml.includes('/static/review-text.js'));
  assert.ok(teacherJs.includes('ReviewText.unsubmittedNote(stats)'));
});

// ───────── 2. 위험한 쪽에 있던 기본 단추 ─────────
test('2. 되돌릴 수 없는 확인 창은 「취소·돌아가기」가 기본 포커스(askRisky)', () => {
  // ask(risky): 취소 쪽 autofocus, 실행 단추는 autofocus 없음
  assert.match(teacherJs, /autofocus: risky, 'data-role': 'cancel'/);
  assert.match(teacherJs, /autofocus: !risky, 'data-role': 'ok'/);
  // 접수 시작 주의 창: 「돌아가서 정원 고치기」가 기본
  assert.match(teacherJs, /askRisky\(text, '무시하고 계속 진행', backLabel\)/);
  assert.ok(teacherJs.includes("toProg, '돌아가서 정원 고치기'"));
  // 학생 골라 쪽지 뽑기 · 개별 새 코드 발급 · 전교생 다시 발급
  assert.match(teacherJs, /if \(old\) await askRisky\(/);
  assert.match(teacherJs, /await askRisky\(`\$\{sName\(s\)\} 학생의 코드를 새로 발급할까요\?/);
  assert.match(teacherJs, /if \(mode === 'all' && have\) await askRisky\(/);
  // 위험한 동작에 일반 ask 가 남아 있지 않다(삭제·전출·초기화·다시 발급)
  for (const line of teacherJs.split('\n').filter((l) => /\bask\(/.test(l))) {
    assert.ok(!/'(삭제|전출 처리|다시 발급|전체 지우기|지우기|새 코드 발급)'\)/.test(line), `일반 확인 창에 위험한 동작: ${line.trim().slice(0, 80)}`);
  }
});

test('2. 체험 「대조표 받기」: 이 창이 코드를 알면 재발급 없이 다시 받고, 모르면 확인 창 뒤에만 전체 재발급', () => {
  const at = teacherJs.indexOf('const book = async () => {');
  const body = teacherJs.slice(at, teacherJs.indexOf('bookBtn.addEventListener', at));
  assert.ok(body.includes('if (knownAll(list))'), '아는 코드로 다시 받는 길이 먼저');
  const confirmAt = body.indexOf('askRisky(`전체 코드를 새로 발급할까요?');
  const issueAt = body.indexOf("mode: 'all'");
  assert.ok(confirmAt > 0 && issueAt > confirmAt, '재발급 요청보다 확인 창이 먼저');
  assert.ok(body.includes('지금 접속한 학생은 모두 끊깁니다'));
  assert.ok(teacherJs.includes("demoBookAll ? '대조표 다시 받기' : '새 코드로 대조표 받기'"), '단추 이름이 효과를 드러낸다');
});

// ───────── 3. 「고르게 나눠 배정」 문구 ─────────
test('3. 정원이 남을 때의 문구: 정원이 큰 프로그램부터 줄인다고, 줄어드는 프로그램과 인원을 미리 보인다', () => {
  const programs = [{ id: 1, name: '축구부', target: 62 }, { id: 2, name: '농구부', target: 54 }, { id: 3, name: '밴드부', target: 39 }];
  const fit = [{ id: 1, target: 57 }, { id: 2, target: 54 }, { id: 3, target: 39 }];
  const ch = RT.fitChanges(programs, fit);
  assert.deepEqual(ch, [{ name: '축구부', from: 62, to: 57 }]);
  const text = RT.fitWarning(155, 150, ch);
  assert.ok(text.startsWith('정원 합계(155명)와 학생 수(150명)가 다릅니다\n'));
  assert.ok(text.includes('정원이 큰 프로그램부터 자리를 줄여 학생 수에 맞춥니다'));
  assert.ok(text.includes('· 축구부 62명 → 57명'));
  assert.ok(!text.includes('고르게'));
  assert.ok(RT.fitWarning(140, 150, []).includes('인원이 적은 곳부터 늘려'));
  assert.deepEqual(RT.fitChanges(programs, null), []);
  assert.ok(!teacherJs.includes('고르게 나눠 배정'));
});

test('3. 「준비 확인」: 정원 합계와 학생 수가 다르면 주의로 보인다', () => {
  assert.deepEqual(RT.readyFitLine(500, 500, false), { level: 'ok', text: '정원 합계 500 = 학생 500' });
  assert.deepEqual(RT.readyFitLine(505, 500, false), { level: 'warn', text: '정원 합계 505 ≠ 학생 500 · 5자리 줄여 배정' });
  assert.equal(RT.readyFitLine(490, 500, false).level, 'warn');
  assert.equal(RT.readyFitLine(510, 500, true).level, 'ok'); // 선착순은 자리가 남아도 된다
  assert.ok(teacherJs.includes("'data-check': 'fit'"));
});

test('3. 체험 자료: 추첨 모집의 정원 합계가 학생 수(500)와 같고, 다르게 고치면 서버가 줄어들 인원(fit)을 미리 준다', async () => {
  const { t, close } = await setup({ codeOnly: true });
  try {
    assert.equal((await t('POST', '/api/demo/start', {})).status, 200);
    const list = (await t('GET', '/api/teacher/rounds')).data.rounds;
    for (const title of ['동아리 신청', '스포츠클럽']) {
      const r = (await t('GET', `/api/teacher/rounds/${list.find((x) => x.title === title).id}`)).data;
      assert.equal(r.programs.reduce((a, p) => a + p.target, 0), 500, title);
      assert.equal(r.openChecks[2].text, '인원 합계 500 = 학생 500');
      assert.deepEqual(RT.fitChanges(r.programs, r.fit), [], '같으면 바뀌는 곳 없음');
    }
    // 축구부만 5명 늘려 505로: 서버 fit 은 정원이 큰 프로그램(축구부)부터 줄인다
    const id = list.find((x) => x.title === '동아리 신청').id;
    const cur = (await t('GET', `/api/teacher/rounds/${id}`)).data;
    const programs = cur.programs.map((p) => ({ name: p.name, description: p.description, place: p.place, target: p.name === '축구부' ? p.target + 5 : p.target, maxCapacity: p.maxCapacity }));
    assert.equal((await t('PUT', `/api/teacher/rounds/${id}/programs`, { programs })).status, 200);
    const r = (await t('GET', `/api/teacher/rounds/${id}`)).data;
    assert.equal(r.programs.reduce((a, p) => a + p.target, 0), 505);
    assert.equal(r.fit.reduce((a, p) => a + p.target, 0), 500);
    const ch = RT.fitChanges(r.programs, r.fit);
    assert.ok(ch.length >= 1 && ch.every((c) => c.to < c.from));
    assert.equal(ch[0].name, '축구부');
    assert.match(r.openChecks[2].text, /정원이 큰 프로그램부터 줄여 학생 수에 맞춤/);
  } finally { close(); }
});

// ───────── 4. 쪽지 분실 · 대조표 어긋남 ─────────
test('4. 개별 재발급 직후 「대조표가 바뀌었어요」 안내와 받기 단추, 대조표 없는 PC 안내에 할 일 한 줄', () => {
  assert.ok(teacherJs.includes("'대조표가 바뀌었어요. 새 대조표를 받아 두세요'"));
  assert.ok(teacherJs.includes("freshCodes.get(key) === code && !bookSaved ? bookChangedNote(again) : null"));
  assert.ok(teacherJs.includes('대조표 파일이 있으면 「대조표 열기」: 코드는 그대로 두고 쪽지만 다시 뽑습니다. 파일이 없을 때만 「새 코드 발급」'));
  // 새로 발급한 코드는 나중에 옛 대조표를 열어도 덮이지 않는다
  assert.ok(teacherJs.includes('for (const [k, c] of freshCodes) schoolCodes.set(k, c);'));
});

// ───────── 5. 「이름 저장 안 함」 문구 ─────────
test('5. 이름 저장 안내: 한 줄로 보이고, 서버에 남는 것과 공용 PC 주의는 「?」 안에 있다', () => {
  assert.ok(teacherJs.includes("'학번과 신청 내역은 서버에 저장되고, 이름은 선생님 PC의 대조표에만 있습니다. 대조표·출석부 파일은 공용 PC에 남기지 마세요.'"));
  assert.ok(teacherJs.includes("teacher.codeOnly ? el('span', { class: 'assure-fact' }, PRIVACY_FACT) : null"));
  // 선생님 요청(2026-12-31): 화면에는 한 줄만, 나머지는 「?」를 누르면 보인다
  assert.ok(teacherJs.includes("brief('학생 이름은 서버에 저장하지 않습니다.',\n      PRIVACY_FACT,"));
});
