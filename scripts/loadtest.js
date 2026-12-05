'use strict';
/**
 * 동시 사용 시험 (가상 데이터 전용).
 *   node scripts/loadtest.js [학생수=200]
 * 실제 서버 프로세스를 임시 폴더의 파일 DB로 띄우고, 가상 학생이 동시에 시작하는
 * 로그인 / 조회 / 제출 / 재시도 / 결과 조회 시나리오와 통합 시나리오를 측정한다.
 * 한 대의 컴퓨터 안(loopback)에서 잰 값이며, 학교망·실제 기기 성능을 보장하지 않는다.
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const N = Number(process.argv[2] || 200);
const PROGRAMS = 8;
const PORT = 3900 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;

// 가상 학생마다 다른 접속 주소: 실제로는 학생마다 기기(주소)가 다르다. 서버는 TRUST_PROXY=1 로 띄워 터널 뒤처럼 이 주소를 쓴다.
let ipSeq = 0;
function client() {
  let cookie = '';
  const n = ++ipSeq;
  const ip = `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`;
  return async (method, p, body) => {
    const res = await fetch(BASE + p, {
      method,
      headers: { 'X-Forwarded-For': ip, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie();
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    const type = res.headers.get('content-type') || '';
    return { status: res.status, data: type.includes('json') ? await res.json() : await res.text() };
  };
}

const report = [];
async function phase(name, tasks) {
  const lat = [];
  let errors = 0;
  const samples = [];
  const t0 = performance.now();
  const results = await Promise.all(tasks.map(async (fn) => {
    const s = performance.now();
    try {
      const r = await fn();
      lat.push(performance.now() - s);
      if (r && r.status >= 400) { errors++; if (samples.length < 3) samples.push(r.status + ' ' + JSON.stringify(r.data).slice(0, 160)); }
      return r;
    } catch (e) {
      errors++;
      if (samples.length < 3) samples.push('연결 실패 ' + String(e.cause || e).slice(0, 160));
      return { status: 0, error: String(e) };
    }
  }));
  const wall = performance.now() - t0;
  lat.sort((a, b) => a - b);
  const q = (p) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(lat.length * p))] : NaN);
  const row = { 시나리오: name, 요청수: tasks.length, 오류: errors, 'p50(ms)': q(0.5).toFixed(0), 'p95(ms)': q(0.95).toFixed(0), '최대(ms)': q(1).toFixed(0), '전체(ms)': wall.toFixed(0) };
  report.push(row);
  if (samples.length && !name.startsWith('체험: 동시에')) console.log('  · ' + name + ' 오류 예: ' + samples.join(' | '));
  return results;
}
const rid = (tag, i) => `load-${tag}-${String(i).padStart(5, '0')}`;
const check = (cond, msg) => { if (!cond) { failures.push(msg); console.error('  ✖ ' + msg); } else console.log('  ✔ ' + msg); };
const failures = [];

async function prepareRound(teacher, title, n) {
  const id = (await teacher('POST', '/api/teacher/rounds', { title, year: 2026 })).data.id;
  const per = Math.ceil(n / 8);
  const csv = '학년,반,번호,이름\n' + Array.from({ length: n }, (_, i) => `1,${1 + Math.floor(i / per)},${1 + (i % per)},가상학생${i + 1}`).join('\n');
  await teacher('PUT', `/api/teacher/rounds/${id}/roster`, { csv });
  const targets = Array.from({ length: PROGRAMS }, (_, i) => Math.floor(n / PROGRAMS) + (i < n % PROGRAMS ? 1 : 0));
  await teacher('PUT', `/api/teacher/rounds/${id}/programs`, { programs: targets.map((t, i) => ({ name: `프로그램${i + 1}`, description: '가상', place: '', target: t, maxCapacity: null })) });
  const codes = (await teacher('POST', `/api/teacher/rounds/${id}/codes`, { mode: 'missing' })).data.codes;
  const open = await teacher('POST', `/api/teacher/rounds/${id}/open`, {});
  if (open.status !== 200) throw new Error('open failed: ' + JSON.stringify(open.data));
  const d = (await teacher('GET', `/api/teacher/rounds/${id}`)).data;
  return { id, codes, slug: d.joinUrl.split('/r/')[1], programs: d.programs.map((p) => p.id) };
}
// 인기 프로그램에 쏠리는 지망 (프로그램8 은 희망 0명)
function prefsFor(i, programs) {
  const pool = programs.slice(0, -1);
  const a = pool[(i * i) % 3];
  const b = pool[3 + (i % 4)];
  const c = pool[(i + 1) % 3 === (i * i) % 3 ? 2 - ((i * i) % 3 === 2 ? 2 : 0) : (i + 1) % 3];
  const list = [a, b];
  if (c !== a && i % 2) list.push(c);
  return i % 5 === 0 ? [a] : list;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sps-load-'));
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'start.js')], { env: { ...process.env, DATA_DIR: dir, PORT: String(PORT), HOST: '127.0.0.1', CODE_ONLY: '0', TRUST_PROXY: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (b) => String(b).includes('교사용 화면') && resolve());
    server.on('exit', (c) => reject(new Error('server exited ' + c)));
  });
  try {
    const teacher = client();
    await teacher('POST', '/api/teacher/signup', { schoolName: '가상부하시험중', name: '시험교사', loginId: 'loadtest', password: 'load-pw-test-1234' });

    console.log(`\n[1] 단계별 동시 시작 — 가상 학생 ${N}명, 프로그램 ${PROGRAMS}개`);
    const R = await prepareRound(teacher, '부하시험-단계별', N);
    const students = R.codes.map(() => client());
    const login = (c, s, slug) => c('POST', '/api/student/login', { slug, grade: s.grade, class: s.class, number: s.number, code: s.code });

    await phase('화면 열기(QR 접속 페이지+정적 파일 3개)', students.flatMap(() => [`/r/${R.slug}`, '/static/app.css', '/static/common.js', '/static/student.js'].map((p) => () => fetch(BASE + p).then(async (r) => (await r.arrayBuffer(), { status: r.status })))));
    const logins = await phase('동시 로그인', students.map((c, i) => () => login(c, R.codes[i], R.slug)));
    await phase('동시 내 정보 조회', students.map((c) => () => c('GET', '/api/student/me')));
    const bodies = students.map((_, i) => ({ prefs: prefsFor(i, R.programs), requestId: rid('s', i), baseVersion: 0 }));
    const submits = await phase('동시 희망 제출', students.map((c, i) => () => c('POST', '/api/student/application', bodies[i])));
    const retries = await phase('같은 요청 재전송(중복 클릭·재시도)', students.map((c, i) => () => c('POST', '/api/student/application', bodies[i])));
    const edits = await phase('동시 수정(4명 중 1명)', students.filter((_, i) => i % 4 === 0).map((c, k) => () => c('POST', '/api/student/application', { prefs: prefsFor(k * 4 + 1, R.programs), requestId: rid('e', k), baseVersion: 1 })));

    let d = (await teacher('GET', `/api/teacher/rounds/${R.id}`)).data;
    check(logins.every((r) => r.status === 200), `로그인 ${N}건 모두 성공`);
    check(submits.every((r) => r.status === 200 && r.data.receipt), `제출 ${N}건 모두 접수번호 수신`);
    check(new Set(submits.map((r) => r.data.receipt)).size === N, '접수번호 중복 없음');
    check(retries.every((r, i) => r.status === 200 && r.data.replayed && r.data.receipt === submits[i].data.receipt), '재전송은 모두 원래 접수 결과를 반환(새 접수 없음)');
    check(edits.every((r) => r.status === 200 && r.data.version === 2), '수정 요청 모두 버전 2로 반영');
    check(d.students.filter((s) => s.app).length === N, `서버에 유효 신청 ${N}건 (유실 0)`);
    check(d.students.every((s, i) => JSON.stringify(s.app.prefs) === JSON.stringify(i % 4 === 0 ? prefsFor(i + 1, R.programs) : bodies[i].prefs)), '저장된 내용이 각 학생이 마지막으로 보낸 내용과 일치(중복·뒤섞임 0)');

    await teacher('POST', `/api/teacher/rounds/${R.id}/close`, {});
    const alloc = await phase('배정하기 버튼 3번 동시 클릭', [1, 2, 3].map(() => () => teacher('POST', `/api/teacher/rounds/${R.id}/allocate`, {})));
    check(new Set(alloc.map((r) => r.data.runId)).size === 1, '동시 클릭에도 배정 실행은 1개');
    const hidden = await phase('공개 전 결과 조회', students.map((c) => () => c('GET', '/api/student/me')));
    check(hidden.every((r) => r.data.result === null), '공개 전에는 어떤 학생에게도 결과가 보이지 않음');
    await teacher('POST', `/api/teacher/rounds/${R.id}/publish`, { runId: alloc[0].data.runId });
    const results = await phase('동시 결과 조회', students.map((c) => () => c('GET', '/api/student/me')));
    d = (await teacher('GET', `/api/teacher/rounds/${R.id}`)).data;
    const nameOf = new Map(d.programs.map((p) => [p.id, p.name]));
    check(d.run.verification.ok, '배정 검증 통과(전원 1개·목표 인원·참여 제한)');
    check(results.every((r, i) => r.status === 200 && r.data.result && r.data.result.programName === nameOf.get(d.students.find((s) => s.name === r.data.student.name).result.programId)), '모든 학생이 본인의 결과만 정확히 조회');
    const counts = new Map();
    for (const s of d.students) counts.set(s.result.programId, (counts.get(s.result.programId) || 0) + 1);
    check(d.programs.every((p) => counts.get(p.id) === p.target), '희망 0명 프로그램 포함 모든 프로그램이 목표 인원 충족');

    console.log(`\n[2] 통합 시나리오 — ${N}명이 동시에 접속→로그인→조회→제출→확인`);
    const R2 = await prepareRound(teacher, '부하시험-통합', N);
    const flow = await phase('통합(학생 1명당 요청 5개)', R2.codes.map((s, i) => async () => {
      const c = client();
      await fetch(`${BASE}/r/${R2.slug}`).then((r) => r.arrayBuffer());
      const a = await login(c, s, R2.slug);
      const b = await c('GET', '/api/student/me');
      const s1 = await c('POST', '/api/student/application', { prefs: prefsFor(i, R2.programs), requestId: rid('f', i), baseVersion: 0 });
      const m = await c('GET', '/api/student/me');
      const ok = a.status === 200 && b.status === 200 && s1.status === 200 && m.data.application && m.data.application.receipt === s1.data.receipt;
      return { status: ok ? 200 : 500 };
    }));
    check(flow.every((r) => r.status === 200), `통합 흐름 ${N}명 모두 접수 완료 확인`);
    const d2 = (await teacher('GET', `/api/teacher/rounds/${R2.id}`)).data;
    check(d2.students.filter((s) => s.app).length === N, `통합: 서버에 유효 신청 ${N}건`);

    // ── 선착순: 인기 프로그램에 여러 명이 동시에 몰린다 ──
    const prepareFcfs = async (title, mode, targets) => {
      const id = (await teacher('POST', '/api/teacher/rounds', { title, year: 2026 })).data.id;
      const per = Math.ceil(N / 8);
      const csv = '학년,반,번호,이름\n' + Array.from({ length: N }, (_, i) => `1,${1 + Math.floor(i / per)},${1 + (i % per)},가상학생${i + 1}`).join('\n');
      await teacher('PUT', `/api/teacher/rounds/${id}/roster`, { csv });
      await teacher('PUT', `/api/teacher/rounds/${id}/programs`, { programs: targets.map((t, i) => ({ name: `프로그램${i + 1}`, description: '가상', place: '', target: t, maxCapacity: null })) });
      const m = await teacher('PUT', `/api/teacher/rounds/${id}/mode`, { mode });
      if (m.status !== 200) throw new Error('mode failed: ' + JSON.stringify(m.data));
      const open = await teacher('POST', `/api/teacher/rounds/${id}/open`, {});
      if (open.status !== 200) throw new Error('open failed: ' + JSON.stringify(open.data));
      const d = (await teacher('GET', `/api/teacher/rounds/${id}`)).data;
      return { id, slug: d.joinUrl.split('/r/')[1], key: d.round.groupKey, programs: d.programs.map((p) => p.id), students: d.students };
    };
    const nameLogin = (c, st, slug) => c('POST', '/api/student/login', { slug, grade: st.grade, class: st.class, number: st.number, name: st.name });
    const seatCounts = (d) => { const m = new Map(); for (const st of d.students) if (st.app && st.app.prefs.length) m.set(st.app.prefs[0], (m.get(st.app.prefs[0]) || 0) + 1); return m; };
    const rest = (n, k) => Array.from({ length: k }, (_, i) => Math.floor(n / k) + (i < n % k ? 1 : 0));

    console.log(`
[3] 선착순(하나 누르기) — ${N}명이 같은 순간에 정원 10명 프로그램을 누른다`);
    const F = await prepareFcfs('부하시험-선착순', 'FCFS', [10, ...rest(N, 7)]);
    const fc = F.students.map(() => client());
    const flog = await phase('선착순: 동시 로그인(학번+이름)', fc.map((c, i) => () => nameLogin(c, F.students[i], F.slug)));
    await phase('선착순: 동시 화면 조회', fc.map((c) => () => c('GET', `/api/student/group/${F.key}`)));
    const rush = await phase('선착순: 같은 프로그램 동시 신청', fc.map((c, i) => () => c('POST', `/api/student/group/${F.key}/apply`, { picks: [{ slug: F.slug, programId: F.programs[0] }], requestId: rid('r', i) })));
    const won = rush.filter((r) => r.status === 200 && r.data.outcomes[0].ok);
    const lost = rush.filter((r) => r.status === 200 && !r.data.outcomes[0].ok);
    check(flog.every((r) => r.status === 200), `선착순 로그인 ${N}건 모두 성공`);
    check(rush.every((r) => r.status === 200), '동시 신청에 서버 오류·거절 응답 0건');
    check(won.length === 10, `정원 10명에 정확히 10명만 들어감(들어간 수 ${won.length})`);
    check(lost.every((r) => String(r.data.outcomes[0].code).startsWith('SEAT_')), `나머지 ${lost.length}명은 모두 "자리 없음"으로 안내`);
    const again = await phase('선착순: 못 들어간 학생들이 동시에 다른 곳 신청', rush.map((r, i) => (r.data.outcomes[0].ok ? null : () => fc[i]('POST', `/api/student/group/${F.key}/apply`, { picks: [{ slug: F.slug, programId: F.programs[1 + (i % 7)] }], requestId: rid('a', i) }))).filter(Boolean));
    const retryOk = await phase('선착순: 같은 요청 재전송', rush.slice(0, 50).map((r, i) => () => fc[i]('POST', `/api/student/group/${F.key}/apply`, { picks: [{ slug: F.slug, programId: F.programs[0] }], requestId: rid('r', i) })));
    check(retryOk.every((r) => r.status === 200), '재전송에도 오류 0건');
    let fd = (await teacher('GET', `/api/teacher/rounds/${F.id}`)).data;
    let cnt = seatCounts(fd);
    check(fd.programs.every((p) => (cnt.get(p.id) || 0) <= p.target), '어느 프로그램도 정원 초과 없음');
    check((cnt.get(F.programs[0]) || 0) === 10, '인기 프로그램은 딱 10명');
    const placed = fd.students.filter((st) => st.app && st.app.prefs.length).length;
    check(placed === 10 + again.filter((r) => r.status === 200 && r.data.outcomes[0].ok).length, `서버에 남은 신청 수 = 실제로 자리를 잡은 수(${placed}명, 유실·중복 0)`);

    console.log(`
[4] 선착순 1~3지망 — ${N}명이 같은 순간에 1·2·3지망을 낸다(세 곳 합쳐 30자리)`);
    const K = await prepareFcfs('부하시험-1~3지망', 'RANKED', [10, 10, 10, ...rest(N, 5)]);
    const kc = K.students.map(() => client());
    await phase('1~3지망: 동시 로그인', kc.map((c, i) => () => nameLogin(c, K.students[i], K.slug)));
    const ranked = await phase('1~3지망: 동시 신청', kc.map((c, i) => () => c('POST', `/api/student/group/${K.key}/apply-ranked`, { slug: K.slug, prefs: [K.programs[i % 3], K.programs[(i + 1) % 3], K.programs[(i + 2) % 3]], requestId: rid('k', i) })));
    check(ranked.every((r) => r.status === 200), '동시 1~3지망 신청에 서버 오류 0건');
    const kOk = ranked.filter((r) => r.data.ok);
    check(kOk.length === 30, `세 곳 30자리에 정확히 30명(${kOk.length}명)`);
    check(ranked.filter((r) => !r.data.ok).every((r) => r.data.tried.length === 3), '못 들어간 학생은 세 곳 모두 시도한 뒤 안내받음');
    const kd = (await teacher('GET', `/api/teacher/rounds/${K.id}`)).data;
    const kcnt = seatCounts(kd);
    check(K.programs.slice(0, 3).every((p) => kcnt.get(p) === 10), '세 프로그램 모두 정확히 10명, 초과 없음');

    console.log('');
    console.log('[5] 누구나 체험 — ' + N + '명이 동시에 학번·이름을 정해 들어오고(명단 없음) 바로 선착순 신청, 자리보다 20명 더 몰림');
    const oid = (await teacher('POST', '/api/teacher/rounds', { title: '부하시험-누구나 체험', year: 2026 })).data.id;
    const OR = '/api/teacher/rounds/' + oid;
    await teacher('PUT', OR + '/programs', { programs: [10, ...rest(N - 10, 7)].map((t, i) => ({ name: '프로그램' + (i + 1), description: '가상', place: '', target: t, maxCapacity: null })) });
    await teacher('PUT', OR + '/mode', { mode: 'FCFS' });
    await teacher('PUT', OR + '/auth', { authMode: 'OPEN' });
    const oo = await teacher('POST', OR + '/open', {});
    if (oo.status !== 200) throw new Error('open failed: ' + JSON.stringify(oo.data));
    const od = (await teacher('GET', OR)).data;
    const oslug = od.joinUrl.split('/r/')[1];
    const okey = od.round.groupKey;
    const joiners = Array.from({ length: N + 20 }, () => client());
    const joined = await phase('체험: 동시에 학번·이름 정해 들어오기', joiners.map((c, i) => () => c('POST', '/api/student/login', { slug: oslug, grade: 1 + Math.floor(i / 300), class: 1 + Math.floor((i % 300) / 30), number: 1 + (i % 30), name: '체험' + (i + 1) })));
    const inn = joined.filter((r) => r.status === 200).length;
    check(joined.every((r) => r.status === 200 || (r.status === 409 && r.data.error.code === 'FULL')), '들어오기에 서버 오류 0건(넘친 사람은 "자리가 모두 찼습니다")');
    check(inn === N, '자리 ' + N + '개에 정확히 ' + N + '명이 들어옴(들어온 수 ' + inn + ')');
    const oclaim = await phase('체험: 들어오자마자 같은 프로그램 동시 신청', joiners.map((c, i) => (joined[i].status === 200 ? () => c('POST', '/api/student/group/' + okey + '/apply', { picks: [{ slug: oslug, programId: od.programs[0].id }], requestId: rid('o', i) }) : null)).filter(Boolean));
    check(oclaim.every((r) => r.status === 200), '체험 신청에 서버 오류 0건');
    check(oclaim.filter((r) => r.data.outcomes[0].ok).length === 10, '정원 10명 프로그램에 정확히 10명');
    const od2 = (await teacher('GET', OR)).data;
    check(od2.students.length === N && new Set(od2.students.map((s) => s.grade + '-' + s.class + '-' + s.number)).size === N, '명단 ' + N + '명, 같은 번호 중복 0');

    console.log('');
    console.table(report);
    const mem = process.memoryUsage();
    console.log(`환경: ${os.cpus()[0].model.trim()} × ${os.cpus().length}코어, RAM ${(os.totalmem() / 2 ** 30).toFixed(0)}GB, ${os.platform()} ${os.release()}, Node ${process.version}`);
    console.log(`서버: 단일 Node 프로세스 + SQLite 파일 DB(WAL, synchronous=FULL), 같은 컴퓨터의 loopback. 시험 클라이언트 메모리 ${(mem.rss / 2 ** 20).toFixed(0)}MB`);
    console.log(failures.length ? `\n실패 ${failures.length}건` : '\n모든 확인 항목 통과');
    process.exitCode = failures.length ? 1 : 0;
  } finally {
    server.kill();
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
