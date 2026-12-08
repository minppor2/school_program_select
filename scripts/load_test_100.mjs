/**
 * 찜콩 100명 동시 접속 · 선착순 자리 다툼(Race Condition) 부하 테스트 (Node.js 22+)
 *
 * 실행:  node scripts/load_test_100.mjs
 *   CONCURRENCY=100  CAPACITY=16  TIMEOUT_MS=15000  PORT=3009  로 바꿀 수 있다.
 *
 * 운영 서버나 쓰고 있는 서버(3000)는 건드리지 않는다. 이 스크립트가 빈 임시 자료 폴더로 서버를 따로 띄우고(127.0.0.1),
 * 가짜 학교·가짜 학번 100개(1-1-1 ~ 1-4-25)·선착순 모집을 만든 뒤 끝나면 서버와 자료를 지운다. 이름은 어디에도 넣지 않는다.
 *
 * 이 프로젝트의 실제 API:
 *   학생 입장      POST /api/student/login             { slug, code }            → 세션 쿠키(Set-Cookie)
 *   선착순 신청    POST /api/student/group/:key/apply  { picks:[{slug,programId}], requestId } → { outcomes:[{ ok, code, message }] }
 *   (HTTP 200 이어도 outcomes[0].ok 가 false 면 "자리가 찼다"는 뜻이다. 성공 수는 ok 로 센다.)
 */
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = {
  port: Number(process.env.PORT || 3009),
  concurrency: Number(process.env.CONCURRENCY || 100),
  capacity: Number(process.env.CAPACITY || 16), // 모두가 몰리는 인기 프로그램의 정원
  timeoutMs: Number(process.env.TIMEOUT_MS || 15000),
};
const BASE = `http://127.0.0.1:${CONFIG.port}`;
if (CONFIG.port === 3000) throw new Error('3000번은 쓰고 있는 서버입니다. 다른 포트를 쓰세요.');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function timedFetch(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG.timeoutMs);
  const start = performance.now();
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    const ms = Math.round(performance.now() - start);
    let json = null;
    try { json = JSON.parse(text); } catch { /* JSON 이 아니면 그대로 */ }
    return { ok: res.ok, status: res.status, ms, json, text, cookies: res.headers.getSetCookie(), error: null };
  } catch (err) {
    return { ok: false, status: 0, ms: Math.round(performance.now() - start), json: null, text: '', cookies: [], error: err.name === 'AbortError' ? 'TIMEOUT' : err.name || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

/** 쿠키를 들고 다니는 교사 세션 */
function session() {
  let cookie = '';
  return async (method, p, body) => {
    const r = await timedFetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
    if (r.cookies.length) cookie = r.cookies.map((c) => c.split(';')[0]).join('; ');
    if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${r.text.slice(0, 200)}`);
    return r.json;
  };
}

/** 가짜 학교와 선착순 모집 만들기: 학번 N개, 인기 프로그램(정원 capacity) + 나머지 자리 */
async function setup() {
  const t = session();
  await t('POST', '/api/teacher/signup', { schoolName: '부하시험 가상학교', name: '가상교사', loginId: 'load' + Date.now().toString(36), password: randomBytes(12).toString('base64url') + 'aA1' });
  const numbers = Array.from({ length: CONFIG.concurrency }, (_, i) => ({ grade: 1, class: Math.floor(i / 25) + 1, number: (i % 25) + 1 }));
  await t('PUT', '/api/teacher/school/numbers', { students: numbers });
  const codes = (await t('POST', '/api/teacher/school/codes', { mode: 'missing' })).codes;
  const id = (await t('POST', '/api/teacher/rounds', { title: '부하시험 선착순', year: new Date().getFullYear(), grade: 0 })).id;
  const R = `/api/teacher/rounds/${id}`;
  await t('PUT', `${R}/mode`, { mode: 'FCFS' });
  await t('PUT', `${R}/school-students`, { students: numbers });
  // 나머지 자리: 모두 합쳐 학생 수와 같게(선착순은 자리가 모자라면 접수를 시작할 수 없다)
  const rest = CONFIG.concurrency - CONFIG.capacity, others = Math.max(1, Math.ceil(rest / 14));
  const programs = [{ name: '인기반', target: CONFIG.capacity }, ...Array.from({ length: others }, (_, i) => ({ name: `나머지${i + 1}반`, target: Math.floor(rest / others) + (i < rest % others ? 1 : 0) }))];
  await t('PUT', `${R}/programs`, { programs });
  await t('POST', `${R}/open`, {});
  const d = await t('GET', R);
  const row = (await t('GET', '/api/teacher/rounds')).rounds.find((r) => r.id === id);
  return { t, R, slug: row.slug, groupKey: row.groupKey, programs: d.programs, codes };
}

async function runSingleStudent(env, student, index, programId, tag) {
  // 1) 입장: 코드만 넣는다(학교 공통 코드). 세션은 쿠키로 받는다
  let cookie = student.cookie;
  let loginMs = 0;
  if (!cookie) {
    const loginRes = await timedFetch(`${BASE}/api/student/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slug: env.slug, code: student.code }) });
    loginMs = loginRes.ms;
    if (!loginRes.ok) return { index, phase: 'login', status: loginRes.status, ms: loginRes.ms, error: loginRes.error, message: loginRes.json?.error?.message || loginRes.text.slice(0, 120) };
    cookie = student.cookie = loginRes.cookies.map((c) => c.split(';')[0]).join('; ');
  }
  // 2) 선착순 신청
  const applyRes = await timedFetch(`${BASE}/api/student/group/${env.groupKey}/apply`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ picks: [{ slug: env.slug, programId }], requestId: `load-${tag}-${String(index).padStart(4, '0')}-${randomBytes(4).toString('hex')}` }) });
  const out = applyRes.json?.outcomes?.[0];
  return { index, phase: 'apply', status: applyRes.status, ms: loginMs + applyRes.ms, applyMs: applyRes.ms, error: applyRes.error,
    won: applyRes.ok && !!out?.ok, code: out?.code || (applyRes.ok ? '' : applyRes.json?.error?.code || ''), message: out?.message || applyRes.json?.error?.message || applyRes.text.slice(0, 120) };
}

