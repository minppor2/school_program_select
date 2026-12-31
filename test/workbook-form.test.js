'use strict';
/* 엑셀 양식: 만든 양식을 다시 읽으면 같은 내용이 나오는지, 작성한 양식이 한 번에 적용되는지 확인한다. */
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/roster-import');
const W = require('../public/workbook-form');
const { createApp } = require('../src/server');

const toBuffer = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.length);
const readBack = async (u8, count) => W.readForm(await R.bufferToRows(toBuffer(u8)), count);

test('빈 양식: 시트 5개가 있고, 그대로 올리면 "적용할 내용이 없습니다"', async () => {
  const rows = await R.bufferToRows(toBuffer(W.buildTemplate({ title: '1학기 스포츠클럽' })));
  assert.deepEqual(rows.filter((r) => r[0] === R.SHEET_MARK).map((r) => r[1]), ['작성 방법', '학생 명단', '프로그램', '설정', '참여 제한']);
  assert.deepEqual(rows[rows.findIndex((r) => r[1] === '학생 명단') + 1].slice(0, 4), ['학년', '반', '번호', '이름']);
  const f = W.readForm(rows, 0);
  assert.equal(f.roster, null);
  assert.equal(f.programs, null);
  assert.match(f.errors[0], /적용할 내용이 없습니다/);
});

test('채운 양식을 다시 읽으면 같은 내용이 나온다(이름의 & < > 따옴표 포함)', async () => {
  const data = {
    title: 't',
    students: [{ grade: 1, class: 1, number: 1, name: '김하나' }, { grade: 1, class: 2, number: 13, name: '이두리' }, { grade: 1, class: 2, number: 14, name: 'Kim & Lee' }],
    programs: [{ name: '축구', description: '운동장 <팀> 경기', place: '운동장 · "운동화"', target: 2, maxCapacity: 20 }, { name: '탁구', description: '', place: '', target: 1, maxCapacity: null }],
    contact: '체육부 김교사',
    deadlineText: '2026-11-20 16:00',
    limits: [{ grade: 1, class: 2, number: 13, name: '이두리', program: '축구' }],
  };
  const f = await readBack(W.buildTemplate(data), 0);
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.roster.students, data.students);
  assert.deepEqual(f.programs, data.programs);
  assert.equal(f.settings.contact, '체육부 김교사');
  assert.equal(f.settings.deadlineAt, new Date(2026, 10, 20, 16, 0).toISOString());
  assert.deepEqual(f.limits, data.limits);
});

test('프로그램의 배정 인원을 비우면 학생 수에 맞춰 고르게 나눈다', () => {
  const students = Array.from({ length: 10 }, (_, i) => [1, 1, i + 1, `학생${'가나다라마바사아자차'[i]}`]);
  const sheet = (programs) => [[R.SHEET_MARK, '학생 명단'], ['학년', '반', '번호', '이름'], ...students, [R.SHEET_MARK, '프로그램'], ['프로그램 이름', '설명', '장소·준비물', '배정 인원', '최대 인원'], ...programs];
  let f = W.readForm(sheet([['축구', '', '', '', ''], ['농구', '', '', '', ''], ['탁구', '', '', '', '']]));
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.programs.map((p) => p.target), [4, 3, 3]);
  // 일부만 적으면 남은 인원을 빈 프로그램에 나눈다. 최대 인원을 넘기지 않는다
  f = W.readForm(sheet([['축구', '', '', 5, ''], ['농구', '', '', '', 2], ['탁구', '', '', '', '']]));
  assert.deepEqual(f.programs.map((p) => p.target), [5, 2, 3]);
  f = W.readForm(sheet([['축구', '', '', '', 2], ['농구', '', '', '', 2]]));
  assert.match(f.errors.join(), /나눌 수 없습니다/);
  f = W.readForm(sheet([['축구', '', '', '여섯', ''], ['축구', '', '', 3, '']]));
  assert.match(f.errors.join('\n'), /1 이상의 숫자/);
  assert.match(f.errors.join('\n'), /두 번 적혀/);
  // 합계가 학생 수와 다르면 막지는 않고 알려 준다(화면의 접수 시작 점검이 다시 확인한다)
  f = W.readForm(sheet([['축구', '', '', 3, ''], ['농구', '', '', 3, '']]));
  assert.deepEqual(f.errors, []);
  assert.match(f.notes.join(), /합계 6명이 학생 10명과 다릅니다/);
});