const percentile = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0);
function summarize(title, results, wallMs) {
  const status = {}, reasons = {};
  for (const r of results) {
    const k = r.error ? `ERR:${r.error}` : `${r.phase}:HTTP ${r.status}`;
    status[k] = (status[k] || 0) + 1;
    if (r.phase === 'apply' && !r.won && !r.error) reasons[r.code || r.message] = (reasons[r.code || r.message] || 0) + 1;
  }
  const times = results.map((r) => r.ms).sort((a, b) => a - b);
  const s = {
    wallMs, avg: Math.round(times.reduce((a, b) => a + b, 0) / times.length), p50: percentile(times, 50), p95: percentile(times, 95), max: times[times.length - 1],
    won: results.filter((r) => r.won).length, http5xx: results.filter((r) => r.status >= 500).length, timeouts: results.filter((r) => r.error === 'TIMEOUT').length,
    netErrors: results.filter((r) => r.error && r.error !== 'TIMEOUT').length, loginFailed: results.filter((r) => r.phase === 'login').length,
    locked: results.filter((r) => /SQLITE_BUSY|database is locked/i.test(r.message || '')).length,
  };
  console.log(`\n── ${title} ──`);
  console.log(`동시 요청 ${results.length}건 · 전체 ${wallMs} ms · 왕복 평균 ${s.avg} ms / 중간 ${s.p50} ms / p95 ${s.p95} ms / 최대 ${s.max} ms`);
  console.log('응답 종류:', status);
  if (Object.keys(reasons).length) console.log('자리를 못 잡은 이유:', reasons);
  console.log(`5xx ${s.http5xx}건 · 타임아웃 ${s.timeouts}건 · 연결 오류 ${s.netErrors}건 · DB 잠금 오류 ${s.locked}건 · 입장 실패 ${s.loginFailed}건`);
  return s;
}

async function main() {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'jjim-load-'));
  const env = { ...process.env, PORT: String(CONFIG.port), HOST: '127.0.0.1', DATA_DIR: data };
  for (const k of ['CODE_ONLY', 'SIGNUP_CODE', 'AUTO_DELETE_DAYS', 'TRUST_PROXY', 'PUBLIC_BASE_URL']) delete env[k];
  let log = '';
  const srv = spawn(process.execPath, ['src/start.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', (b) => { log += b; });
  srv.stderr.on('data', (b) => { log += b; });
  let fail = 0;
  const check = (name, ok, extra = '') => { if (!ok) fail++; console.log(`${ok ? '  ✔' : '  ✘'} ${name}${extra ? ' — ' + extra : ''}`); };
  try {
    let up = false;
    for (let i = 0; i < 80 && !up; i++) { up = await fetch(BASE + '/api/teacher/me').then((r) => r.ok).catch(() => false); if (!up) await sleep(250); }
    if (!up) throw new Error('격리 서버가 뜨지 않았습니다\n' + log.slice(-600));
    console.log(`=== 찜콩 ${CONFIG.concurrency}명 동시 선착순 부하 테스트 ===`);
    console.log(`격리 서버 ${BASE} (임시 자료 ${data}) · 가짜 학번 ${CONFIG.concurrency}개 · 인기반 정원 ${CONFIG.capacity}명`);
    const E = await setup();
    const hot = E.programs.find((p) => p.name === '인기반');
    const students = E.codes.map((c) => ({ code: c.code, cookie: '' }));
    const seats = async () => {
      const d = await E.t('GET', E.R);
      const n = new Map(d.programs.map((p) => [p.id, 0]));
      for (const s of d.students) if (s.app && s.app.kind === 'SUBMITTED') n.set(s.app.prefs[0], (n.get(s.app.prefs[0]) || 0) + 1);
      return d.programs.map((p) => ({ name: p.name, target: p.target, taken: n.get(p.id) || 0 }));
    };

    // 1차: 100명이 같은 순간에 입장 + 같은 인기반 신청
    let start = performance.now();
    const r1 = await Promise.all(students.map((s, i) => runSingleStudent(E, s, i, hot.id, 'a')));
    const s1 = summarize(`1차: ${CONFIG.concurrency}명이 동시에 「인기반」(정원 ${CONFIG.capacity})에 신청`, r1, Math.round(performance.now() - start));
    let seat = await seats();
    const hotTaken = seat.find((p) => p.name === '인기반').taken;
    console.log(`성공 응답 ${s1.won}명 · 서버에 저장된 인기반 인원 ${hotTaken}명 · 정원 ${CONFIG.capacity}명`);
    check('500 오류 없음', s1.http5xx === 0);
    check('타임아웃·연결 오류 없음', s1.timeouts === 0 && s1.netErrors === 0);
    check('DB 잠금 오류 없음', s1.locked === 0 && !/SQLITE_BUSY|database is locked/i.test(log));
    check('입장 100명 모두 성공', s1.loginFailed === 0, `${CONFIG.concurrency - s1.loginFailed}/${CONFIG.concurrency}`);
    check(`성공 응답이 정확히 정원(${CONFIG.capacity})만큼`, s1.won === CONFIG.capacity, `${s1.won}명`);
    check(`서버 저장 인원도 정확히 정원(${CONFIG.capacity})`, hotTaken === CONFIG.capacity, `${hotTaken}명`);

    // 2차: 못 잡은 학생들이 남은 반으로 한꺼번에 몰린다(아무 반이나 고른다) → 어느 반도 정원을 넘지 않는지
    const losers = r1.filter((r) => r.phase === 'apply' && !r.won).map((r) => r.index);
    const restIds = E.programs.filter((p) => p.id !== hot.id).map((p) => p.id);
    start = performance.now();
    const r2 = await Promise.all(losers.map((i) => runSingleStudent(E, students[i], i, restIds[Math.floor(Math.random() * restIds.length)], 'b')));
    const s2 = summarize(`2차: 못 잡은 ${losers.length}명이 동시에 남은 ${restIds.length}개 반 중 아무 곳에 신청`, r2, Math.round(performance.now() - start));
    seat = await seats();
    console.log('반별 인원(잡은 자리/정원): ' + seat.map((p) => `${p.name} ${p.taken}/${p.target}`).join(' · '));
    check('2차도 500·타임아웃·DB 잠금 없음', s2.http5xx === 0 && s2.timeouts === 0 && s2.netErrors === 0 && s2.locked === 0);
    check('어느 반도 정원 초과 없음', seat.every((p) => p.taken <= p.target), seat.filter((p) => p.taken > p.target).map((p) => p.name).join(','));
    check('성공 응답 수 = 서버 저장 인원', s1.won + s2.won === seat.reduce((a, p) => a + p.taken, 0), `${s1.won + s2.won} / ${seat.reduce((a, p) => a + p.taken, 0)}`);
    check('서버 기록에 오류 없음', !/SQLITE_BUSY|database is locked|UnhandledPromiseRejection|TypeError|ReferenceError/i.test(log), log.split('\n').filter((l) => /error|locked|BUSY/i.test(l)).slice(0, 3).join(' / '));
    console.log(fail ? `\n결과: 실패 ${fail}건` : '\n결과: 모두 통과');
    process.exitCode = fail ? 1 : 0;
  } finally {
    try { if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(srv.pid), '/T', '/F'], { stdio: 'ignore' }); else srv.kill('SIGKILL'); } catch { /* 이미 끝남 */ }
    await sleep(600);
    try { fs.rmSync(data, { recursive: true, force: true }); } catch { /* 무시 */ }
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