test('마감 시각 읽기: 글자·오후 표기·엑셀 날짜 숫자', () => {
  assert.equal(W.readDeadline('2026-11-20 16:00'), new Date(2026, 10, 20, 16, 0).toISOString());
  assert.equal(W.readDeadline('2026. 11. 20. 오후 4시 30분'), new Date(2026, 10, 20, 16, 30).toISOString());
  assert.equal(W.readDeadline('2026년 11월 20일'), new Date(2026, 10, 20, 23, 59).toISOString());
  assert.equal(W.readDeadline('46346.5'), new Date(2026, 10, 20, 12, 0).toISOString()); // 엑셀이 날짜로 바꿔 저장한 값
  assert.equal(W.readDeadline(''), undefined);
  assert.equal(W.readDeadline('다음 주 금요일'), null);
});

test('양식이 아닌 자기 엑셀(명단만)을 올려도 명단으로 읽는다', () => {
  const f = W.readForm([[R.SHEET_MARK, 'Sheet1'], ['학번', '이름'], [10105, '김하늘'], [10106, '이지호']]);
  assert.deepEqual(f.errors, []);
  assert.equal(f.roster.students.length, 2);
  assert.equal(f.programs, null);
});

test('서버: 양식 한 번에 적용 — 전부 반영되거나, 하나라도 틀리면 아무것도 바뀌지 않는다', async () => {
  const app = createApp({ dbPath: ':memory:' });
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
  try {
    const t = session();
    await t('POST', '/api/teacher/signup', { schoolName: '가상중', name: '김교사', loginId: 'bundle1', password: 'password-1234' });
    const { id } = (await t('POST', '/api/teacher/rounds', { title: '양식 시험', year: 2026 })).data;
    const form = W.readForm(await R.bufferToRows(toBuffer(W.buildTemplate({
      students: Array.from({ length: 6 }, (_, i) => ({ grade: 1, class: 1 + (i % 2), number: 1 + Math.floor(i / 2), name: `학생${'가나다라마바'[i]}` })),
      programs: [{ name: '축구' }, { name: '농구' }, { name: '탁구', maxCapacity: 1 }],
      contact: '체육부', deadlineText: '2099-01-01 09:00',
      limits: [{ grade: 1, class: 1, number: 1, name: '학생가', program: '탁구' }],
    }))));
    assert.deepEqual(form.errors, []);
    assert.deepEqual(form.programs.map((p) => p.target), [3, 2, 1]);
    const body = { csv: R.toCsv(form.roster.students), programs: form.programs, ...form.settings, restrictions: form.limits };

    // 틀린 참여 제한이 하나 있으면 명단·프로그램도 적용되지 않는다
    const bad = await t('PUT', `/api/teacher/rounds/${id}/bundle`, { ...body, restrictions: [...form.limits, { grade: 9, class: 9, number: 9, name: '없는학생', program: '축구' }, { grade: 1, class: 2, number: 1, name: '학생나', program: '없는종목' }] });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.error.errors.length, 2);
    assert.equal((await t('GET', `/api/teacher/rounds/${id}`)).data.students.length, 0);

    const ok = await t('PUT', `/api/teacher/rounds/${id}/bundle`, body);
    assert.deepEqual(ok.data, { students: 6, programs: 3, restrictions: 1, reset: 0 });
    let d = (await t('GET', `/api/teacher/rounds/${id}`)).data;
    assert.equal(d.round.contact, '체육부');
    assert.equal(d.round.deadlineAt, new Date(2099, 0, 1, 9, 0).toISOString());
    assert.deepEqual(d.programs.map((p) => [p.name, p.target, p.maxCapacity]), [['축구', 3, null], ['농구', 2, null], ['탁구', 1, 1]]);
    assert.equal(d.restrictions.length, 1);
    // 보낸 항목만 바뀐다: 프로그램만 다시 올리면 명단은 그대로
    await t('PUT', `/api/teacher/rounds/${id}/bundle`, { programs: [{ name: '줄넘기', target: 6 }] });
    d = (await t('GET', `/api/teacher/rounds/${id}`)).data;
    assert.equal(d.students.length, 6);
    assert.deepEqual(d.programs.map((p) => p.name), ['줄넘기']);
    // 다른 학교는 접근 불가, 접수 시작 후에는 적용 불가
    const other = session();
    await other('POST', '/api/teacher/signup', { schoolName: '다른중', name: '박교사', loginId: 'bundle2', password: 'password-1234' });
    assert.equal((await other('PUT', `/api/teacher/rounds/${id}/bundle`, body)).status, 404);
    await t('POST', `/api/teacher/rounds/${id}/codes`, { mode: 'missing' });
    assert.equal((await t('POST', `/api/teacher/rounds/${id}/open`, {})).status, 200);
    assert.equal((await t('PUT', `/api/teacher/rounds/${id}/bundle`, body)).status, 409);
  } finally {
    app.server.closeAllConnections();
    app.server.close();
  }
});

test('코드만 쓰는 모집의 양식: 이름·학년·반을 적는 시트가 없고, 프로그램만 읽힌다', async () => {
  const bytes = W.buildTemplate({ anon: true, title: '스포츠클럽', students: [{ grade: 0, class: 0, number: 1, name: '' }], programs: [{ name: '축구', description: '', place: '', target: 1, maxCapacity: null }] });
  const rows = await R.bufferToRows(toBuffer(bytes));
  assert.deepEqual(rows.filter((r) => r[0] === R.SHEET_MARK).map((r) => r[1]), ['작성 방법', '프로그램', '설정']);
  assert.ok(!rows.some((r) => r.includes('이름') || r.includes('학년')));
  const f = W.readForm(rows, 1);
  assert.equal(f.roster, null);
  assert.equal(f.limits, null);
  assert.deepEqual(f.programs.map((p) => p.name), ['축구']);
  assert.deepEqual(f.errors, []);
});

test('코드 대조표와 결과 엑셀: 번호로 이어지고, 결과를 붙이면 배정 프로그램 수식이 찾는다', async () => {
  const sheet = W.buildCodeSheet({ title: '스포츠클럽', codes: [{ number: 2, code: '3U3H-R3YX', sid: '', name: '' }, { number: 1, code: 'VJVD-KPWM', sid: '10101', name: '김 & 하늘' }] });
  const rows = await R.bufferToRows(toBuffer(sheet));
  assert.deepEqual(rows.filter((r) => r[0] === R.SHEET_MARK).map((r) => r[1]), ['쓰는 방법', '코드 대조표', '결과 붙여넣기']);
  const at = rows.findIndex((r) => r[1] === '코드 대조표');
  assert.deepEqual(rows[at + 1].slice(0, 5), ['번호', '신청코드', '학번', '이름', '배정 프로그램']);
  assert.deepEqual(rows[at + 2].slice(0, 4).map(String), ['1', 'VJVD-KPWM', '10101', '김 & 하늘']); // 번호 순으로 정렬
  assert.deepEqual(rows[at + 3].slice(0, 2).map(String), ['2', '3U3H-R3YX']);
  const xml = Buffer.from(sheet).toString('utf8');
  assert.match(xml, /<f>IFERROR\(VLOOKUP\(A2,'결과 붙여넣기'!A:B,2,FALSE\),&quot;&quot;\)<\/f>/);
  assert.match(xml, /<f>IFERROR\(VLOOKUP\(A3,/);

  const result = W.buildResultSheet({ rows: [{ number: 2, program: '' }, { number: 1, program: '축구' }] });
  const rr = await R.bufferToRows(toBuffer(result));
  assert.deepEqual(rr.filter((r) => r[0] !== R.SHEET_MARK).map((r) => r.slice(0, 2).map(String)), [['번호', '배정 프로그램'], ['1', '축구'], ['2', '미배정']]);
  assert.match(Buffer.from(result).toString('utf8'), /activeTab="0"/); // 시트가 하나뿐인 파일
});

test('학생 대조표: 한 파일로 명단 올리기·코드·결과를 잇고, 다시 읽으면 이름과 코드가 그대로 나온다', async () => {
  const book = W.buildSchoolCodeSheet({ title: '가상중', resultTitle: '동아리',
    codes: [{ grade: 1, class: 2, number: 3, name: '이 <바다>', code: '3U3H-R3YX' }, { grade: 1, class: 1, number: 1, name: '김하늘', code: 'VJVD-KPWM' }, { grade: 2, class: 10, number: 21, name: '', code: '' }],
    results: [{ grade: 1, class: 1, number: 1, program: '축구부' }, { grade: 1, class: 2, number: 3, program: '' }] });
  const rows = await R.bufferToRows(toBuffer(book));
  const names = rows.filter((r) => r[0] === R.SHEET_MARK).map((r) => r[1]);
  assert.deepEqual(names, ['쓰는 방법', '코드 대조표', '코드 붙여넣기', '결과 붙여넣기', '축구부', '미배정']);
  // 출석부: 프로그램마다 탭 하나. 제목 → 줄머리 → 학생(연번·학번·이름) → 손으로 적을 빈 줄 3개
  const att = rows.slice(rows.findIndex((r) => r[0] === R.SHEET_MARK && r[1] === '축구부') + 1).filter((r) => r[0] !== R.SHEET_MARK);
  assert.equal(att[0][0], '축구부 출석부');
  assert.equal(att[1][0], '동아리 · 1명 · 지도교사:');
  assert.deepEqual(att[2].slice(0, 4).concat(att[2].slice(-1)), ['연번', '학번', '이름', '/', '비고']);
  assert.deepEqual(att[3].slice(0, 3).map(String), ['1', '10101', '김하늘']);
  assert.equal(att[7][0], '미배정 출석부');
  assert.deepEqual(att[10].slice(0, 3).map(String), ['1', '10203', '이 <바다>']);
  const raw = Buffer.from(book).toString('utf8');
  assert.doesNotMatch(raw, /<rowBreaks/); // 탭이 나뉘므로 쪽 나눔이 필요 없다
  assert.match(raw, /<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"\/>/);
  // 결과가 없으면 출석부 탭도 없다
  assert.deepEqual((await R.bufferToRows(toBuffer(W.buildSchoolCodeSheet({ codes: [{ grade: 1, class: 1, number: 1, name: '김하늘', code: '' }] })))).filter((r) => r[0] === R.SHEET_MARK).map((r) => r[1]), ['쓰는 방법', '코드 대조표', '코드 붙여넣기', '결과 붙여넣기']);
  // 프로그램 이름이 다른 시트 이름과 같아도 겹치지 않고, 대조표로 다시 읽힌다
  { const b2 = W.buildSchoolCodeSheet({ codes: [{ grade: 1, class: 1, number: 1, name: '김하늘', code: 'VJVD-KPWM' }], results: [{ grade: 1, class: 1, number: 1, program: '코드 대조표' }] });
    const r2 = await R.bufferToRows(toBuffer(b2));
    assert.deepEqual(r2.filter((r) => r[0] === R.SHEET_MARK).map((r) => r[1]).slice(-1), ['코드 대조표 (2)']);
    assert.equal(W.readSchoolCodeSheet(r2).students[0].name, '김하늘'); }
  const at = rows.findIndex((r) => r[1] === '코드 대조표');
  assert.deepEqual(rows[at + 1], ['학년', '반', '번호', '이름', '학번', '신청코드', '배정 프로그램 (동아리)']);
  // 학번 순서, 수식 칸에는 미리 계산한 값이 들어 있다(엑셀을 거치지 않고 바로 읽어도 보인다)
  assert.deepEqual(rows[at + 2].map(String), ['1', '1', '1', '김하늘', '10101', 'VJVD-KPWM', '축구부']);
  assert.deepEqual(rows[at + 3].map(String), ['1', '2', '3', '이 <바다>', '10203', '3U3H-R3YX', '미배정']);
  assert.deepEqual(rows[at + 4].slice(0, 5).map(String), ['2', '10', '21', '', '21021']);
  const xml = Buffer.from(book).toString('utf8');
  assert.match(xml, /<f>IF\(OR\(A2=&quot;&quot;,B2=&quot;&quot;,C2=&quot;&quot;\),&quot;&quot;,A2\*10000\+B2\*100\+C2\)<\/f><v>10101<\/v>/);
  assert.match(xml, /VLOOKUP\(E2,'코드 붙여넣기'!A:B,2,FALSE\)/);
  assert.match(xml, /VLOOKUP\(E2&amp;&quot;&quot;,'결과 붙여넣기'!A:B,2,FALSE\)/); // 글자로 붙여도 찾는다
  assert.match(xml, /<calcPr fullCalcOnLoad="1"\/>/); // 엑셀이 열 때 다시 계산한다
  assert.ok((xml.match(/<f>IF\(OR\(A/g) || []).length >= 60); // 빈 줄에도 수식이 있어 학생을 더 적을 수 있다

  const m = W.readSchoolCodeSheet(rows);
  assert.equal(m.match, true);
  assert.deepEqual(m.students, [{ grade: 1, class: 1, number: 1, name: '김하늘' }, { grade: 1, class: 2, number: 3, name: '이 <바다>' }, { grade: 2, class: 10, number: 21, name: '' }]);
  assert.deepEqual([...m.codes], [['1-1-1', 'VJVD-KPWM'], ['1-2-3', '3U3H-R3YX']]);
  // 선생님이 [코드 붙여넣기] 시트에서 코드를 고쳐 적었으면 그쪽을 따른다(이름 칸의 계산값이 옛것이어도)
  const edited = rows.map((r) => (String(r[0]) === '10101' && r[1] === 'VJVD-KPWM' ? ['10101', 'aaaabbbb'] : r));
  assert.equal(W.readSchoolCodeSheet(edited).codes.get('1-1-1'), 'AAAA-BBBB');

  // 빈 양식: 학생이 없고, 대조표가 아닌 파일(그냥 명렬표·프로그램 양식)은 대조표로 보지 않는다
  const blank = W.readSchoolCodeSheet(await R.bufferToRows(toBuffer(W.buildSchoolCodeSheet({}))));
  assert.deepEqual([blank.match, blank.students.length, blank.codes.size], [true, 0, 0]);
  assert.equal(W.readSchoolCodeSheet([['학년', '반', '번호', '이름'], ['1', '1', '1', '김하늘']]).match, false);
  assert.equal(W.readSchoolCodeSheet(await R.bufferToRows(toBuffer(W.buildTemplate({ anon: true })))).match, false);
  assert.equal(W.readSchoolCodeSheet(await R.bufferToRows(toBuffer(W.buildCodeSheet({ codes: [{ number: 1, code: 'VJVD-KPWM' }] })))).match, false); // 모집별 번호 대조표
});

// ── 대조표의 수식을 직접 계산해 본다(엑셀 없이): 파일에 적힌 수식 글자를 읽어 IF·OR·IFERROR·VLOOKUP 을 그대로 푼다 ──
function openBook(u8) {
  const xml = Buffer.from(u8).toString('utf8'); // 압축하지 않은 묶음이라 XML 이 그대로 들어 있다
  const un = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const names = [...xml.matchAll(/<sheet name="([^"]*)"/g)].map((m) => un(m[1]));
  const sheets = new Map();
  [...xml.matchAll(/<worksheet[\s\S]*?<\/worksheet>/g)].forEach((m, i) => {
    const cells = new Map();
    for (const c of m[0].matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const body = c[3] || '', f = /<f>([\s\S]*?)<\/f>/.exec(body), v = /<v>([\s\S]*?)<\/v>/.exec(body), t = /<t[^>]*>([\s\S]*?)<\/t>/.exec(body);
      cells.set(c[1], f ? { f: un(f[1]), cached: v ? un(v[1]) : '' } : { v: t ? un(t[1]) : v ? Number(v[1]) : '' });
    }
    sheets.set(names[i], cells);
  });
  const NA = new Error('#N/A');
  const calc = (sheet, ref, depth = 0) => {
    const cell = sheets.get(sheet).get(ref);
    if (!cell) return '';
    if (!cell.f) return cell.v;
    if (depth > 20) throw new Error('순환');
    const src = cell.f; let p = 0;
    const peek = () => src[p], eat = (ch) => { if (src[p] !== ch) throw new Error(`수식 ${src} 의 ${p}번째: ${ch} 가 와야 한다`); p++; };
    const skipExpr = () => { let d = 0, q = false; for (; p < src.length; p++) { const ch = src[p]; if (ch === '"') q = !q; else if (!q && ch === '(') d++; else if (!q && ch === ')') { if (!d) return; d--; } else if (!q && ch === ',' && !d) return; } };
    const prim = () => {
      if (peek() === '"') { let s = ''; p++; while (src[p] !== '"') s += src[p++]; p++; return s; }
      if (peek() === '(') { p++; const v = expr(); eat(')'); return v; }
      if (peek() === "'") { const m = /^'([^']+)'!([A-Z]+):([A-Z]+)/.exec(src.slice(p)); p += m[0].length; return { range: m[1], from: m[2], to: m[3] }; }
      let m = /^\d+/.exec(src.slice(p)); if (m) { p += m[0].length; return Number(m[0]); }
      m = /^(IFERROR|IF|OR|VLOOKUP|FALSE)\b/.exec(src.slice(p));
      if (m) {
        p += m[0].length;
        if (m[1] === 'FALSE') return false;
        eat('(');
        if (m[1] === 'IF') { const c = expr(); eat(','); let out; if (c) { out = expr(); eat(','); skipExpr(); } else { skipExpr(); eat(','); out = expr(); } eat(')'); return out; }
        if (m[1] === 'IFERROR') { const at = p; let out; try { out = expr(); eat(','); skipExpr(); } catch (e) { if (e !== NA) throw e; p = at; skipExpr(); eat(','); out = expr(); } eat(')'); return out; }
        if (m[1] === 'OR') { let any = false; for (;;) { if (expr()) any = true; if (peek() === ',') p++; else break; } eat(')'); return any; }
        const key = expr(); eat(','); const r = expr(); eat(','); const col = expr(); eat(','); expr(); eat(')'); // VLOOKUP: 숫자와 글자는 서로 다른 값으로 본다(엑셀과 같게)
        const table = sheets.get(r.range);
        for (const [cref, c] of table) { if (cref.replace(/\d+/, '') !== r.from) continue; if (c.v === key) return (table.get(String.fromCharCode(r.from.charCodeAt(0) + col - 1) + cref.replace(/\D+/, '')) || { v: '' }).v; }
        throw NA;
      }
      m = /^[A-Z]+\d+/.exec(src.slice(p)); if (m) { p += m[0].length; return calc(sheet, m[0], depth + 1); }
      throw new Error(`수식 ${src} 의 ${p}번째를 읽지 못했다`);
    };
    const num = (v) => (v === '' ? 0 : Number(v));
    const mul = () => { let v = prim(); while (peek() === '*') { p++; v = num(v) * num(prim()); } return v; };
    const add = () => { let v = mul(); while (peek() === '+') { p++; v = num(v) + num(mul()); } return v; };
    const cat = () => { let v = add(); while (peek() === '&') { p++; v = String(v) + String(add()); } return v; };
    const expr = () => { const v = cat(); if (peek() === '=') { p++; return v === cat(); } return v; };
    const out = expr();
    if (p !== src.length) throw new Error(`수식 ${src} 이 ${p}번째에서 끝나지 않았다`);
    return out;
  };
  return { sheets, calc, set: (sheet, ref, v) => sheets.get(sheet).set(ref, { v }), cached: (sheet, ref) => (sheets.get(sheet).get(ref) || {}).cached };
}

test('학생 대조표의 수식: 적힌 수식을 그대로 계산하면 학번·코드·배정 프로그램이 이름 옆에 맞게 나온다', () => {
  // ① 빈 양식에 선생님이 명단을 적는다 → 학번이 계산되고, 코드·결과는 아직 빈칸
  const blank = openBook(W.buildSchoolCodeSheet({ title: '가상중' }));
  const T = '코드 대조표';
  [[1, 1, 1, '김하늘'], [1, 2, 3, '이바다'], [2, 10, 21, '박구름']].forEach(([g, c, n, name], i) => { blank.set(T, `A${i + 2}`, g); blank.set(T, `B${i + 2}`, c); blank.set(T, `C${i + 2}`, n); blank.set(T, `D${i + 2}`, name); });
  assert.deepEqual([2, 3, 4, 5].map((r) => blank.calc(T, `E${r}`)), [10101, 10203, 21021, '']); // 안 적은 줄은 빈칸
  assert.deepEqual([2, 3, 5].map((r) => [blank.calc(T, `F${r}`), blank.calc(T, `G${r}`)]), [['', ''], ['', ''], ['', '']]);
  // ② [코드 붙여넣기]에 코드를 붙인다(한 줄은 학번이 글자로 붙었다고 치고)
  blank.set('코드 붙여넣기', 'A2', 10203); blank.set('코드 붙여넣기', 'B2', '3U3H-R3YX');
  blank.set('코드 붙여넣기', 'A3', '10101'); blank.set('코드 붙여넣기', 'B3', 'VJVD-KPWM');
  assert.deepEqual([2, 3, 4].map((r) => blank.calc(T, `F${r}`)), ['VJVD-KPWM', '3U3H-R3YX', '']);
  // ③ [결과 붙여넣기]에 결과 엑셀을 붙인다 → 이름 옆에 프로그램
  [[21021, '코딩부'], [10101, '축구부'], [10203, '미배정']].forEach(([no, prog], i) => { blank.set('결과 붙여넣기', `A${i + 2}`, no); blank.set('결과 붙여넣기', `B${i + 2}`, prog); });
  assert.deepEqual([2, 3, 4].map((r) => [blank.calc(T, `D${r}`), blank.calc(T, `G${r}`)]), [['김하늘', '축구부'], ['이바다', '미배정'], ['박구름', '코딩부']]);
  // 다른 모집의 결과로 바꿔 붙이면 그 모집으로 바뀐다
  blank.set('결과 붙여넣기', 'B3', '밴드부');
  assert.equal(blank.calc(T, 'G2'), '밴드부');

  // ④ 찜콩이 채워서 내려 준 대조표: 수식을 계산한 값 = 파일에 미리 적어 둔 값 = 넣은 자료
  const codes = [], results = [];
  for (let c = 1; c <= 4; c++) for (let n = 1; n <= 25; n++) { codes.push({ grade: 1, class: c, number: n, name: `학생${c}-${n}`, code: `C${c}${String(n).padStart(2, '0')}-TEST`.slice(0, 9) }); results.push({ grade: 1, class: c, number: n, program: n % 7 ? `동아리${n % 10}` : '' }); }
  const book = openBook(W.buildSchoolCodeSheet({ codes, results }));
  codes.forEach((s, i) => {
    const r = i + 2;
    assert.equal(book.calc(T, `E${r}`), W.studentNo(s));
    assert.equal(book.calc(T, `F${r}`), s.code);
    assert.equal(book.calc(T, `G${r}`), results[i].program || '미배정');
    assert.deepEqual([book.cached(T, `E${r}`), book.cached(T, `F${r}`), book.cached(T, `G${r}`)], [String(W.studentNo(s)), s.code, results[i].program || '미배정']);
  });
  assert.equal(book.calc(T, `F${codes.length + 2}`), ''); // 명단 아래 빈 줄
});

test('출석부: 엑셀·한글이 같은 쪽 내용을 쓰고, 시수가 많으면 20칸씩 쪽을 나눈다', async () => {
  const H = require('../public/hwpx-form');
  const m = { title: '동아리', teacher: '담당', sessions: 25, blankRows: 2, dates: ['3/10', '3/17'], groups: [
    { name: '축구 <A&B>', place: '운동장', students: [{ no: '10101', name: '김하늘' }, { no: '10102', name: '' }] },
    { name: '밴드', place: '', students: [{ no: '10103', name: '이바다' }] }] };
  const pages = H.attendancePages(m);
  assert.deepEqual(pages.map((p) => [p.name, p.head.length, p.rows.length]), [['축구 <A&B> 출석부 (1~20회)', 24, 4], ['축구 <A&B> 출석부 (21~25회)', 9, 4], ['밴드 출석부 (1~20회)', 24, 3], ['밴드 출석부 (21~25회)', 9, 3]]);
  assert.equal(pages[0].sub, '동아리 · 운동장 · 2명 · 지도교사: 담당');
  assert.deepEqual(pages[0].head.slice(0, 5), ['연번', '학번', '이름', '3/10', '3/17']);
  assert.deepEqual(pages[0].rows[0].slice(0, 3), ['1', '10101', '김하늘']);
  // 엑셀: 프로그램마다 탭 하나(이름에 못 쓰는 글자는 뺀다), 탭 안에서 쪽 나눔 1번씩, 칸이 많아 가로
  const book = W.buildAttendanceBook(pages);
  const rows = await R.bufferToRows(toBuffer(book));
  assert.ok(rows.some((r) => r[0] === '밴드 출석부 (21~25회)'));
  const raw = Buffer.from(book).toString('utf8');
  assert.deepEqual(rows.filter((r) => r[0] === R.SHEET_MARK).map((r) => r[1]), ['축구 <A&B>', '밴드']);
  assert.equal((raw.match(/<rowBreaks count="1"/g) || []).length, 2);
  assert.doesNotMatch(raw, /<rowBreaks count="3"/);
  { const used = new Set(); assert.deepEqual(['1/2학년 [A]:축구*?', "'탁구'", '탁구', 'ㄱ'.repeat(40), 'ㄱ'.repeat(40), ''].map((x) => W.tabName(x, used)), ['1 2학년 A 축구', '탁구', '탁구 (2)', 'ㄱ'.repeat(31), 'ㄱ'.repeat(27) + ' (2)', '출석부']); }
  assert.match(raw, /orientation="landscape"/);
  // 한글: mimetype 이 맨 앞, 특수문자는 안전하게, 둘째 쪽부터 쪽 나눔
  const hwpx = Buffer.from(H.buildAttendanceHwpx(m));
  assert.equal(hwpx.toString('latin1', 30, 38), 'mimetype');
  const text = hwpx.toString('utf8');
  assert.ok(text.includes('축구 &lt;A&amp;B&gt; 출석부 (1~20회)'));
  assert.ok(!text.includes('<A&B>'));
  assert.equal(text.split('pageBreak="1"').length - 1, 3);
  assert.ok(text.includes('김하늘'));
});

test('자유학기 출석부: 월2,3 은 9회 17차시로 날짜가 채워지고, 2026년 양식(결재란 · 학교/기간/담당 · 25줄 · 줄무늬) 세로 한 장', () => {
  const days = W.lessonDates('2026-03-04', '수2,3', 17); // 그 주의 아무 날을 넣어도 그 주 수요일부터
  assert.deepEqual([days.length, days[0].full, days[8].full, days[8].hours], [9, '2026.3.4', '2026.4.29', 1]);
  assert.equal(W.lessonDates('2026-03-04', '월5,6', 17)[0].date, '3/2');
  assert.equal(W.lessonDates('', '월2,3', 17)[0].date, '');
  const sh = W.rollSheet({ program: '탁구 1기', school: '가상중학교', info: '1기 주제선택2', days, blankRows: 2, students: [{ grade: 1, class: 2, number: 3, name: '가상' }] });
  assert.equal(sh.rows.length, 6 + 25); // 양식처럼 적어도 25줄
  assert.deepEqual(sh.rows[0].map((c) => c.v).filter(Boolean), ['자유학기 ( 탁구 1기 ) 출석부', '결\n재', '담당', '부장', '교감']);
  assert.match(sh.rows[2][0].v, /^학교 : 가상중학교 +기간 : 2026\.3\.4 ∼ 2026\.4\.29 +\(9회 17차시\)$/);
  assert.match(sh.rows[3][0].v, /^담당 : +\(인\) +1기 주제선택2 · 1명$/);
  assert.deepEqual(sh.rows[4].map((c) => c.v).filter(Boolean), ['연번', '학년', '반', '번호', '이름', '차시', ...Array.from({ length: 17 }, (_, i) => i + 1), '비고']);
  assert.deepEqual([sh.rows[5][5].v, sh.rows[5][6].v, sh.rows[5][22].v], ['날짜', '3/4', '4/29']);
  assert.deepEqual(sh.rows[6].slice(0, 5).map((c) => c.v), [1, 1, 2, 3, '가상']);
  assert.equal(sh.rows[7][0].s, W.STYLE.boxAlt); assert.equal(sh.rows[8][0].s, W.STYLE.box); // 한 줄 건너 옅은 색
  assert.deepEqual([sh.rows[6][4].s, sh.rows[7][4].s], [W.STYLE.boxTextC, W.STYLE.boxAlt]); { const two = W.rollSheet({ program: '가', days, students: [{ grade: 1, class: 1, number: 1, name: '가' }, { grade: 1, class: 1, number: 2, name: '나' }] }); assert.equal(two.rows[7][4].s, W.STYLE.boxTextAlt); } // 이름 칸은 흰 줄 · 옅은 줄 모두 가운데 맞춤(왔다 갔다 하지 않게)
  { const xml = new TextDecoder().decode(W.buildXlsx([sh])); const xfs = xml.slice(xml.indexOf('<cellXfs'), xml.indexOf('</cellXfs>')).split('<xf ').slice(1); assert.equal(xfs.length, 15); for (const k of [W.STYLE.boxTextC, W.STYLE.boxTextAlt, W.STYLE.box, W.STYLE.boxAlt]) assert.match(xfs[k], /horizontal="center"/); }
  assert.ok(sh.print && sh.onePage && !sh.landscape); // A4 세로 한 쪽
  for (const [r1, c1, r2, c2] of sh.merges) assert.ok(r1 <= r2 && c1 <= c2 && c2 < sh.widths.length && r2 < sh.rows.length);
  const cells = new Set(); // 합친 칸끼리 겹치면 엑셀이 파일을 열지 못한다
  for (const [r1, c1, r2, c2] of sh.merges) for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) { assert.ok(!cells.has(r + '|' + c), r + '|' + c); cells.add(r + '|' + c); }
});
