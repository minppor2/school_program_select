'use strict';
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const os = require('node:os');
const QRCode = require('qrcode');
const { openDb } = require('./db');
const engine = require('./engine');
const fcfs = require('./fcfs');
const freesem = require('./freesem');
const { parseRoster, toCsv } = require('./csv');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
// 글꼴(Pretendard, OFL)은 npm 패키지에서 직접 제공한다. 필요한 글자 범위 조각만 내려받는다.
const FONT_DIR = path.join(path.dirname(require.resolve('pretendard/package.json')), 'dist', 'web', 'variable');
// 이름 '찜콩'에 쓰는 글꼴(동글, SIL 오픈 폰트 라이선스 1.1)
const LOGO_FONT_DIR = path.join(path.dirname(require.resolve('@fontsource/dongle/package.json')), 'files');
const UNSUBMITTED_NOTE = '미제출 — 배정 때 남은 자리로 처리'; // 미제출 학생을 포함해 배정했을 때 신청 기록에 남기는 표시
const FONT_CACHE ={ 'Cache-Control': 'public, max-age=31536000, immutable' }; // 개인정보가 아니므로 오래 캐시
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 헷갈리는 0/O, 1/I/L 제외
const CODE_LENGTH = 8;
const STUDENT_SESSION_MIN = 60;
const STUDENT_TRIES = 10; // 학생이 자기 학번으로 틀릴 수 있는 횟수(넘으면 그 접속 주소만 5분 잠김). 중학생 오타를 넉넉히 받아 준다
const TEACHER_SESSION_MIN = 8 * 60;
const TEACHER_TRIES = 10; // 교사가 자기 아이디로 틀릴 수 있는 횟수(넘으면 그 접속 주소만 5분 잠김)
const MAX_BODY = 2 * 1024 * 1024;
const ANON_MAX = 1000; // 코드만 쓰는 모집의 최대 인원
const MIME = { '.woff2': 'font/woff2', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

class HttpError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra || null;
  }
}
const bad = (msg, code = 'BAD_REQUEST', extra) => new HttpError(400, code, msg, extra);
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function createApp(opts = {}) {
  const db = openDb(opts.dbPath || ':memory:');
  const secret = opts.secret || crypto.randomBytes(32).toString('hex');
  const now = opts.now || (() => new Date());
  const iso = () => now().toISOString();
  const signupCode = opts.signupCode || '';
  const secureCookie = !!opts.secureCookie || !!opts.tls;
  // 접속한 곳(IP). 터널·프록시 뒤(예: 줌 시연용 Cloudflare 터널)에서는 모든 요청이 터널 하나의 주소로 보여 잠금·상한이 모두를 한 사람으로 센다.
  // TRUST_PROXY=1 일 때만 터널이 붙여 주는 실제 주소(CF-Connecting-IP / X-Forwarded-For 첫 값)를 쓴다. 서버를 바로 열어 둘 때는 끄고 둔다(머리말을 속일 수 있으므로).
  // 클라우드처럼 프록시가 정해진 머리말 하나에 실제 주소를 넣어 주는 곳에서는 그 머리말만 믿는다(예: Fly.io 의 Fly-Client-IP).
  // 접속자가 직접 보낸 X-Forwarded-For 첫 값은 속일 수 있으므로, 이 값을 정하면 다른 머리말은 보지 않는다.
  // 이름 저장 잠금: 켜면 이 서버에는 학생 이름·학년·반을 저장할 수 없다(코드만 쓰는 모집만). 학교 밖 서버에 올릴 때 켠다
  const codeOnly = !!opts.codeOnly;
  // 자유학기 묶음: 끄면 새 묶음을 만들 수 없다(모두에게 여는 사이트에서는 끄고, 쓰는 사이트에서만 FREE_SEMESTER=1 로 켠다)
  const freeSemester = opts.freeSemester !== false;
  const demoOn = opts.demo !== false; // 체험해 보기(가입 없이 가상 학교를 만들어 둘러본다)
  const DEMO_HOURS = 3, DEMO_MAX = Number(opts.demoMax) || 60, DEMO_PER_IP = Number(opts.demoPerIp) || 40;
  const NAMES_LOCKED = '이 서버는 학생 이름을 저장하지 않도록 잠겨 있습니다. 모집의 「입장」에서 인원을 정하고 코드를 발급해 주세요.';
  // 자동 삭제: 결과를 발표하고 이 날수가 지난 모집은 서버에서 지운다(0 이면 지우지 않는다)
  const autoDeleteDays = Number.isFinite(Number(opts.autoDeleteDays)) && Number(opts.autoDeleteDays) > 0 ? Math.floor(Number(opts.autoDeleteDays)) : 0;
  const trustProxy = !!opts.trustProxy;
  const ipHeader = String(opts.clientIpHeader || '').toLowerCase();
  const clientIp = (req) => {
    if (trustProxy && ipHeader) {
      const h = String(req.headers[ipHeader] || '').split(',')[0].trim();
      if (h && h.length <= 64 && /^[0-9a-fA-F.:]+$/.test(h)) return h;
      return req.socket.remoteAddress;
    }
    if (trustProxy) {
      const h = String(req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0]).trim();
      if (h && h.length <= 64 && /^[0-9a-fA-F.:]+$/.test(h)) return h;
    }
    return req.socket.remoteAddress;
  }; // HTTPS 로 직접 열면 쿠키도 HTTPS 에서만 보낸다

  // ───────── 공통 도구 ─────────
  const audit = (schoolId, roundId, actor, action, detail = '') =>
    db.run('INSERT INTO audit_log (school_id, round_id, actor, action, detail, at) VALUES (?,?,?,?,?,?)', schoolId, roundId, actor, action, detail, iso());

  const inviteHash = (code) => crypto.createHmac('sha256', secret).update(`school-invite:${code}`).digest('hex');
  const ownerName = (id) => (db.get('SELECT name FROM teachers WHERE id = ?', id) || { name: '(지운 선생님)' }).name;
  const codeHash = (studentId, code) => crypto.createHmac('sha256', secret).update(`student-code:${studentId}:${code}`).digest('hex');
  const schoolCodeKey = (schoolId, code) => crypto.createHmac('sha256', secret).update(`school-code-key:${schoolId}:${code}`).digest('hex');
  const schoolCodeHash = (schoolStudentId, code) => crypto.createHmac('sha256', secret).update(`school-code:${schoolStudentId}:${code}`).digest('hex');
  // 학교 공통 코드는 확인값(HMAC)과 함께 암호문도 둔다: 대조표를 잃어도 관리자가 학번별로 다시 볼 수 있게. 열쇠는 서버 비밀값에서 만들고 DB 에는 없다
  const codeSealKey = crypto.createHmac('sha256', secret).update('school-code-seal').digest();
  const sealCode = (studentId, code) => {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', codeSealKey, iv);
    c.setAAD(Buffer.from(String(studentId))); // 다른 학생 줄에 옮겨 붙여도 풀리지 않는다
    const body = Buffer.concat([c.update(code, 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), body].map((b) => b.toString('base64url')).join('.');
  };
  const openCode = (studentId, sealed) => {
    try {
      const [iv, tag, body] = String(sealed).split('.').map((x) => Buffer.from(x, 'base64url'));
      const dd = crypto.createDecipheriv('aes-256-gcm', codeSealKey, iv);
      dd.setAAD(Buffer.from(String(studentId))); dd.setAuthTag(tag);
      return Buffer.concat([dd.update(body), dd.final()]).toString('utf8');
    } catch { return null; }
  };
  const genCode = () => Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('');
  const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

  /** 길이·내용을 시간 차이 없이 견준다 */
  const sameText = (a, b) => {
    const x = crypto.createHash('sha256').update(String(a === undefined || a === null ? '' : a)).digest();
    const y = crypto.createHash('sha256').update(String(b)).digest();
    return crypto.timingSafeEqual(x, y);
  };
  /** 추측하기 쉬운 비밀번호: 아이디가 들어감, 숫자만, 같은 글자만, 흔한 것 */
  const COMMON_PASSWORDS = new Set(['password12', 'password123', 'password1234', 'qwertyuiop', 'qwerty12345', '1q2w3e4r5t', 'iloveyou123', 'administrator', 'abcdefghij', 'asdfghjkl;']);
  const weakPassword = (pw, loginId) => {
    const p = pw.toLowerCase();
    return p.includes(String(loginId).toLowerCase()) || /^\d+$/.test(p) || new Set(p).size <= 2 || COMMON_PASSWORDS.has(p);
  };
  /** 비밀번호 복구 코드: 16자(헷갈리는 글자 제외). 원문은 한 번만 보여 주고, 서버에는 되돌릴 수 없는 값만 둔다 */
  const newRecovery = (teacherId) => {
    const code = Array.from({ length: 16 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('').replace(/(.{4})(?=.)/g, '$1-');
    const salt = crypto.randomBytes(16).toString('hex');
    db.run('UPDATE teachers SET recovery_salt = ?, recovery_hash = ? WHERE id = ?', salt, crypto.scryptSync(normCode(code), salt, 64).toString('hex'), teacherId);
    return code;
  };
  const recoveryOk = (t, code) => {
    const given = crypto.scryptSync(normCode(code).slice(0, 40), t && t.recovery_salt ? t.recovery_salt : 'no-recovery-salt', 64);
    return !!t && !!t.recovery_hash && crypto.timingSafeEqual(given, Buffer.from(t.recovery_hash, 'hex'));
  };
  const setPassword = (teacherId, password) => {
    const salt = crypto.randomBytes(16).toString('hex');
    db.run('UPDATE teachers SET pw_salt = ?, pw_hash = ? WHERE id = ?', salt, crypto.scryptSync(password, salt, 64).toString('hex'), teacherId);
    db.run('DELETE FROM teacher_sessions WHERE teacher_id = ?', teacherId); // 다른 곳에 열려 있던 교사 화면은 모두 로그아웃
  };
  const checkNewPassword = (password, loginId) => {
    if (password.length < 10) throw bad('비밀번호는 10자 이상으로 정해 주세요.');
    if (password.length > 200) throw bad('비밀번호는 200자 이내로 정해 주세요.');
    if (weakPassword(password, loginId)) throw bad('추측하기 쉬운 비밀번호입니다. 아이디가 들어가지 않고, 숫자만 또는 같은 글자만 쓰지 않은 것으로 정해 주세요.');
  };

  /** 기한이 지난 접속 기록을 지운다(로그인할 때 가끔) */
  let purgedAt = 0;
  const purgeSessions = () => {
    if (now().getTime() - purgedAt < 3600000) return;
    purgedAt = now().getTime();
    db.run('DELETE FROM teacher_sessions WHERE expires_at <= ?', iso());
    db.run('DELETE FROM student_sessions WHERE expires_at <= ?', iso());
    db.run('DELETE FROM portal_sessions WHERE expires_at <= ?', iso());
    purgeDemos();
  };

  /** 결과를 발표하고 정한 날수가 지난 모집을 지운다(딸린 명부·신청·결과·문의도 함께). 한 시간에 한 번만 살핀다 */
  let purgedOldAt = 0;
  const deleteDays = autoDeleteDays || 30; // 모집마다 켜고 끌 수 있다. 서버에 날수를 정하지 않았으면 30일
  const DELETE_DAYS = [7, 14, 30, 60, 90, 180]; // 고를 수 있는 날수
  const daysOf = (round) => (DELETE_DAYS.includes(round.auto_delete_days) ? round.auto_delete_days : deleteDays);
  const autoDeleteOn = (round) => (round.auto_delete === null || round.auto_delete === undefined ? autoDeleteDays > 0 : !!round.auto_delete);
  const purgeOld = (force) => {
    if (!force && now().getTime() - purgedOldAt < 3600000) return 0;
    purgedOldAt = now().getTime();
    // 모집마다 날수를 고를 수 있다(비어 있으면 서버 기본 날수)
    const old = db.all("SELECT r.id, r.school_id, r.status, r.auto_delete, r.auto_delete_days, MIN(u.published_at) AS published_at FROM rounds r JOIN runs u ON u.round_id = r.id WHERE r.status = 'PUBLISHED' AND u.published_at IS NOT NULL GROUP BY r.id")
      .filter((r) => autoDeleteOn(r) && r.published_at <= new Date(now().getTime() - daysOf(r) * 86400000).toISOString());
    for (const r of old) db.tx(() => {
      db.run('DELETE FROM inquiries WHERE round_id = ? AND school_id = ?', r.id, r.school_id);
      db.run('DELETE FROM rounds WHERE id = ?', r.id);
      audit(r.school_id, r.id, 'system', 'ROUND_AUTO_DELETED', `결과 발표 후 ${daysOf(r)}일`);
    });
    return old.length;
  };

  // 실패 횟수 제한(메모리). 같은 학교망(IP)을 통째로 막지 않도록 계정 단위가 기본, IP 는 느슨하게.
  const fails = new Map();
  const failState = (key) => {
    const f = fails.get(key);
    if (!f || f.resetAt <= now().getTime()) return null;
    return f;
  };
  const isLocked = (key, limit) => {
    const f = failState(key);
    return !!f && f.count >= limit;
  };
  const addFail = (key, windowMs) => {
    const f = failState(key) || { count: 0, resetAt: now().getTime() + windowMs };
    f.count++;
    fails.set(key, f);
    if (fails.size > 50000) for (const [k, v] of fails) if (v.resetAt <= now().getTime()) fails.delete(k);
  };

  function setCookie(res, name, value, maxAgeSec) {
    const parts = [`${name}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAgeSec}`];
    if (secureCookie) parts.push('Secure');
    const prev = res.getHeader('Set-Cookie') || [];
    res.setHeader('Set-Cookie', [...prev, parts.join('; ')]);
  }
  function cookies(req) {
    const out = {};
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
    return out;
  }
  function newSession(table, column, id, minutes) {
    const token = crypto.randomBytes(32).toString('base64url');
    const exp = new Date(now().getTime() + minutes * 60000).toISOString();
    db.run(`INSERT INTO ${table} (token_hash, ${column}, expires_at) VALUES (?,?,?)`, sha256(token), id, exp);
    return token;
  }
  function teacherOf(req) {
    const t = cookies(req).tt;
    if (!t) return null;
    const row = db.get(
      `SELECT t.id, t.school_id, t.name, t.login_id, t.role, t.dept, t.fs_sid, s.name AS school_name, ts.expires_at
       FROM teacher_sessions ts JOIN teachers t ON t.id = ts.teacher_id JOIN schools s ON s.id = t.school_id
       WHERE ts.token_hash = ?`,
      sha256(t)
    );
    if (!row || row.expires_at <= iso()) return null;
    return row;
  }
  function studentOf(req) {
    const t = cookies(req).st;
    if (!t) return null;
    const row = db.get(
      `SELECT st.*, ss.expires_at FROM student_sessions ss JOIN students st ON st.id = ss.student_id WHERE ss.token_hash = ?`,
      sha256(t)
    );
    if (!row || row.expires_at <= iso()) return null;
    return row;
  }
  const needTeacher = (ctx) => {
    const t = teacherOf(ctx.req);
    if (!t) throw new HttpError(401, 'LOGIN_REQUIRED', '로그인이 필요합니다.');
    return t;
  };
  /** 관리자: 학교를 처음 만든 선생님(학교 설정·초대·선생님 관리, 모든 모집 보기) */
  const isAdmin = (t) => t.role === 'ADMIN';
  const needAdmin = (ctx) => {
    const t = needTeacher(ctx);
    if (!isAdmin(t)) throw new HttpError(403, 'ADMIN_ONLY', '학교 관리자만 할 수 있습니다.');
    return t;
  };
  /** 이 선생님이 볼 수 있는 모집인가: 같은 학교 선생님은 모집을 함께 본다(초대 코드로 들어온 선생님도 바로 본다).
      관리자가 부서를 나눠 적었을 때만 갈린다: 만든 선생님과 부서가 다르면 보이지 않는다(관리자는 학교 전체).
      부서는 관리자만 정하므로 선생님이 스스로 다른 부서의 모집을 볼 수는 없다 */
  const deptOf = (id) => (db.get('SELECT dept FROM teachers WHERE id = ?', id) || { dept: '' }).dept;
  const owns = (t, row) => !!row && row.school_id === t.school_id
    && (isAdmin(t) || row.owner_id === t.id || deptOf(row.owner_id) === (t.dept || ''));
  /** 로그인한 교사가 볼 수 있는 모집만 돌려준다. 다른 학교·다른 선생님의 모집은 없는 것처럼 404. */
  const roundFor = (teacher, id) => {
    const r = db.get('SELECT * FROM rounds WHERE id = ? AND school_id = ?', Number(id), teacher.school_id);
    if (!owns(teacher, r)) throw new HttpError(404, 'NOT_FOUND', '모집을 찾을 수 없습니다.');
    return r;
  };
  const needStatus = (round, ...allowed) => {
    if (!allowed.includes(round.status)) throw new HttpError(409, 'WRONG_STATUS', '현재 단계에서는 할 수 없는 작업입니다. 화면을 새로 고쳐 주세요.');
  };

  // 이 컴퓨터의 와이파이 주소: 묻는 데 시간이 걸려(윈도) 30초 동안 기억해 둔다. 모집이 많은 대시보드에서 모집마다 물으면 느려진다
  let lanCache = { at: 0, addr: null };
  const lanAddress = () => {
    if (Date.now() - lanCache.at > 30000) {
      const n = Object.values(os.networkInterfaces()).flat().find((x) => x && x.family === 'IPv4' && !x.internal);
      lanCache = { at: Date.now(), addr: n ? n.address : null };
    }
    return lanCache.addr;
  };
  function joinUrl(req, slug, kind = 'r') {
    if (opts.baseUrl) return `${opts.baseUrl.replace(/\/$/, '')}/${kind}/${slug}`;
    let host = String(req.headers.host || 'localhost');
    const m = host.match(/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/);
    if (m) {
      // 교사가 localhost 로 접속해도 학생 휴대전화가 열 수 있는 주소를 안내한다.
      const lan = lanAddress();
      if (lan) host = lan + (m[2] || '');
    }
    return `${opts.tls ? 'https' : 'http'}://${host}/${kind}/${slug}`;
  }

  // ───────── 데이터 조회 ─────────
  const programsOf = (roundId) => db.all('SELECT * FROM programs WHERE round_id = ? ORDER BY sort, id', roundId);
  const studentAuth = (mode) => (mode === 'SCHOOL' ? 'CODE' : mode);
  const studentsOf = (roundId) => db.all('SELECT * FROM students WHERE round_id = ? ORDER BY grade, class, number', roundId);
  /** 교사가 화면에서 정한 참여 제한만 */
  const rawRestrictionsOf = (roundId) => db.all('SELECT student_id, program_id FROM restrictions WHERE round_id = ?', roundId);
  /**
   * 배정 계산·화면이 지키는 참여 제한 = 교사가 정한 제한 + 미리 배정에서 나온 제한.
   * 미리 배정된 학생은 그 프로그램 말고 다른 프로그램을 모두 고를 수 없게 하므로, 추첨·선착순 계산이 이미 검증된 방식 그대로 그 학생을 그 프로그램에 넣는다.
   */
  const restrictionsOf = (roundId) => {
    const out = rawRestrictionsOf(roundId);
    const pre = db.all('SELECT student_id, program_id FROM preassign WHERE round_id = ?', roundId);
    if (!pre.length) return out;
    const pids = db.all('SELECT id FROM programs WHERE round_id = ?', roundId).map((p) => p.id);
    for (const a of pre) for (const pid of pids) if (pid !== a.program_id) out.push({ student_id: a.student_id, program_id: pid });
    return out;
  };
  const verifiedRun = (roundId) => db.get("SELECT * FROM runs WHERE round_id = ? AND status = 'VERIFIED'", roundId);


  // ───────── 지난 모집·다른 시간대와 겹치지 않게 ─────────
  const normName = (v) => String(v || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  const avoidIds = (round) => {
    try { const a = JSON.parse(round.avoid || '[]'); return Array.isArray(a) ? a.filter(Number.isInteger) : []; } catch { return []; }
  };
  /** 이 모집이 "겹치지 않게" 걸어 둔 모집들(같은 학교에 아직 남아 있는 것만) */
  const avoidRounds = (round) => avoidIds(round).filter((id) => id !== round.id).map((id) => db.get('SELECT * FROM rounds WHERE id = ? AND school_id = ?', id, round.school_id)).filter(Boolean);
  /**
   * 걸어 둔 모집에서 이미 배정받은 프로그램과 이름이 같은 프로그램은 그 학생에게서 뺀다.
   * 학생은 학년·반·번호와 이름으로, 프로그램은 이름으로 맞춘다. 아직 배정하지 않은 모집은 건너뛴다.
   */
  function avoidPairs(round) {
    const linked = avoidRounds(round);
    if (!linked.length) return [];
    const students = new Map(db.all('SELECT id, grade, class, number, name FROM students WHERE round_id = ?', round.id).map((s) => [`${s.grade}-${s.class}-${s.number}|${normName(s.name)}`, s.id]));
    const programs = new Map(db.all('SELECT id, name FROM programs WHERE round_id = ?', round.id).map((p) => [normName(p.name), p.id]));
    const seen = new Set();
    const pairs = [];
    for (const l of linked) {
      const run = verifiedRun(l.id);
      if (!run) continue;
      const rows = db.all('SELECT s.grade, s.class, s.number, s.name, p.name AS program FROM results r JOIN students s ON s.id = r.student_id JOIN programs p ON p.id = r.program_id WHERE r.run_id = ?', run.id);
      for (const r of rows) {
        const sid = students.get(`${r.grade}-${r.class}-${r.number}|${normName(r.name)}`);
        const pid = programs.get(normName(r.program));
        if (!sid || !pid || seen.has(`${sid}|${pid}`)) continue;
        seen.add(`${sid}|${pid}`);
        pairs.push([sid, pid]);
      }
    }
    return pairs;
  }
  /** 교사가 정한 참여 제한 + 지난 모집과 겹치는 조합 */
  function forbiddenOf(round) {
    const seen = new Set();
    const out = [];
    for (const [s, p] of [...restrictionsOf(round.id).map((r) => [r.student_id, r.program_id]), ...avoidPairs(round)]) {
      if (seen.has(`${s}|${p}`)) continue;
      seen.add(`${s}|${p}`);
      out.push([s, p]);
    }
    return out.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  }
  /** 한 학생이 고를 수 없는 프로그램 번호들 */
  const blockedFor = (round, studentId) => new Set(forbiddenOf(round).filter(([s]) => s === studentId).map(([, p]) => p));
  /** 같은 자유학기 묶음의 다른 모집(시간대) */
  const siblingsOf = (round, status) => (round.group_key
    ? db.all('SELECT * FROM rounds WHERE group_key = ? AND school_id = ? AND id != ? ORDER BY group_sort, id', round.group_key, round.school_id, round.id).filter((r) => !status || r.status === status)
    : []);

  // ───────── 자유학기 묶음: 선착순 자리 잡기 ─────────
  const isFcfs = (round) => !!round.group_key && round.group_mode === 'FCFS';
  /** 묶음이 아니라 혼자 쓰는 선착순 모집(계산은 시간대 하나짜리 묶음과 같다) */
  const isSolo = (round) => isFcfs(round) && round.group_key.startsWith('solo-');
  const skey = (s) => `${s.grade}-${s.class}-${s.number}`;
  /** 묶음 전체의 지금 상태를 계산 모듈(fcfs)이 읽는 모양으로 만든다. 학생은 시간대마다 줄이 따로라 학년-반-번호로 묶는다 */
  /** 겹침 기준 값. 같으면 한 학생이 함께 듣지 못한다: 중복 불가 묶음이 같거나(영역을 넘어서도), 같은 영역에서 이름이 같거나 */
  const dupKeyOf = (area, p) => (p.dup_key ? `d:${normName(p.dup_key)}` : `n:${area}:${normName(p.name)}`);
  function groupInput(round) {
    const rounds = groupRounds(round.group_key, round.school_id);
    const input = { slots: [], programs: [], claims: [], forbidden: [] };
    const idOf = new Map(); // "모집|학생키" → 그 모집의 학생 번호
    for (const r of rounds) {
      const students = db.all('SELECT id, grade, class, number FROM students WHERE round_id = ? ORDER BY grade, class, number', r.id);
      const keyOf = new Map(students.map((s) => [s.id, skey(s)]));
      for (const s of students) idOf.set(`${r.id}|${skey(s)}`, s.id);
      input.slots.push({ id: r.id, area: '*', students: students.map(skey) }); // 영역 구분은 겹침 기준 값(key)에 들어 있다
      for (const p of db.all('SELECT id, name, target, dup_key FROM programs WHERE round_id = ? ORDER BY id', r.id)) input.programs.push({ id: p.id, slot: r.id, key: dupKeyOf(r.slot_area || r.slot_label, p), capacity: p.target });
      for (const a of db.all("SELECT student_id, prefs FROM applications WHERE round_id = ? AND kind = 'SUBMITTED'", r.id)) {
        const pid = JSON.parse(a.prefs)[0];
        if (pid && keyOf.has(a.student_id)) input.claims.push([keyOf.get(a.student_id), r.id, pid]);
      }
      for (const x of restrictionsOf(r.id)) if (keyOf.has(x.student_id)) input.forbidden.push([keyOf.get(x.student_id), x.program_id]);
    }
    return { rounds, input, idOf };
  }
  /** 선착순 자리 잡기: 정원·겹침·"남은 학생 전원 배정 가능"을 저장하는 트랜잭션 안에서 판정한다 */
  function claimSeat(round, student, list, ownSeat) {
    if (list.length !== 1) throw bad('시간대마다 프로그램을 하나만 고릅니다.', 'BAD_PREFS');
    const res = fcfs.tryClaim(groupInput(round).input, skey(student), round.id, list[0]);
    if (res.ok || (ownSeat && res.code === 'HELD')) return; // 교사가 이 학생 몫으로 늘린 자리는 다른 학생 몫으로 보지 않는다
    const name = db.get('SELECT name FROM programs WHERE id = ?', list[0]).name;
    const message = {
      FULL: `"${name}"은(는) 방금 정원이 찼습니다. 다른 프로그램을 골라 주세요.`,
      DUPLICATE: `"${name}"은(는) 다른 시간에 고른 프로그램과 중복해서 들을 수 없습니다. 다른 프로그램을 골라 주세요.`,
      HELD: `"${name}"의 남은 자리는 다른 학생의 배정에 필요해 고를 수 없습니다. 다른 프로그램을 골라 주세요.`,
    }[res.code] || '선택할 수 없는 프로그램입니다.';
    if (res.self) throw new HttpError(409, 'SEAT_HELD', `"${name}"을(를) 고르면 다른 시간에 들어갈 수 있는 프로그램이 남지 않습니다. 다른 프로그램을 골라 주세요.`);
    throw new HttpError(409, `SEAT_${res.code}`, message);
  }
  /** 신청하지 않은 학생을 "남은 자리로 처리"했다고 신청 기록에 남긴다(배정을 취소하면 다시 미제출로 돌아간다) */
  function markUnsubmitted(teacher, roundId, sid, at) {
    const version = db.get('SELECT COALESCE(MAX(version), 0) AS v FROM application_versions WHERE round_id = ? AND student_id = ?', roundId, sid).v + 1;
    const ins = db.run(
      `INSERT INTO application_versions (school_id, round_id, student_id, version, kind, prefs, accepted_at, entered_by, note, receipt, request_id, payload_hash)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      teacher.school_id, roundId, sid, version, 'NO_PREFERENCE_CONFIRMED', '[]', at, `teacher:${teacher.id}`, UNSUBMITTED_NOTE, '', `unsubmitted-${version}-${at}`, 'unsubmitted'
    );
    const receipt = `${at.slice(2, 10).replace(/-/g, '')}-${String(ins.lastInsertRowid).padStart(6, '0')}`;
    db.run('UPDATE application_versions SET receipt = ? WHERE id = ?', receipt, ins.lastInsertRowid);
    db.run(
      'INSERT INTO applications (school_id, round_id, student_id, kind, prefs, version, accepted_at, entered_by, note, receipt) VALUES (?,?,?,?,?,?,?,?,?,?)',
      teacher.school_id, roundId, sid, 'NO_PREFERENCE_CONFIRMED', '[]', version, at, `teacher:${teacher.id}`, UNSUBMITTED_NOTE, receipt
    );
  }

  /**
   * 추첨 모집의 프로그램별 배정 인원. 합계가 학생 수와 같으면 적어 둔 그대로,
   * 자리가 남으면 학생 수에 맞춰 고르게 줄이고(적어 둔 인원을 넘지 않게, 미리 배정한 학생 수보다 적지 않게),
   * 자리가 모자라면 최대 인원까지만 늘린다. 맞출 수 없으면 null.
   */
  function fitTargets(roundId, n) {
    const programs = db.all('SELECT id, target, max_capacity FROM programs WHERE round_id = ? ORDER BY id', roundId);
    const out = (t) => programs.map((p, i) => ({ id: p.id, target: t[i], maxCapacity: p.max_capacity }));
    const sum = programs.reduce((a, p) => a + p.target, 0);
    if (!programs.length || sum === n) return out(programs.map((p) => p.target));
    const pre = new Map(db.all('SELECT program_id, COUNT(*) AS n FROM preassign WHERE round_id = ? GROUP BY program_id', roundId).map((x) => [x.program_id, x.n]));
    const t = sum > n ? programs.map((p) => Math.max(1, pre.get(p.id) || 0)) : programs.map((p) => p.target);
    const cap = sum > n ? programs.map((p) => p.target) : programs.map((p) => (p.max_capacity == null ? p.target : p.max_capacity));
    let left = n - t.reduce((a, b) => a + b, 0);
    if (left < 0) return null;
    while (left > 0) { // 한 명씩 가장 적은 프로그램(같으면 앞 순서)에 더한다
      let best = -1;
      for (let i = 0; i < t.length; i++) if (t[i] < cap[i] && (best === -1 || t[i] < t[best])) best = i;
      if (best === -1) return null;
      t[best]++; left--;
    }
    return out(t);
  }
  function buildSnapshot(round) {
    const avoid = new Set(avoidPairs(round).map(([s, p]) => `${s}|${p}`));
    const students = db.all('SELECT id FROM students WHERE round_id = ? ORDER BY id', round.id);
    const apps = new Map(db.all('SELECT * FROM applications WHERE round_id = ?', round.id).map((a) => [a.student_id, a]));
    const unresolved = students.filter((s) => !apps.has(s.id)).map((s) => s.id);
    const input = {
      students: students.map((s) => {
        const a = apps.get(s.id);
        // 지난 모집·다른 시간대에서 이미 배정받은 프로그램은 지망에서 건너뛴다(남는 지망이 없으면 남은 자리로)
        const raw = a ? JSON.parse(a.prefs) : [];
        const prefs = avoid.size ? raw.filter((pid) => !avoid.has(`${s.id}|${pid}`)) : raw;
        return { id: s.id, prefs, noPreference: !!a && (a.kind === 'NO_PREFERENCE_CONFIRMED' || prefs.length === 0), v: a ? a.version : 0 };
      }),
      programs: fitTargets(round.id, students.length) || db.all('SELECT id, target, max_capacity FROM programs WHERE round_id = ? ORDER BY id', round.id).map((p) => ({ id: p.id, target: p.target, maxCapacity: p.max_capacity })),
      forbidden: forbiddenOf(round),
    };
    const snapshot = JSON.stringify({ algorithm: engine.ALGORITHM, input });
    return { input, unresolved, snapshot, hash: sha256(snapshot + ':' + round.lottery_seed) };
  }

  function openChecks(round) {
    const students = studentsOf(round.id);
    const programs = programsOf(round.id);
    const sum = programs.reduce((a, p) => a + p.target, 0);
    const checks = [];
    const open = round.auth_mode === 'OPEN'; // 누구나 체험: 들어오면서 명단이 만들어진다
    checks.push({ ok: students.length > 0 || open, text: open ? `명부 ${students.length}명(들어오면 추가)` : `명부 ${students.length}명` });
    checks.push({ ok: programs.length > 0, text: `프로그램 ${programs.length}개` });
    if (isFcfs(round)) {
      // 자유학기 묶음: 정원이 학생보다 적어도 접수는 시작할 수 있다(일부러 줄여 열고, 못 고른 학생은 나중에 배정한다). 알려만 준다
      const soft = !isSolo(round);
      const enough = programs.length > 0 && sum >= students.length;
      checks.push({ ok: enough, soft: soft && programs.length > 0, text: enough ? `정원 합계 ${sum} ≥ 학생 ${students.length}` : `정원 합계 ${sum} < 학생 ${students.length}` });
      if (checks.every((c) => c.ok)) {
        const { rounds, input } = groupInput(round);
        const empty = rounds.filter((r) => !input.programs.some((p) => p.slot === r.id));
        checks.push(empty.length ? { ok: false, text: `프로그램 없는 시간대: ${empty.map((r) => r.slot_label).join(', ')}` } : { ok: fcfs.feasible(input), soft, text: '전원 겹치지 않게 배정 가능' });
      }
    } else checks.push({
      ok: programs.length > 0 && students.length >= programs.length && !!fitTargets(round.id, students.length),
      text: sum === students.length ? `인원 합계 ${sum} = 학생 ${students.length}` : students.length < programs.length ? `학생(${students.length}명)이 프로그램 수(${programs.length}개)보다 적습니다` : fitTargets(round.id, students.length) ? `자리 ${sum} · 학생 ${students.length} (${sum > students.length ? '정원이 큰 프로그램부터 줄여 학생 수에 맞춤' : '인원이 적은 프로그램부터 최대 정원까지 늘려 맞춤'})` : sum < students.length ? `자리가 모자랍니다: 자리 ${sum} · 학생 ${students.length}` : `미리 배정한 학생이 많아 학생 ${students.length}명에 맞출 수 없습니다`,
    });
    let feasible = false;
    if (!isFcfs(round) && checks.every((c) => c.ok)) {
      try {
        feasible = engine.checkFeasibility({
          students: students.map((s) => ({ id: s.id })),
          programs: fitTargets(round.id, students.length),
          forbidden: forbiddenOf(round),
        }).ok;
      } catch {
        feasible = false;
      }
      checks.push({ ok: feasible, text: '전원 배정 가능' });
    }
    if (!['SCHOOL', 'CODE', 'ANON'].includes(round.auth_mode)) {
      checks.push({ ok: round.auth_mode !== 'PIN' || !!round.entry_pin, text: round.auth_mode === 'OPEN' ? `입장: 누구나 체험(학번·이름을 정해 들어옴)${round.device_lock ? ' · 기기 고정' : ''}` : round.auth_mode === 'PIN' ? `입장: 학번·이름·입장 번호${round.device_lock ? ' · 기기 고정' : ''}` : `입장: 학번·이름${round.device_lock ? ' · 기기 고정' : ''}` });
    }
    if (round.deadline_at) checks.push({ ok: round.deadline_at > iso(), text: '마감 시각 유효' });
    if (round.open_at && round.deadline_at) checks.push({ ok: round.open_at < round.deadline_at, text: '시작 시각이 마감보다 앞' });
    return checks;
  }

  /** 접수 시작을 예약해 두었고 아직 그 시각 전인지. 따로 돌리는 작업 없이, 요청이 올 때마다 서버 시각으로 판정한다 */
  const notYetOpen = (round) => !!round.open_at && iso() < round.open_at;
  /** 결과 공개 뒤, 교사가 정한 열람 종료 시각이 지났는지 */
  const viewEnded = (round) => round.status === 'PUBLISHED' && !!round.view_until && iso() >= round.view_until;
  function publicStatus(round) {
    if (round.status === 'PREP') return round.lottery_seed ? 'paused' : 'before'; // 접수를 시작했다가 준비로 돌아온 모집은 "멈춤"
    if (round.status === 'OPEN') {
      if (round.deadline_at && iso() >= round.deadline_at) return 'closed';
      return notYetOpen(round) ? 'scheduled' : 'open'; // 예약 시각 전에는 '시작 예정'
    }
    if (round.status === 'PUBLISHED') return viewEnded(round) ? 'ended' : 'published';
    return 'closed';
  }
  const publicRound = (round) => ({
    codeOnly: round.auth_mode === 'SCHOOL', // 학년·반·번호를 묻지 않고 신청코드만 받는다
    auth: studentAuth(round.auth_mode), // 학생 화면이 어떤 칸을 보여 줄지(입장 번호 자체는 내보내지 않는다)
    slug: round.slug,
    schoolName: db.get('SELECT name FROM schools WHERE id = ?', round.school_id).name,
    year: round.year,
    title: round.title,
    groupKey: isFcfs(round) ? round.group_key : null, // 선착순 묶음은 묶음 화면 하나에서 신청한다
    grade: round.grade, // 대상 학년(0 = 전교생)
    schoolSlug: schoolSlug(round.school_id), // 학생 공통 화면(모집 목록)으로 돌아갈 주소
    contact: round.contact,
    deadlineAt: round.deadline_at,
    openAt: round.open_at,
    viewUntil: round.status === 'PUBLISHED' ? round.view_until : null,
    publishedAt: round.status === 'PUBLISHED' && round.active_run_id ? (db.get('SELECT published_at FROM runs WHERE id = ?', round.active_run_id) || {}).published_at || null : null, // 실제로 「결과 공개」를 누른 시각
    notice: round.notice || '', // 교사가 적은 안내문(입장 전 팝업)
    status: publicStatus(round),
  });

  /** 이 모집에서 낼 수 있는 희망 수: 1(1지망만 · 단일 추첨) 또는 3 */
  const prefLimit = (round) => (round && round.max_prefs === 1 ? 1 : engine.MAX_PREFS);
  /** 꼭 골라야 하는 지망 수(1~3). 받을 수 있는 지망 수를 넘지 않는다 */
  const prefNeed = (round) => Math.max(1, Math.min(round && round.min_prefs ? round.min_prefs : 1, isFcfs(round) && !round.fcfs_ranked ? 1 : round && round.fcfs_ranked ? 3 : prefLimit(round)));
  function validatePrefs(roundId, studentId, raw, actor) {
    const most = prefLimit(db.get('SELECT max_prefs FROM rounds WHERE id = ?', roundId));
    if (!Array.isArray(raw) || raw.filter((v) => v !== null && v !== '').length > most || raw.length > engine.MAX_PREFS) throw bad(most === 1 ? '이 모집은 1지망 하나만 고릅니다.' : '희망은 1지망부터 최대 3지망까지 고를 수 있습니다.', 'BAD_PREFS');
    const list = raw.map((v) => (v === null || v === '' ? null : Number(v)));
    while (list.length && list[list.length - 1] === null) list.pop();
    if (list.length === 0) throw bad('1지망은 반드시 골라야 합니다.', 'BAD_PREFS');
    if (list.includes(null)) throw bad('앞 순서의 희망이 비어 있습니다. 순서를 확인해 주세요.', 'PREF_GAP');
    if (list.some((v) => !Number.isInteger(v))) throw bad('희망 값이 올바르지 않습니다.', 'BAD_PREFS');
    if (new Set(list).size !== list.length) throw bad('같은 프로그램을 두 번 고를 수 없습니다.', 'DUPLICATE_PREF');
    const programs = new Set(db.all('SELECT id FROM programs WHERE round_id = ?', roundId).map((p) => p.id));
    const blocked = blockedFor(db.get('SELECT * FROM rounds WHERE id = ?', roundId), studentId);
    for (const pid of list) {
      if (!programs.has(pid)) throw bad('이 모집에 없는 프로그램입니다.', 'BAD_PREFS');
      if (blocked.has(pid)) throw bad('선택할 수 없는 프로그램이 포함되어 있습니다.', 'PREF_NOT_ALLOWED');
    }
    // 필수 지망: 학생이 직접 낼 때만 따진다(선생님의 대신 입력은 적게 넣을 수 있다). 고를 수 있는 프로그램이 모자라면 그만큼만
    const round = db.get('SELECT * FROM rounds WHERE id = ?', roundId);
    if (actor === 'student' && !isFcfs(round)) {
      const need = Math.min(prefNeed(round), [...programs].filter((pid) => !blocked.has(pid)).length);
      if (list.length < need) throw bad(`${need}지망까지 반드시 골라야 합니다.`, 'PREF_REQUIRED');
    }
    return list;
  }

  const applicationView = (a) =>
    a && {
      kind: a.kind,
      prefs: JSON.parse(a.prefs),
      version: a.version,
      acceptedAt: a.accepted_at,
      receipt: a.receipt,
      byTeacher: a.entered_by !== 'student',
      unsubmitted: a.note === UNSUBMITTED_NOTE, // 신청하지 않아 배정 때 남은 자리로 처리된 경우
    };

  /**
   * 신청 저장(학생 본인·교사 대리·무희망 확인 공통).
   * 요청 식별자로 멱등 처리하고, 버전 확인으로 조용한 덮어쓰기를 막는다.
   * 마감 판정은 이 트랜잭션 안에서 서버 시각으로 한다.
   */
  function saveApplication({ roundId, student, actor, kind, prefs, note, requestId, baseVersion, ownSeat }) {
    if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(requestId)) throw bad('요청 식별자가 올바르지 않습니다.');
    if (!Number.isInteger(baseVersion) || baseVersion < 0) throw bad('버전 값이 올바르지 않습니다.');
    return db.tx(() => {
      const payloadHash = sha256(JSON.stringify({ actor, kind, prefs, note }));
      const prev = db.get('SELECT * FROM application_versions WHERE round_id = ? AND student_id = ? AND request_id = ?', roundId, student.id, requestId);
      if (prev) {
        // 이미 성공한 같은 요청의 재시도: 마감 뒤에도 원래 접수 결과를 그대로 돌려준다.
        if (prev.payload_hash !== payloadHash) throw new HttpError(409, 'REQUEST_ID_CONFLICT', '같은 요청 번호로 다른 내용이 전송되었습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.');
        return { replayed: true, receipt: prev.receipt, version: prev.version, acceptedAt: prev.accepted_at };
      }
      const round = db.get('SELECT * FROM rounds WHERE id = ?', roundId);
      const acceptedAt = iso();
      if (actor === 'student') {
        if (round.status === 'OPEN' && round.open_at && acceptedAt < round.open_at) {
          throw new HttpError(403, 'NOT_YET', '아직 신청 시작 전입니다. 시작 시각이 되면 다시 눌러 주세요.');
        }
        if (round.status !== 'OPEN' || (round.deadline_at && acceptedAt >= round.deadline_at)) {
          throw new HttpError(403, 'CLOSED', '지금은 신청을 받는 기간이 아닙니다. 이전에 접수된 신청은 그대로 유지됩니다.');
        }
      } else if (!(round.status === 'OPEN' || round.status === 'CLOSED')) {
        throw new HttpError(409, 'WRONG_STATUS', '배정이 시작된 뒤에는 신청을 바꿀 수 없습니다.');
      }
      const list = kind === 'SUBMITTED' ? validatePrefs(roundId, student.id, prefs, actor) : [];
      if (kind === 'SUBMITTED' && isFcfs(round)) claimSeat(round, student, list, ownSeat);
      const cur = db.get('SELECT * FROM applications WHERE round_id = ? AND student_id = ?', roundId, student.id);
      const curVersion = cur ? cur.version : 0;
      if (baseVersion !== curVersion) {
        throw new HttpError(409, 'VERSION_CONFLICT', '다른 기기나 선생님 입력으로 신청 내용이 이미 바뀌었습니다. 현재 내용을 확인해 주세요.', { current: applicationView(cur) });
      }
      // 되돌려진 신청(미제출로 복귀)을 다시 낼 때도 이력의 버전 번호가 겹치지 않게 한다
      const version = Math.max(curVersion, db.get('SELECT COALESCE(MAX(version), 0) AS v FROM application_versions WHERE round_id = ? AND student_id = ?', roundId, student.id).v) + 1;
      const prefsJson = JSON.stringify(list);
      const ins = db.run(
        `INSERT INTO application_versions (school_id, round_id, student_id, version, kind, prefs, accepted_at, entered_by, note, receipt, request_id, payload_hash)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        round.school_id, roundId, student.id, version, kind, prefsJson, acceptedAt, actor, note || '', '', requestId, payloadHash
      );
      const receipt = `${acceptedAt.slice(2, 10).replace(/-/g, '')}-${String(ins.lastInsertRowid).padStart(6, '0')}`;
      db.run('UPDATE application_versions SET receipt = ? WHERE id = ?', receipt, ins.lastInsertRowid);
      db.run(
        `INSERT INTO applications (school_id, round_id, student_id, kind, prefs, version, accepted_at, entered_by, note, receipt)
         VALUES (?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT (school_id, round_id, student_id) DO UPDATE SET
           kind = excluded.kind, prefs = excluded.prefs, version = excluded.version, accepted_at = excluded.accepted_at,
           entered_by = excluded.entered_by, note = excluded.note, receipt = excluded.receipt, wish = ''`,
        round.school_id, roundId, student.id, kind, prefsJson, version, acceptedAt, actor, note || '', receipt
      );
      if (actor !== 'student') audit(round.school_id, roundId, actor, kind === 'SUBMITTED' ? 'PROXY_ENTRY' : 'NO_PREFERENCE_CONFIRMED', `student:${student.id} v${version} ${note || ''}`);
      return { replayed: false, receipt, version, acceptedAt };
    });
  }

  function parseDeadline(v) {
    if (v === null || v === undefined || v === '') return null;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw bad('마감 시각 형식이 올바르지 않습니다.');
    return d.toISOString();
  }
  const text = (v, max, label, required) => {
    const s = String(v == null ? '' : v).trim();
    if (required && !s) throw bad(`${label}을(를) 입력해 주세요.`);
    if (s.length > max) throw bad(`${label}은(는) ${max}자 이내로 입력해 주세요.`);
    return s;
  };

  // ───────── 라우트 ─────────
  const routes = [];
  const route = (method, pattern, handler) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
    routes.push({ method, re, keys, handler });
  };

  // ── 교사 계정 ──
  route('POST', '/api/teacher/signup', ({ body, res, req }) => {
    const codeKey = 'signup-code:' + clientIp(req);
    if (isLocked(codeKey, 10)) throw new HttpError(429, 'TOO_MANY', '잠시 후 다시 시도해 주세요.');
    const invite = body.inviteCode ? normCode(body.inviteCode).slice(0, 40) : '';
    let joinSchool = null;
    if (invite) {
      joinSchool = db.get('SELECT * FROM schools WHERE invite_hash = ?', inviteHash(invite));
      if (!joinSchool) {
        addFail(codeKey, 60 * 60000); // 초대 코드를 계속 추측하지 못하게 한다
        throw new HttpError(403, 'INVITE_CODE', '학교 초대 코드가 맞지 않습니다. 관리자 선생님께 새 코드를 받아 주세요.');
      }
    } else if (signupCode && !sameText(body.signupCode, signupCode)) {
      addFail(codeKey, 60 * 60000); // 개설 확인 코드를 계속 추측하지 못하게 한다
      throw new HttpError(403, 'SIGNUP_CODE', '개설 확인 코드가 맞지 않습니다.');
    }
    const schoolName = joinSchool ? joinSchool.name : text(body.schoolName, 60, '학교 이름', true);
    const name = text(body.name, 30, '선생님 이름', true);
    const loginId = text(body.loginId, 40, '아이디', true);
    if (!/^[A-Za-z0-9._@-]{4,40}$/.test(loginId)) throw bad('아이디는 영문·숫자 4~40자로 입력해 주세요.');
    const password = String(body.password || '');
    checkNewPassword(password, loginId);
    const ip = 'signup:' + clientIp(req);
    if (isLocked(ip, 20)) throw new HttpError(429, 'TOO_MANY', '잠시 후 다시 시도해 주세요.');
    addFail(ip, 60 * 60000);
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(password, salt, 64).toString('hex');
    const teacherId = db.tx(() => {
      if (db.get('SELECT 1 AS x FROM teachers WHERE login_id = ?', loginId)) throw new HttpError(409, 'ID_TAKEN', '이미 사용 중인 아이디입니다.');
      if (joinSchool) {
        const t = db.run("INSERT INTO teachers (school_id, login_id, name, pw_salt, pw_hash, created_at, role) VALUES (?,?,?,?,?,?,'MEMBER')", joinSchool.id, loginId, name, salt, hash, iso());
        audit(joinSchool.id, null, `teacher:${t.lastInsertRowid}`, 'TEACHER_JOINED', name);
        return t.lastInsertRowid;
      }
      const school = db.run('INSERT INTO schools (name, created_at) VALUES (?,?)', schoolName, iso());
      const t = db.run("INSERT INTO teachers (school_id, login_id, name, pw_salt, pw_hash, created_at, role) VALUES (?,?,?,?,?,?,'ADMIN')", school.lastInsertRowid, loginId, name, salt, hash, iso());
      audit(school.lastInsertRowid, null, `teacher:${t.lastInsertRowid}`, 'SCHOOL_CREATED');
      return t.lastInsertRowid;
    });
    const recoveryCode = newRecovery(teacherId);
    setCookie(res, 'tt', newSession('teacher_sessions', 'teacher_id', teacherId, TEACHER_SESSION_MIN), TEACHER_SESSION_MIN * 60);
    return { ok: true, recoveryCode };
  });

  route('POST', '/api/teacher/login', ({ body, res, req }) => {
    const loginId = String(body.loginId || '').slice(0, 100);
    const ip = clientIp(req);
    const all = 'tlogin:' + loginId.toLowerCase(); // 이 아이디로 틀린 횟수(어디서든)
    const key = all + ':' + ip; // 이 아이디로, 이 접속한 곳에서 틀린 횟수
    const ipKey = 'tip:' + ip;
    if (isLocked(key, TEACHER_TRIES) || isLocked(all, 30)) throw new HttpError(429, 'LOCKED', '로그인 실패가 여러 번 있어 잠시 잠겼습니다. 5분 뒤 다시 시도해 주세요.');
    if (isLocked(ipKey, 100)) throw new HttpError(429, 'TOO_MANY', '잠시 후 다시 시도해 주세요.');
    purgeSessions();
    const t = db.get('SELECT * FROM teachers WHERE login_id = ?', loginId);
    const hash = crypto.scryptSync(String(body.password || '').slice(0, 200), t ? t.pw_salt : 'no-such-user-salt', 64);
    // 자유학기 사이트로만 들어오는 계정은 비밀번호로 들어올 수 없다(관리자가 임시 비밀번호를 만들어도 마찬가지)
    const ok = !!t && crypto.timingSafeEqual(hash, Buffer.from(t.pw_hash, 'hex')) && t.fs_sid == null;
    if (!ok) {
      addFail(key, 5 * 60000);
      addFail(all, 5 * 60000);
      addFail(ipKey, 10 * 60000);
      audit(t ? t.school_id : null, null, t ? `teacher:${t.id}` : 'unknown', 'LOGIN_FAILED');
      throw new HttpError(401, 'BAD_LOGIN', '아이디 또는 비밀번호가 맞지 않습니다.');
    }
    fails.delete(key);
    audit(t.school_id, null, `teacher:${t.id}`, 'LOGIN');
    setCookie(res, 'tt', newSession('teacher_sessions', 'teacher_id', t.id, TEACHER_SESSION_MIN), TEACHER_SESSION_MIN * 60);
    return { ok: true };
  });

  // ── 비밀번호를 잊었을 때: 아이디 + 복구 코드로 새 비밀번호를 정한다 ──
  route('POST', '/api/teacher/recover', ({ body, res, req }) => {
    const loginId = String(body.loginId || '').slice(0, 100);
    const ip = clientIp(req);
    const all = 'trecover:' + loginId.toLowerCase();
    const key = all + ':' + ip;
    const ipKey = 'trip:' + ip;
    if (isLocked(key, 5) || isLocked(all, 20) || isLocked(ipKey, 30)) throw new HttpError(429, 'LOCKED', '여러 번 틀려 잠시 잠겼습니다. 30분 뒤 다시 시도해 주세요.');
    const password = String(body.newPassword || '');
    checkNewPassword(password, loginId);
    const t = db.get('SELECT * FROM teachers WHERE login_id = ?', loginId);
    if (!recoveryOk(t, body.recoveryCode)) {
      addFail(key, 30 * 60000);
      addFail(all, 30 * 60000);
      addFail(ipKey, 30 * 60000);
      audit(t ? t.school_id : null, null, t ? `teacher:${t.id}` : 'unknown', 'RECOVERY_FAILED');
      throw new HttpError(401, 'BAD_RECOVERY', '아이디 또는 복구 코드가 맞지 않습니다.');
    }
    fails.delete(key);
    // 복구 코드로 본인임을 확인했으니, 그 전에 비밀번호를 틀려 걸린 로그인 잠금도 푼다(안 풀면 새 비밀번호로도 5분간 못 들어간다)
    fails.delete('tlogin:' + loginId.toLowerCase());
    fails.delete('tlogin:' + loginId.toLowerCase() + ':' + ip);
    const recoveryCode = db.tx(() => {
      setPassword(t.id, password);
      audit(t.school_id, null, `teacher:${t.id}`, 'PASSWORD_RECOVERED');
      return newRecovery(t.id); // 쓴 복구 코드는 끝, 새 코드를 준다
    });
    setCookie(res, 'tt', newSession('teacher_sessions', 'teacher_id', t.id, TEACHER_SESSION_MIN), TEACHER_SESSION_MIN * 60);
    return { ok: true, recoveryCode };
  });
  // 비밀번호 바꾸기: 지금 비밀번호를 확인하고, 다른 곳에 열린 화면은 모두 로그아웃한다(이 화면은 유지)
  route('POST', '/api/teacher/password', (ctx) => {
    const t = needTeacher(ctx);
    const key = 'trecode:' + t.id;
    if (isLocked(key, 5)) throw new HttpError(429, 'LOCKED', '여러 번 틀려 잠시 잠겼습니다. 5분 뒤 다시 시도해 주세요.');
    const row = db.get('SELECT * FROM teachers WHERE id = ?', t.id);
    const hash = crypto.scryptSync(String(ctx.body.password || '').slice(0, 200), row.pw_salt, 64);
    if (!crypto.timingSafeEqual(hash, Buffer.from(row.pw_hash, 'hex'))) {
      addFail(key, 5 * 60000);
      throw new HttpError(401, 'BAD_PASSWORD', '지금 비밀번호가 맞지 않습니다.');
    }
    const next = String(ctx.body.newPassword || '');
    checkNewPassword(next, row.login_id);
    if (next === String(ctx.body.password)) throw bad('지금과 다른 비밀번호로 정해 주세요.');
    fails.delete(key);
    db.tx(() => {
      setPassword(t.id, next);
      audit(t.school_id, null, `teacher:${t.id}`, 'PASSWORD_CHANGED');
    });
    setCookie(ctx.res, 'tt', newSession('teacher_sessions', 'teacher_id', t.id, TEACHER_SESSION_MIN), TEACHER_SESSION_MIN * 60);
    return { ok: true };
  });
  // 복구 코드 새로 받기: 지금 비밀번호를 한 번 더 확인한다(열려 있는 화면만 가지고는 받을 수 없게)
  route('POST', '/api/teacher/recovery-code', (ctx) => {
    const t = needTeacher(ctx);
    const key = 'trecode:' + t.id;
    if (isLocked(key, 5)) throw new HttpError(429, 'LOCKED', '여러 번 틀려 잠시 잠겼습니다. 5분 뒤 다시 시도해 주세요.');
    const row = db.get('SELECT * FROM teachers WHERE id = ?', t.id);
    const hash = crypto.scryptSync(String(ctx.body.password || '').slice(0, 200), row.pw_salt, 64);
    if (!crypto.timingSafeEqual(hash, Buffer.from(row.pw_hash, 'hex'))) {
      addFail(key, 5 * 60000);
      throw new HttpError(401, 'BAD_PASSWORD', '비밀번호가 맞지 않습니다.');
    }
    fails.delete(key);
    const recoveryCode = newRecovery(t.id);
    audit(t.school_id, null, `teacher:${t.id}`, 'RECOVERY_CODE_ISSUED');
    return { recoveryCode };
  });

  route('POST', '/api/teacher/logout', ({ req, res }) => {
    const t = cookies(req).tt;
    if (t) db.run('DELETE FROM teacher_sessions WHERE token_hash = ?', sha256(t));
    setCookie(res, 'tt', '', 0);
    return { ok: true };
  });

  route('GET', '/api/teacher/me', (ctx) => {
    const t = teacherOf(ctx.req);
    if (!t) return { teacher: null, signupCodeRequired: !!signupCode, demoOn, demoFree: demoOn && freeSemester };
    purgeOld();
    return { demoOn, teacher: { demo: isDemo(t.school_id), demoGroup: isDemo(t.school_id) ? demoGroupOf(t.school_id) : null, name: t.name, loginId: t.login_id, schoolName: t.school_name, admin: isAdmin(t), dept: t.dept, codeOnly, freeSemester, autoDeleteDays, viaFreesem: t.fs_sid != null, hasRecovery: t.fs_sid != null || !!db.get('SELECT recovery_hash FROM teachers WHERE id = ?', t.id).recovery_hash } };
  });

  /** 대상 학년: 0 은 전교생, 그 밖에는 고른 학년을 작은 것부터 이어 쓴 수(1 = 1학년, 12 = 1·2학년, 456 = 4·5·6학년).
      예전 값(0~6)이 그대로 맞는 값이라 저장된 모집을 바꿀 필요가 없다. 배열([1,2])로 보내도 받는다 */
  const cleanGrade = (v) => {
    if (v === undefined || v === null || v === '') return 0;
    const list = Array.isArray(v) ? v.map(Number) : (Number.isInteger(Number(v)) && Number(v) >= 0 ? String(Number(v)).split('').map(Number) : [NaN]);
    if (Array.isArray(v) && !v.length) return 0;
    if (list.length === 1 && list[0] === 0) return 0;
    const sorted = [...new Set(list)].sort((a, b) => a - b);
    if (list.length > 6 || sorted.length !== list.length || !sorted.every((g) => Number.isInteger(g) && g >= 1 && g <= 6) || (!Array.isArray(v) && sorted.join('') !== list.join(''))) throw bad('대상 학년을 골라 주세요.');
    return Number(sorted.join(''));
  };
  const gradesOf = (g) => (g ? String(g).split('').map(Number) : []); // 0 → [] (전교생)
  const inGrade = (g, x) => !g || gradesOf(g).includes(x);
  const gradeLabel = (g) => (g ? `${gradesOf(g).join('·')}학년` : '전교생');

  // ── 모집 ──
  route('GET', '/api/teacher/rounds', (ctx) => {
    const t = needTeacher(ctx);
    return {
      schoolUrl: joinUrl(ctx.req, schoolSlug(t.school_id), 's'), // 학생 공통 주소
      // 첫 설정 안내에 쓰는 숫자: 등록한 학번 수와 코드를 발급한 학생 수
      school: { students: db.get('SELECT COUNT(*) AS n FROM school_students WHERE school_id = ?', t.school_id).n, coded: db.get('SELECT COUNT(*) AS n FROM school_students WHERE school_id = ? AND code_hash IS NOT NULL', t.school_id).n },
      // 한 화면 설정으로 관리하는 자유학기 묶음(아직 시간대가 없는 것도 보인다)
      groups: db.all('SELECT * FROM groups WHERE school_id = ? ORDER BY created_at DESC', t.school_id).filter((g) => owns(t, g)).map((g) => {
        const rs = db.all('SELECT status FROM rounds WHERE group_key = ?', g.key);
        return { key: g.key, title: g.title, terms: g.terms, grade: g.grade, slots: rs.length, students: groupRoster(g).length, statuses: [...new Set(rs.map((r) => r.status))] };
      }),
      rounds: db.all('SELECT * FROM rounds WHERE school_id = ? ORDER BY id DESC', t.school_id).filter((r) => owns(t, r)).map((r) => ({
        owner: r.owner_id !== t.id ? ownerName(r.owner_id) : null, // 다른 선생님(같은 부서 또는 관리자가 보는 경우)이 만든 모집 표시
        id: r.id, year: r.year, title: r.title, status: r.status, grade: r.grade, slug: r.slug,
        groupKey: r.group_key, groupTitle: r.group_title, groupSort: r.group_sort, slotLabel: r.slot_label, groupMode: r.group_mode, configured: configured(r), solo: isSolo(r), groupUrl: r.group_key ? joinUrl(ctx.req, r.group_key, 'g') : null,
        students: db.get('SELECT COUNT(*) AS n FROM students WHERE round_id = ?', r.id).n,
      })),
    };
  });

  route('POST', '/api/teacher/rounds', (ctx) => {
    const t = needTeacher(ctx);
    const title = text(ctx.body.title, 60, '모집 이름', true);
    const year = Number(ctx.body.year);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw bad('학년도를 확인해 주세요.');
    const slug = crypto.randomBytes(9).toString('base64url');
    const r = db.run('INSERT INTO rounds (school_id, slug, year, title, created_at, grade, owner_id) VALUES (?,?,?,?,?,?,?)', t.school_id, slug, year, title, iso(), cleanGrade(ctx.body.grade), t.id);
    if (codeOnly) db.run("UPDATE rounds SET auth_mode = 'ANON' WHERE id = ?", r.lastInsertRowid);
    audit(t.school_id, r.lastInsertRowid, `teacher:${t.id}`, 'ROUND_CREATED', title);
    return { id: r.lastInsertRowid };
  });

  // 복제: 지난 모집의 설정·프로그램·참여 제한·안내를 그대로 가진 새 「준비」 모집. 신청·배정 결과·시각은 가져오지 않는다.
  // 명부는 학번이 그대로일 때만 뜻이 있으므로 학교 코드·학번+이름 방식에서만 가져오고(참여 제한도 함께), 개인 코드 방식은 비워 둔다.
  route('POST', '/api/teacher/rounds/:id/clone', (ctx) => {
    const t = needTeacher(ctx);
    const src = roundFor(t, ctx.params.id);
    if (src.group_key && !isSolo(src)) throw bad('자유학기 묶음의 시간대는 복제할 수 없습니다.');
    const title = text(ctx.body.title || `${src.title} (복사)`.slice(0, 60), 60, '모집 이름', true);
    const year = ctx.body.year === undefined ? src.year : Number(ctx.body.year);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw bad('학년도를 확인해 주세요.');
    return db.tx(() => {
      const keep = ['contact', 'allow_no_pref', 'auth_mode', 'device_lock', 'notice', 'avoid', 'grade', 'fcfs_ranked', 'group_mode', 'group_sort', 'slot_area', 'auto_delete', 'auto_delete_days', 'max_prefs', 'min_prefs'];
      const cols = new Set(db.all('PRAGMA table_info(rounds)').map((c) => c.name));
      const use = keep.filter((c) => cols.has(c));
      const solo = isSolo(src);
      const id = db.run(`INSERT INTO rounds (school_id, slug, year, title, created_at, owner_id, group_key, group_title, slot_label, ${use.join(', ')}) SELECT ?,?,?,?,?,?,?,?,?, ${use.join(', ')} FROM rounds WHERE id = ?`,
        t.school_id, crypto.randomBytes(9).toString('base64url'), year, title, iso(), t.id, solo ? 'solo-' + crypto.randomBytes(9).toString('base64url') : null, solo ? title : '', solo ? title : '', src.id).lastInsertRowid;
      const withRoster = ['SCHOOL', 'NAME'].includes(src.auth_mode);
      if (!withRoster) db.run('UPDATE rounds SET auth_mode = ?, device_lock = 0 WHERE id = ?', codeOnly ? (solo ? 'SCHOOL' : 'ANON') : src.auth_mode === 'ANON' ? 'CODE' : src.auth_mode, id);
      const pmap = new Map();
      for (const p of db.all('SELECT * FROM programs WHERE round_id = ? ORDER BY sort, id', src.id)) {
        pmap.set(p.id, db.run('INSERT INTO programs (school_id, round_id, name, description, place, target, max_capacity, sort) VALUES (?,?,?,?,?,?,?,?)', t.school_id, id, p.name, p.description, p.place, p.target, p.max_capacity, p.sort).lastInsertRowid);
      }
      let students = 0, restrictions = 0;
      if (withRoster) {
        const smap = new Map();
        // 학교 코드 방식: 지금도 학교에 등록된 학번만 가져온다(전출·학년 바뀜)
        const still = src.auth_mode === 'SCHOOL' ? new Set(db.all('SELECT grade, class, number FROM school_students WHERE school_id = ?', t.school_id).map((x) => `${x.grade}-${x.class}-${x.number}`)) : null;
        for (const s of db.all('SELECT * FROM students WHERE round_id = ? ORDER BY grade, class, number', src.id)) {
          if (still && !still.has(`${s.grade}-${s.class}-${s.number}`)) continue;
          smap.set(s.id, db.run('INSERT INTO students (school_id, round_id, grade, class, number, name) VALUES (?,?,?,?,?,?)', t.school_id, id, s.grade, s.class, s.number, codeOnly ? '' : s.name).lastInsertRowid);
          students++;
        }
        for (const r of restrictionsOf(src.id)) {
          if (!smap.has(r.student_id) || !pmap.has(r.program_id)) continue;
          db.run('INSERT OR IGNORE INTO restrictions (round_id, student_id, program_id) VALUES (?,?,?)', id, smap.get(r.student_id), pmap.get(r.program_id));
          restrictions++;
        }
      }
      audit(t.school_id, id, `teacher:${t.id}`, 'ROUND_CLONED', `from round:${src.id} · 프로그램 ${pmap.size} · 명부 ${students} · 제한 ${restrictions}`);
      return { id, programs: pmap.size, students, restrictions };
    });
  });

  // 반별 현황 링크: 담임 선생님이 로그인 없이 자기 반의 제출률과 미제출 학번만 본다(읽기 전용).
  // 반마다 주소가 다르고(서버 비밀값으로 만든 서명), 다른 반·이름·신청 내용은 주지 않는다.
  const classSig = (round, g, c) => crypto.createHmac('sha256', secret).update(`class-view:${round.id}:${round.slug}:${g}:${c}`).digest('base64url').slice(0, 22);
  route('GET', '/api/teacher/rounds/:id/class-links', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    const base = joinUrl(ctx.req, round.slug, 'c');
    const classes = db.all('SELECT grade, class, COUNT(*) AS n FROM students WHERE round_id = ? GROUP BY grade, class ORDER BY grade, class', round.id);
    return { links: classes.map((x) => ({ grade: x.grade, class: x.class, students: x.n, url: `${base}/${x.grade}-${x.class}/${classSig(round, x.grade, x.class)}` })) };
  });
  route('GET', '/api/public/class/:slug/:gc/:sig', (ctx) => {
    const gone = () => new HttpError(404, 'NOT_FOUND', '주소를 찾을 수 없습니다. 담당 선생님께 링크를 다시 받아 주세요.');
    const round = db.get('SELECT * FROM rounds WHERE slug = ?', ctx.params.slug);
    const m = /^(\d{1,2})-(\d{1,2})$/.exec(ctx.params.gc);
    if (!round || !m) throw gone();
    const g = Number(m[1]), c = Number(m[2]);
    const want = Buffer.from(classSig(round, g, c)), got = Buffer.from(String(ctx.params.sig));
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) throw gone();
    const rows = db.all('SELECT s.number, a.kind, a.note FROM students s LEFT JOIN applications a ON a.round_id = s.round_id AND a.student_id = s.id WHERE s.round_id = ? AND s.grade = ? AND s.class = ? ORDER BY s.number', round.id, g, c);
    if (!rows.length) throw gone();
    const school = db.get('SELECT name FROM schools WHERE id = ?', round.school_id);
    const open = ['OPEN', 'CLOSED'].includes(round.status);
    const missing = rows.filter((r) => !r.kind || r.note === UNSUBMITTED_NOTE).map((r) => r.number);
    // 접수가 끝난 뒤(배정 검토·공개)나 준비 단계에서는 숫자를 주지 않는다
    return { schoolName: school ? school.name : '', title: round.title, grade: g, class: c, status: round.status === 'OPEN' ? 'open' : round.status === 'CLOSED' ? 'closed' : round.status === 'PREP' ? 'prep' : 'done',
      deadlineAt: round.deadline_at, total: open ? rows.length : null, submitted: open ? rows.length - missing.length : null, missing: open ? missing : [] };
  });

  route('GET', '/api/teacher/rounds/:id', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    const students = studentsOf(round.id);
    const schoolHasCode = new Set(round.auth_mode === 'SCHOOL' ? db.all('SELECT grade, class, number FROM school_students WHERE school_id = ? AND code_hash IS NOT NULL', t.school_id).map((x) => `${x.grade}-${x.class}-${x.number}`) : []);
    const apps = new Map(db.all('SELECT * FROM applications WHERE round_id = ?', round.id).map((a) => [a.student_id, a]));
    const teacherNames = new Map(db.all('SELECT id, name FROM teachers WHERE school_id = ?', t.school_id).map((x) => [`teacher:${x.id}`, x.name]));
    const run = verifiedRun(round.id);
    const results = run ? new Map(db.all('SELECT * FROM results WHERE run_id = ?', run.id).map((r) => [r.student_id, r])) : null;
    return {
      round: {
        id: round.id, year: round.year, title: round.title, grade: round.grade, contact: round.contact, deadlineAt: round.deadline_at,
        openAt: round.open_at, scheduled: round.status === 'OPEN' && notYetOpen(round),
        allowNoPref: !!round.allow_no_pref, status: round.status, deadlinePassed: !!round.deadline_at && iso() >= round.deadline_at,
        authMode: round.auth_mode, classroom: !!round.classroom, deviceLock: !!round.device_lock, entryPin: round.auth_mode === 'PIN' ? round.entry_pin : null,
        viewUntil: round.view_until, viewEnded: viewEnded(round), notice: round.notice || '',
        autoDelete: autoDeleteOn(round), autoDeleteDays: daysOf(round), deleteDayChoices: DELETE_DAYS,
        groupKey: round.group_key, groupTitle: round.group_title, slotLabel: round.slot_label, maxPrefs: prefLimit(round), minPrefs: prefNeed(round), fcfs: isFcfs(round), configured: configured(round), solo: isSolo(round), ranked: isSolo(round) && !!round.fcfs_ranked,
      },
      // 겹치지 않게 걸어 둔 모집과, 그 때문에 지금 빠지는 조합(학생×프로그램) 수
      avoid: avoidRounds(round).map((r) => ({ id: r.id, title: r.title, allocated: !!verifiedRun(r.id) })),
      avoidCount: avoidPairs(round).length,
      siblings: siblingsOf(round).length,
      schoolStudents: db.get('SELECT COUNT(*) AS n FROM school_students WHERE school_id = ?', t.school_id).n, // 학교에 등록된 학번 수(대상 학생 고르기를 보여 줄지)
      joinUrl: joinUrl(ctx.req, round.slug),
      programs: programsOf(round.id).map((p) => ({ id: p.id, name: p.name, description: p.description, place: p.place, target: p.target, maxCapacity: p.max_capacity })),
      students: students.map((s) => {
        const a = apps.get(s.id);
        const r = results && results.get(s.id);
        return {
          id: s.id, grade: s.grade, class: s.class, number: s.number, name: s.name, hasCode: round.auth_mode === 'SCHOOL' ? schoolHasCode.has(`${s.grade}-${s.class}-${s.number}`) : !!s.code_hash,
          hasDevice: !!s.device_hash, blockedAt: s.blocked_at,
          app: a ? { kind: a.kind, prefs: JSON.parse(a.prefs), wish: a.wish ? JSON.parse(a.wish) : null, version: a.version, acceptedAt: a.accepted_at, enteredBy: a.entered_by === 'student' ? null : teacherNames.get(a.entered_by) || '교사', note: a.note } : null,
          result: r ? { programId: r.program_id, stage: r.stage } : null,
        };
      }),
      restrictions: rawRestrictionsOf(round.id).map((r) => ({ studentId: r.student_id, programId: r.program_id })),
      preassign: db.all('SELECT student_id, program_id FROM preassign WHERE round_id = ?', round.id).map((r) => ({ studentId: r.student_id, programId: r.program_id })),
      openChecks: round.status === 'PREP' ? openChecks(round) : null,
      // 정원 합계 ≠ 학생 수일 때 배정에 쓸 프로그램별 인원(화면에서 바뀌는 곳을 미리 보여 주기 위한 것. 계산은 배정과 같은 fitTargets)
      fit: round.status === 'PREP' && !isFcfs(round) ? fitTargets(round.id, students.length) : null,
      paused: round.status === 'PREP' && !!round.lottery_seed, // 접수를 시작했다가 준비로 돌아온 상태
      run: run ? { id: run.id, algorithm: run.algorithm, createdAt: run.created_at, publishedAt: run.published_at, verification: JSON.parse(run.verification) } : null,
    };
  });

  // 결과 발표 뒤 자동 삭제를 모집마다 켜고 끈다(어느 단계에서나). 누가 바꿨는지 기록한다
  route('PUT', '/api/teacher/rounds/:id/classroom', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    if (typeof ctx.body.on !== 'boolean') throw bad('켜기 또는 끄기를 골라 주세요.');
    db.run('UPDATE rounds SET classroom = ? WHERE id = ?', ctx.body.on ? 1 : 0, round.id);
    audit(t.school_id, round.id, `teacher:${t.id}`, 'ROUND_CLASSROOM_SET', ctx.body.on ? `켬(같은 접속 ${CLASSROOM_JOIN}명)` : `끔(같은 접속 ${OPEN_JOIN_PER_IP}명)`);
    return { ok: true, classroom: ctx.body.on, limit: ctx.body.on ? CLASSROOM_JOIN : OPEN_JOIN_PER_IP };
  });
  route('PUT', '/api/teacher/rounds/:id/auto-delete', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    if (typeof ctx.body.on !== 'boolean') throw bad('켜기 또는 끄기를 골라 주세요.');
    if (ctx.body.days !== undefined && !DELETE_DAYS.includes(ctx.body.days)) throw bad(`삭제 날수는 ${DELETE_DAYS.join('·')}일 중에서 골라 주세요.`);
    db.run('UPDATE rounds SET auto_delete = ? WHERE id = ?', ctx.body.on ? 1 : 0, round.id);
    if (ctx.body.days !== undefined) db.run('UPDATE rounds SET auto_delete_days = ? WHERE id = ?', ctx.body.days, round.id);
    const days = daysOf(db.get('SELECT auto_delete_days FROM rounds WHERE id = ?', round.id));
    audit(t.school_id, round.id, `teacher:${t.id}`, 'ROUND_AUTO_DELETE_SET', ctx.body.on ? `켬(결과 발표 후 ${days}일)` : '끔');
    return { ok: true, autoDelete: ctx.body.on, autoDeleteDays: days };
  });

  route('PUT', '/api/teacher/rounds/:id/settings', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    needStatus(round, 'PREP');
    ownEdit(round);
    const title = text(ctx.body.title, 60, '모집 이름', true);
    const year = Number(ctx.body.year);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw bad('학년도를 확인해 주세요.');
    const contact = text(ctx.body.contact, 100, '문의처');
    const deadline = parseDeadline(ctx.body.deadlineAt);
    const openAt = parseDeadline(ctx.body.openAt);
    if (openAt && deadline && openAt >= deadline) throw bad('시작 시각은 마감 시각보다 앞이어야 합니다.');
    db.run('UPDATE rounds SET title = ?, year = ?, contact = ?, deadline_at = ?, open_at = ?, allow_no_pref = ? WHERE id = ?', title, year, contact, deadline, openAt, ctx.body.allowNoPref ? 1 : 0, round.id);
    if (ctx.body.grade !== undefined) db.run('UPDATE rounds SET grade = ? WHERE id = ?', cleanGrade(ctx.body.grade), round.id);
    if (isSolo(round)) db.run('UPDATE rounds SET group_title = ?, slot_label = ? WHERE id = ?', title, title, round.id);
    // 자유학기 묶음: 문의처·시각·희망 없음 처리는 준비 단계의 다른 시간대에도 똑같이 넣는다
    const shared = siblingsOf(round, 'PREP');
    for (const s of shared) db.run('UPDATE rounds SET year = ?, contact = ?, deadline_at = ?, open_at = ?, allow_no_pref = ? WHERE id = ?', year, contact, deadline, openAt, ctx.body.allowNoPref ? 1 : 0, s.id);
    return { ok: true, shared: shared.length };
  });

  // 신청 방식: 희망 조사·추첨(1~3지망을 받아 추첨) 또는 선착순(먼저 신청한 순서로 자리를 잡는다). 준비 단계에서만 바꾼다.
  // 희망조사 · 추첨에서 받을 희망 수: 1(1지망만 · 단일 추첨) 또는 3(1~3지망)
  route('PUT', '/api/teacher/rounds/:id/max-prefs', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    needStatus(round, 'PREP');
    ownEdit(round);
    if (![1, 3].includes(ctx.body.count)) throw bad('희망 수는 1 또는 3으로 골라 주세요.');
    db.run('UPDATE rounds SET max_prefs = ?, min_prefs = CASE WHEN ? = 1 THEN NULL ELSE min_prefs END WHERE id = ?', ctx.body.count === 1 ? 1 : null, ctx.body.count, round.id);
    audit(t.school_id, round.id, `teacher:${t.id}`, 'ROUND_MAX_PREFS', String(ctx.body.count));
    return { ok: true, maxPrefs: ctx.body.count };
  });
  // 꼭 골라야 하는 지망 수: 1(1지망만 필수) · 2(2지망까지) · 3(3지망까지). 희망 조사 · 추첨과 선착순 · 1~3지망에서 쓴다
  route('PUT', '/api/teacher/rounds/:id/min-prefs', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    needStatus(round, 'PREP');
    ownEdit(round);
    const most = isFcfs(round) ? (round.fcfs_ranked ? 3 : 1) : prefLimit(round);
    if (![1, 2, 3].includes(ctx.body.count) || ctx.body.count > most) throw bad(most === 1 ? '이 모집은 프로그램 하나만 고르는 방식입니다.' : '필수 지망은 1~3지망 가운데 골라 주세요.');
    db.run('UPDATE rounds SET min_prefs = ? WHERE id = ?', ctx.body.count === 1 ? null : ctx.body.count, round.id);
    audit(t.school_id, round.id, `teacher:${t.id}`, 'ROUND_MIN_PREFS', String(ctx.body.count));
    return { ok: true, minPrefs: ctx.body.count };
  });
  route('PUT', '/api/teacher/rounds/:id/mode', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    needStatus(round, 'PREP');
    ownEdit(round);
    if (round.group_key && !isSolo(round)) throw bad('자유학기 묶음의 시간대는 방식을 바꿀 수 없습니다.');
    const mode = ctx.body.mode;
    if (!['LOTTERY', 'FCFS', 'RANKED'].includes(mode)) throw bad('신청 방식을 골라 주세요.');
    const ranked = mode === 'RANKED' ? 1 : 0; // 선착순 · 1~3지망
    if (mode !== 'LOTTERY' && round.auth_mode === 'ANON') {
      if (!codeOnly || db.get('SELECT COUNT(*) AS n FROM students WHERE round_id = ?', round.id).n) throw bad('코드만 쓰는 모집은 희망 조사(추첨) 방식에서만 쓸 수 있습니다. 입장 방법을 먼저 바꿔 주세요.');
      db.run("UPDATE rounds SET auth_mode = 'SCHOOL' WHERE id = ?", round.id); round.auth_mode = 'SCHOOL'; // 아직 명부가 없는 새 모집: 학교 코드 방식으로 맞춘다
    }
    if ((mode !== 'LOTTERY') === isFcfs(round)) {
      // 선착순끼리(하나 누르기 ↔ 1~3지망)는 받은 신청의 모양이 같아 그대로 둔다
      db.run('UPDATE rounds SET fcfs_ranked = ? WHERE id = ?', mode === 'LOTTERY' ? 0 : ranked, round.id);
      return { ok: true, cleared: 0 };
    }
    return db.tx(() => {
      // 방식이 바뀌면 받은 신청의 모양(지망 3개 ↔ 자리 하나)이 맞지 않으므로 비운다
      const cleared = db.run('DELETE FROM applications WHERE round_id = ?', round.id).changes;
      if (mode !== 'LOTTERY') {
        // 새 모집의 기본 입장 방법(개인 신청코드)은 학번+이름으로 바꿔 둔다. 개인 신청코드는 선착순으로 바꾼 뒤 다시 고를 수 있다
        db.run('UPDATE rounds SET fcfs_ranked = ? WHERE id = ?', ranked, round.id);
        db.run("UPDATE rounds SET group_key = ?, group_mode = 'FCFS', group_title = ?, slot_label = ?, slot_area = '', group_sort = 0, avoid = '[]', auth_mode = CASE WHEN auth_mode = 'CODE' THEN 'NAME' ELSE auth_mode END WHERE id = ?",
          'solo-' + crypto.randomBytes(9).toString('base64url'), round.title, round.title, round.id);
      } else {
        db.run("UPDATE rounds SET group_key = NULL, group_mode = '', group_title = '', slot_label = '', slot_area = '', fcfs_ranked = 0, auth_mode = CASE WHEN auth_mode = 'OPEN' THEN 'NAME' ELSE auth_mode END WHERE id = ?", round.id);
      }
      audit(t.school_id, round.id, `teacher:${t.id}`, 'MODE', `${mode} · 비운 신청 ${cleared}건`);
      return { ok: true, cleared };
    });
  });

  // 입장 방법: 모집마다 고른다(학교·모집마다 다르게 운영할 수 있게).
  route('PUT', '/api/teacher/rounds/:id/auth', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    needStatus(round, 'PREP');
    ownEdit(round);
    const mode = ctx.body.authMode;
    if (!['CODE', 'NAME', 'PIN', 'OPEN', 'ANON', 'SCHOOL'].includes(mode)) throw bad('입장 방법을 골라 주세요.');
    // 학교 코드: 대상 학생을 고르면 켜진다(명부 화면). 여기서는 기기 고정만 바꾼다
    if (mode === 'SCHOOL') {
      if (round.auth_mode !== 'SCHOOL') throw bad('학교 코드는 「명부」에서 대상 학생을 고르면 켜집니다.');
      db.run('UPDATE rounds SET device_lock = ? WHERE id = ?', ctx.body.deviceLock ? 1 : 0, round.id);
      audit(t.school_id, round.id, `teacher:${t.id}`, 'AUTH_MODE', `SCHOOL${ctx.body.deviceLock ? '+DEVICE' : ''}`);
      return { ok: true };
    }
    if (codeOnly && mode !== 'ANON') throw bad(NAMES_LOCKED, 'NAMES_LOCKED');
    if (round.auth_mode === 'SCHOOL') db.run('DELETE FROM students WHERE round_id = ?', round.id); // 학교 코드로 고른 대상은 비운다(다른 입장 방법의 명부와 섞이지 않게)
    // 코드만(이름 없는 명단): 서버에는 번호와 코드의 확인값만 둔다. 이름·학년·반은 받지 않고, 교사가 가진 명단과는 웹 밖에서 번호로 맞춘다.
    if (mode === 'ANON') {
      if (round.group_key) throw bad('자유학기 묶음에서는 코드만 쓰는 방식을 쓸 수 없습니다.');
      const count = Number(ctx.body.count);
      if (!Number.isInteger(count) || count < 1 || count > ANON_MAX) throw bad(`인원은 1명부터 ${ANON_MAX}명까지 숫자로 적어 주세요.`);
      return db.tx(() => {
        db.run('UPDATE rounds SET auth_mode = ?, device_lock = ? WHERE id = ?', mode, ctx.body.deviceLock ? 1 : 0, round.id);
        // 이름이 든 기존 명단은 지워지고(번호만 남는다), 이미 만든 번호는 코드·신청을 그대로 둔다
        const merged = mergeRoster(t.school_id, round.id, Array.from({ length: count }, (_, i) => ({ grade: 0, class: 0, number: i + 1, name: '' })));
        reconcileApplications(t, round.id);
        audit(t.school_id, round.id, `teacher:${t.id}`, 'AUTH_MODE', `ANON ${count}명 (추가 ${merged.added} · 삭제 ${merged.removed})${ctx.body.deviceLock ? '+DEVICE' : ''}`);
        return { ok: true, count, ...merged };
      });
    }
    // 코드만 쓰던 모집을 다른 방식으로 바꾸면 번호만 있는 명단은 비운다(이름 없는 줄이 학번 명단에 섞이지 않게)
    if (round.auth_mode === 'ANON') db.run('DELETE FROM students WHERE round_id = ? AND grade = 0 AND class = 0', round.id);
    if (mode === 'OPEN' && !isSolo(round)) throw bad('누구나 체험은 선착순 모집(하나 누르기·1~3지망)에서만 쓸 수 있습니다.');
    // 선착순(하나 누르기·1~3지망)도 개인 신청코드를 쓸 수 있다. 자유학기 묶음은 시간대마다 명단이 따로라 아직 학번+이름·입장 번호만
    if (round.group_key && !isSolo(round) && mode === 'CODE') throw bad('자유학기 묶음에서는 개인 신청코드를 쓸 수 없습니다. 학번+이름 또는 입장 번호를 골라 주세요.');
    // 입장 번호는 서버가 만든다. 처음 고를 때와 "번호 바꾸기"를 누를 때만 새로 만든다.
    const pin = mode === 'PIN' ? (round.entry_pin && !ctx.body.newPin ? round.entry_pin : String(crypto.randomInt(10000)).padStart(4, '0')) : round.entry_pin;
    db.run('UPDATE rounds SET auth_mode = ?, device_lock = ?, entry_pin = ? WHERE id = ?', mode, ctx.body.deviceLock ? 1 : 0, pin, round.id);
    for (const s of siblingsOf(round, 'PREP')) db.run('UPDATE rounds SET auth_mode = ?, device_lock = ?, entry_pin = ? WHERE id = ?', mode, ctx.body.deviceLock ? 1 : 0, pin, s.id); // 묶음은 입장 방법이 같아야 한 번만 들어온다
    audit(t.school_id, round.id, `teacher:${t.id}`, 'AUTH_MODE', `${mode}${ctx.body.deviceLock ? '+DEVICE' : ''}`);
    return { ok: true };
  });

  // 결과 열람 종료 시각: 발표 전후 언제든 정하거나 바꿀 수 있다. 비우면 기한 없이 볼 수 있다.
  route('PUT', '/api/teacher/rounds/:id/view-until', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    const until = parseDeadline(ctx.body.viewUntil);
    if (until && until <= iso()) throw bad('열람 종료 시각은 현재보다 뒤여야 합니다.');
    db.run('UPDATE rounds SET view_until = ? WHERE id = ?', until, round.id);
    audit(t.school_id, round.id, `teacher:${t.id}`, 'VIEW_UNTIL', until || '기한 없음');
    return { ok: true };
  });

  // 학생 안내문: 학생이 입장하기 전에 팝업으로 보여 줄 글. 언제든 고칠 수 있다.
  route('PUT', '/api/teacher/rounds/:id/notice', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    const notice = String(ctx.body.notice == null ? '' : ctx.body.notice).replace(/\r\n/g, '\n').trim();
    if (notice.length > 600) throw bad('안내문은 600자 이내로 적어 주세요.');
    db.run('UPDATE rounds SET notice = ? WHERE id = ?', notice, round.id);
    for (const s of siblingsOf(round)) db.run('UPDATE rounds SET notice = ? WHERE id = ?', notice, s.id);
    audit(t.school_id, round.id, `teacher:${t.id}`, 'NOTICE_SAVED', `${notice.length}자`);
    return { ok: true };
  });

  // 기기 고정 풀기: 휴대전화를 바꿨거나, 다른 사람이 먼저 들어간 경우. 기존 접속도 끊는다. 신청 기록은 그대로 둔다.
  route('POST', '/api/teacher/rounds/:id/students/:sid/device-reset', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    const s = db.get('SELECT * FROM students WHERE id = ? AND round_id = ?', Number(ctx.params.sid), round.id);
    if (!s) throw new HttpError(404, 'NOT_FOUND', '학생을 찾을 수 없습니다.');
    db.tx(() => {
      db.run('UPDATE students SET device_hash = NULL, blocked_at = NULL WHERE id = ?', s.id);
      db.run('DELETE FROM student_sessions WHERE student_id = ?', s.id);
      audit(t.school_id, round.id, `teacher:${t.id}`, 'DEVICE_RESET', `student:${s.id}`);
    });
    return { ok: true };
  });

  route('PUT', '/api/teacher/rounds/:id/roster', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    needStatus(round, 'PREP');
    ownEdit(round);
    if (round.auth_mode === 'ANON') throw bad('코드만 쓰는 모집은 이름이 든 명단을 올리지 않습니다. 인원은 입장 방법에서 정해 주세요.', 'ANON_ROUND');
    if (round.auth_mode === 'SCHOOL') throw bad('학교 코드를 쓰는 모집은 「대상 학생 고르기」로 명부를 정합니다. 명단을 직접 올리려면 입장 방법을 먼저 바꿔 주세요.', 'SCHOOL_ROUND');
    const { students, errors } = parseRoster(ctx.body.csv);
    if (errors.length) throw bad('명부에 고칠 곳이 있어 저장하지 않았습니다.', 'ROSTER_ERRORS', { errors: errors.slice(0, 50), errorCount: errors.length });
    const out = db.tx(() => {
      const merged = mergeRoster(t.school_id, round.id, students);
      // 자유학기 묶음: 준비 단계의 다른 시간대에도 같은 명부를 넣는다
      for (const s of siblingsOf(round, 'PREP')) { mergeRoster(t.school_id, s.id, students); reconcileApplications(t, s.id); }
      audit(t.school_id, round.id, `teacher:${t.id}`, 'ROSTER_REPLACED', `${students.length}명 (추가 ${merged.added} · 삭제 ${merged.removed})`);
      return { count: students.length, ...merged, reset: reconcileApplications(t, round.id) };
    });
    return out;
  });

  /**
   * 명부 바꾸기: 학년·반·번호가 같은 학생은 그대로 두고(코드·신청·기기 유지, 이름만 갱신),
   * 새 학생은 더하고, 명부에서 빠진 학생만 지운다. 접수를 멈추고 명부를 고쳐도 나머지 학생의 신청이 남는다.
   */
  function mergeRoster(schoolId, roundId, students) {
    if (codeOnly && students.some((s) => s.name !== '')) throw bad(NAMES_LOCKED, 'NAMES_LOCKED');
    const existing = new Map(db.all('SELECT id, grade, class, number, name FROM students WHERE round_id = ?', roundId).map((s) => [`${s.grade}-${s.class}-${s.number}`, s]));
    let added = 0;
    for (const s of students) {
      const key = `${s.grade}-${s.class}-${s.number}`;
      const cur = existing.get(key);
      if (cur) {
        if (cur.name !== s.name) db.run('UPDATE students SET name = ? WHERE id = ?', s.name, cur.id);
        existing.delete(key);
      } else {
        db.run('INSERT INTO students (school_id, round_id, grade, class, number, name) VALUES (?,?,?,?,?,?)', schoolId, roundId, s.grade, s.class, s.number, s.name);
        added++;
      }
    }
    for (const gone of existing.values()) db.run('DELETE FROM students WHERE id = ?', gone.id); // 신청·제한·접속도 함께 지워진다
    return { added, removed: existing.size };
  }

  /**
   * 프로그램·참여 제한이 바뀐 뒤: 더는 고를 수 없는 프로그램이 지망에 들어 있는 신청은 "미제출"로 되돌린다.
   * 순위를 몰래 당기거나 바꾸지 않는다(학생이 다시 고르거나 교사가 확인해 대신 입력). 제출 이력은 남는다.
   * 반환: 되돌린 신청 수
   */
  function reconcileApplications(teacher, roundId) {
    const programs = new Set(db.all('SELECT id FROM programs WHERE round_id = ?', roundId).map((p) => p.id));
    const blocked = new Set(restrictionsOf(roundId).map((r) => `${r.student_id}|${r.program_id}`));
    let reset = 0;
    for (const a of db.all("SELECT student_id, prefs FROM applications WHERE round_id = ? AND kind = 'SUBMITTED'", roundId)) {
      const prefs = JSON.parse(a.prefs);
      if (prefs.every((pid) => programs.has(pid) && !blocked.has(`${a.student_id}|${pid}`))) continue;
      db.run('DELETE FROM applications WHERE round_id = ? AND student_id = ?', roundId, a.student_id);
      audit(teacher.school_id, roundId, `teacher:${teacher.id}`, 'APPLICATION_RESET', `student:${a.student_id} 지망에 든 프로그램이 없어지거나 참여 제한됨`);
      reset++;
    }
    return reset;
  }

  /** 프로그램 목록 검증(개별 저장과 양식 한 번에 올리기가 함께 쓴다) */
  // 2026학년도 학교생활기록부 기재요령: "문자는 한글로(부득이한 경우 영문으로)". 영문은 외국인 성명, 일반화된 명사
  // (CEO, PD, UCC, IT, POP, CF, TV, PAPS, SNS, PPT, AI 등), 고유 명사, 단위 등에만 쓴다. 일반화된 명사인지는 학업성적관리위원회가 심의한다.
  const RECORD_WORDS = ['CEO', 'PD', 'UCC', 'IT', 'POP', 'CF', 'TV', 'PAPS', 'SNS', 'PPT', 'AI'];
  function checkRecordNames(schoolId, names) {
    const on = db.get('SELECT record_names FROM schools WHERE id = ?', schoolId);
    if (!on || !on.record_names) return;
    const bad2 = names.filter((n) => /[A-Za-z]/.test(String(n).replace(new RegExp(`\\b(${RECORD_WORDS.join('|')})\\b`, 'g'), '')));
    if (bad2.length) throw bad(`생활기록부에 적히는 이름은 한글로 적어 주세요: ${bad2.map((n) => `"${n}"`).join(', ')}. (2026 학교생활기록부 기재요령 — 영문은 CEO·PD·UCC·IT·POP·CF·TV·PAPS·SNS·PPT·AI 같은 일반화된 명사만. 학업성적관리위원회 심의를 거쳤다면 학교 설정에서 이 검사를 끌 수 있습니다)`, 'RECORD_NAME', { names: bad2 });
  }
  function cleanPrograms(list, schoolId) {
    if (!Array.isArray(list) || list.length > 60) throw bad('프로그램 목록이 올바르지 않습니다.');
    const names = new Set();
    const out = list.map((p, i) => {
      const name = text(p.name, 40, `${i + 1}번째 프로그램 이름`, true);
      if (names.has(name)) throw bad(`프로그램 이름 "${name}"이(가) 중복됩니다.`);
      names.add(name);
      const target = p.target;
      if (!Number.isInteger(target) || target < 1) throw bad(`"${name}"의 배정 인원은 1 이상의 정수여야 합니다. (희망자가 없어도 모든 프로그램을 운영합니다)`);
      const max = p.maxCapacity === null || p.maxCapacity === undefined || p.maxCapacity === '' ? null : p.maxCapacity;
      if (max !== null && (!Number.isInteger(max) || max < 1)) throw bad(`"${name}"의 최대 인원은 1 이상의 정수여야 합니다.`);
      if (max !== null && target > max) throw bad(`"${name}"의 배정 인원(${target})이 안전상 최대 인원(${max})을 넘습니다.`);
      return { id: Number.isInteger(p.id) ? p.id : null, name, description: text(p.description, 300, '설명'), place: text(p.place, 100, '장소/준비물'), target, max };
    });
    if (schoolId) checkRecordNames(schoolId, out.map((p) => p.name));
    return out;
  }

  /**
   * 엑셀 양식 한 번에 적용: 명부·프로그램·문의처·마감·참여 제한을 한 트랜잭션으로 바꾼다.
   * 하나라도 잘못되면 아무것도 바꾸지 않는다. 보낸 항목만 바꾸고, 보내지 않은 항목은 그대로 둔다.
   */
  route('PUT', '/api/teacher/rounds/:id/bundle', (ctx) => {
    const t = needTeacher(ctx);
    const id = roundFor(t, ctx.params.id).id;
    const b = ctx.body;
    const roster = b.csv !== undefined ? parseRoster(b.csv) : null;
    if (roster && roundFor(t, ctx.params.id).auth_mode === 'SCHOOL') throw bad('학교 코드를 쓰는 모집은 「대상 학생 고르기」로 명부를 정합니다. 양식의 [학생 명단] 시트를 지우고 올려 주세요.', 'SCHOOL_ROUND');
    if (roster && roster.errors.length) throw bad('명부에 고칠 곳이 있어 적용하지 않았습니다.', 'ROSTER_ERRORS', { errors: roster.errors.slice(0, 50), errorCount: roster.errors.length });
    const programs = b.programs !== undefined ? cleanPrograms(b.programs, t.school_id) : null;
    const contact = b.contact !== undefined ? text(b.contact, 100, '문의처') : null;
    const deadline = b.deadlineAt !== undefined ? parseDeadline(b.deadlineAt) : undefined;
    const openAt = b.openAt !== undefined ? parseDeadline(b.openAt) : undefined;
    const limits = b.restrictions;
    if (limits !== undefined && (!Array.isArray(limits) || limits.length > 5000)) throw bad('참여 제한 목록이 올바르지 않습니다.');
    return db.tx(() => {
      needStatus(db.get('SELECT * FROM rounds WHERE id = ?', id), 'PREP');
      const me = db.get('SELECT * FROM rounds WHERE id = ?', id);
      ownEdit(me);
      const shared = siblingsOf(me, 'PREP');
      if (roster) {
        mergeRoster(t.school_id, id, roster.students);
        for (const s of shared) { mergeRoster(t.school_id, s.id, roster.students); reconcileApplications(t, s.id); }
      }
      if (programs) {
        // 이름이 같은 프로그램은 그대로 두어(번호 유지) 이미 낸 신청이 깨지지 않게 한다
        const byName = new Map(db.all('SELECT id, name FROM programs WHERE round_id = ?', id).map((p) => [p.name, p.id]));
        programs.forEach((p, i) => {
          const pid = byName.get(p.name);
          if (pid) {
            db.run('UPDATE programs SET description = ?, place = ?, target = ?, max_capacity = ?, sort = ? WHERE id = ?', p.description, p.place, p.target, p.max, i, pid);
            byName.delete(p.name);
          } else db.run('INSERT INTO programs (school_id, round_id, name, description, place, target, max_capacity, sort) VALUES (?,?,?,?,?,?,?,?)', t.school_id, id, p.name, p.description, p.place, p.target, p.max, i);
        });
        for (const pid of byName.values()) db.run('DELETE FROM programs WHERE id = ?', pid);
      }
      for (const rid of [id, ...shared.map((s) => s.id)]) {
        if (contact !== null) db.run('UPDATE rounds SET contact = ? WHERE id = ?', contact, rid);
        if (deadline !== undefined) db.run('UPDATE rounds SET deadline_at = ? WHERE id = ?', deadline, rid);
        if (openAt !== undefined) db.run('UPDATE rounds SET open_at = ? WHERE id = ?', openAt, rid);
      }
      let restricted = db.get('SELECT COUNT(*) AS n FROM restrictions WHERE round_id = ?', id).n;
      if (limits !== undefined) {
        // 참여 제한은 학년·반·번호와 프로그램 이름으로 찾는다(이름은 확인용으로만 대조)
        const students = new Map(db.all('SELECT id, grade, class, number, name FROM students WHERE round_id = ?', id).map((s) => [`${s.grade}-${s.class}-${s.number}`, s]));
        const progs = new Map(db.all('SELECT id, name FROM programs WHERE round_id = ?', id).map((p) => [p.name, p.id]));
        const errors = [];
        db.run('DELETE FROM restrictions WHERE round_id = ?', id);
        for (const r of limits) {
          const s = students.get(`${r.grade}-${r.class}-${r.number}`);
          const pid = progs.get(String(r.program || '').trim());
          const label = `${r.grade}학년 ${r.class}반 ${r.number}번 ${r.name || ''}`.trim();
          if (!s) errors.push(`참여 제한: ${label} 학생이 명단에 없습니다.`);
          else if (r.name && String(r.name).trim() !== s.name) errors.push(`참여 제한: ${label} — 명단의 이름(${s.name})과 다릅니다.`);
          else if (!pid) errors.push(`참여 제한: ${label} — 프로그램 "${r.program || ''}"이(가) 없습니다.`);
          else db.run('INSERT OR IGNORE INTO restrictions (round_id, student_id, program_id) VALUES (?,?,?)', id, s.id, pid);
        }
        if (errors.length) throw bad('참여 제한에 고칠 곳이 있어 적용하지 않았습니다.', 'BUNDLE_ERRORS', { errors: errors.slice(0, 50), errorCount: errors.length });
        restricted = db.get('SELECT COUNT(*) AS n FROM restrictions WHERE round_id = ?', id).n;
      }
      audit(t.school_id, id, `teacher:${t.id}`, 'BUNDLE_APPLIED', `명부 ${roster ? roster.students.length : '-'} · 프로그램 ${programs ? programs.length : '-'} · 제한 ${limits ? restricted : '-'}`);
      return {
        students: db.get('SELECT COUNT(*) AS n FROM students WHERE round_id = ?', id).n,
        programs: db.get('SELECT COUNT(*) AS n FROM programs WHERE round_id = ?', id).n,
        restrictions: restricted,
        reset: reconcileApplications(t, id),
      };
    });
  });

  route('PUT', '/api/teacher/rounds/:id/programs', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    needStatus(round, 'PREP');
    ownEdit(round);
    const clean = cleanPrograms(ctx.body.programs, t.school_id);
    return db.tx(() => {
      const existing = new Set(db.all('SELECT id FROM programs WHERE round_id = ?', round.id).map((p) => p.id));
      const keep = new Set();
      clean.forEach((p, i) => {
        if (p.id !== null && existing.has(p.id)) {
          keep.add(p.id);
          db.run('UPDATE programs SET name = ?, description = ?, place = ?, target = ?, max_capacity = ?, sort = ? WHERE id = ? AND round_id = ?', p.name, p.description, p.place, p.target, p.max, i, p.id, round.id);
        } else {
          db.run('INSERT INTO programs (school_id, round_id, name, description, place, target, max_capacity, sort) VALUES (?,?,?,?,?,?,?,?)', t.school_id, round.id, p.name, p.description, p.place, p.target, p.max, i);
        }
      });
      for (const id of existing) if (!keep.has(id)) db.run('DELETE FROM programs WHERE id = ? AND round_id = ?', id, round.id);
      return { ok: true, reset: reconcileApplications(t, round.id) };
    });
  });

  route('PUT', '/api/teacher/rounds/:id/restrictions', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    needStatus(round, 'PREP');
    const pairs = ctx.body.pairs;
    if (!Array.isArray(pairs) || pairs.length > 5000) throw bad('참여 제한 목록이 올바르지 않습니다.');
    const sids = new Set(db.all('SELECT id FROM students WHERE round_id = ?', round.id).map((s) => s.id));
    const pids = new Set(db.all('SELECT id FROM programs WHERE round_id = ?', round.id).map((p) => p.id));
    return db.tx(() => {
      db.run('DELETE FROM restrictions WHERE round_id = ?', round.id);
      for (const p of pairs) {
        if (!sids.has(p.studentId) || !pids.has(p.programId)) throw bad('이 모집에 없는 학생 또는 프로그램입니다.');
        db.run('INSERT OR IGNORE INTO restrictions (round_id, student_id, program_id) VALUES (?,?,?)', round.id, p.studentId, p.programId);
      }
      audit(t.school_id, round.id, `teacher:${t.id}`, 'RESTRICTIONS_SAVED', `${pairs.length}건`);
      return { ok: true, reset: reconcileApplications(t, round.id) };
    });
  });


  // 겹치지 않게 할 모집 고르기: 그 모집에서 배정받은 프로그램(이름이 같은 것)은 학생마다 자동으로 빠진다.
  route('PUT', '/api/teacher/rounds/:id/avoid', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    needStatus(round, 'PREP');
    const ids = ctx.body.ids;
    if (!Array.isArray(ids) || ids.length > 30 || ids.some((v) => !Number.isInteger(v))) throw bad('모집 목록이 올바르지 않습니다.');
    const clean = [...new Set(ids)];
    for (const id of clean) {
      const other = id === round.id ? null : db.get('SELECT * FROM rounds WHERE id = ? AND school_id = ?', id, t.school_id);
      if (!owns(t, other)) throw bad('고를 수 없는 모집이 들어 있습니다.');
      if (avoidIds(other).includes(round.id)) throw bad(`"${other.title}" 모집이 이미 이 모집을 기준으로 삼고 있어 서로 걸 수 없습니다.`);
    }
    db.run('UPDATE rounds SET avoid = ? WHERE id = ?', JSON.stringify(clean), round.id);
    audit(t.school_id, round.id, `teacher:${t.id}`, 'AVOID_SAVED', clean.join(','));
    return { ok: true };
  });

  // ───────── 자유학기 묶음: 한 화면 설정 → 시간대(모집) 자동 구성 ─────────
  // 학교 표처럼 "프로그램 · 요일교시 · 반 · 정원" 한 줄이 수업 하나다. 같은 수업이 기마다 반복되고,
  // 학생은 자기 반(A·B)의 수업 가운데 시간마다 하나씩 고른다. 시간대(모집)는 이 표에서 자동으로 만들어진다.
  const AREAS = ['주제선택', '진로탐색'];
  const groupRow = (key, t) => {
    const g = db.get('SELECT * FROM groups WHERE key = ?', key);
    if (!owns(t, g)) throw new HttpError(404, 'NOT_FOUND', '묶음을 찾을 수 없습니다.');
    return g;
  };
  const groupConfig = (g) => {
    let c = {};
    try { c = JSON.parse(g.config) || {}; } catch { c = {}; }
    return {
      cohorts: Array.isArray(c.cohorts) && c.cohorts.length ? c.cohorts : [{ name: '전체', classes: [] }],
      programs: Object.fromEntries(AREAS.map((area) => [area, (c.programs && c.programs[area]) || []])),
      guide: { guideAt: (c.guide && c.guide.guideAt) || null, trialAt: (c.guide && c.guide.trialAt) || null, note: (c.guide && c.guide.note) || '' }, // 신입생 안내·연습을 여는 시각
      settings: { authMode: codeOnly ? 'SCHOOL' : 'NAME', deviceLock: false, entryPin: null, deadlineAt: null, openAt: null, contact: '', notice: '', ...(c.settings || {}), ...(codeOnly ? { authMode: 'SCHOOL', entryPin: null } : {}) },
    };
  };
  /** 묶음의 명부. 학교 신청코드로 들어오는 묶음은 학교 설정의 학번(대상 학년)을 그대로 쓴다. 이름은 없다 */
  const groupRoster = (g, cfg) => ((cfg || groupConfig(g)).settings.authMode === 'SCHOOL'
    ? db.all('SELECT grade, class, number FROM school_students WHERE school_id = ? ORDER BY grade, class, number', g.school_id).filter((s) => inGrade(g.grade, s.grade)).map((s) => ({ grade: s.grade, class: s.class, number: s.number, name: '' }))
    : JSON.parse(g.roster));
  /** 이 묶음이 한 화면 설정으로 관리되는가(그렇다면 시간대 화면에서 따로 고칠 수 없다) */
  const configured = (round) => !!round.group_key && !!db.get('SELECT 1 AS x FROM groups WHERE key = ?', round.group_key);
  const ownEdit = (round) => {
    if (configured(round)) throw new HttpError(409, 'GROUP_ONLY', '자유학기 묶음은 묶음 화면에서 한 번에 고칩니다.');
  };

  function cleanCohorts(list) {
    if (!Array.isArray(list) || !list.length || list.length > 6) throw bad('반 나누기를 확인해 주세요.');
    const names = new Set();
    const used = new Set();
    return list.map((c) => {
      const name = text(c.name, 10, '반 이름', true);
      if (names.has(name)) throw bad(`반 이름 "${name}"이(가) 중복됩니다.`);
      names.add(name);
      const classes = Array.isArray(c.classes) ? [...new Set(c.classes.map(Number))] : [];
      if (classes.some((n) => !Number.isInteger(n) || n < 1 || n > 99)) throw bad(`"${name}"의 학급 번호를 확인해 주세요.`);
      if (!classes.length && list.length > 1) throw bad(`"${name}"에 들어갈 학급을 적어 주세요. (예: 1~4)`);
      for (const n of classes) {
        if (used.has(n)) throw bad(`${n}반이 두 곳에 들어 있습니다.`);
        used.add(n);
      }
      // 반 · 영역마다 정해진 수업 시간(선택): 수업 표에서 요일·교시를 이 안에서만 고르고, 비어 있으면 자동으로 넣는다
      const times = {};
      if (c.times && typeof c.times === 'object') for (const area of AREAS) {
        const list = Array.isArray(c.times[area]) ? [...new Set(c.times[area].map((v) => String(v == null ? '' : v).trim().slice(0, 12)).filter(Boolean))].slice(0, 6) : [];
        if (list.length) times[area] = list;
      }
      return Object.keys(times).length ? { name, classes, times } : { name, classes };
    });
  }
  /** 수업 표: 한 줄이 수업 하나(프로그램 · 요일교시 · 반 · 정원) */
  function cleanSessions(area, list, cohorts, terms) {
    if (!Array.isArray(list) || list.length > 300) throw bad(`${area} 수업 표가 올바르지 않습니다.`);
    const names = new Set(cohorts.map((c) => c.name));
    const seen = new Set();
    return list.map((p, i) => {
      const where = `${area} ${i + 1}번째 줄`;
      const name = text(p.name, 40, `${where}의 프로그램 이름`, true);
      const time = text(p.time, 12, `${where}의 요일·교시`); // 비워 둘 수 있다(나중에 채운다). 채워야 시간대가 만들어진다
      const cohort = cohorts.length === 1 ? cohorts[0].name : text(p.cohort, 10, `${where}의 반`, true);
      if (!names.has(cohort)) throw bad(`${where}: "${cohort}" 반이 없습니다. (${[...names].join(', ')})`);
      const capacity = p.capacity == null || p.capacity === '' ? null : p.capacity;
      if (capacity !== null && (!Number.isInteger(capacity) || capacity < 1)) throw bad(`${where}: "${name}"의 정원은 1 이상의 숫자여야 합니다.`);
      if (p.clash != null && (!Array.isArray(p.clash) || p.clash.length > 40)) throw bad(`${where}: 중복 불가 프로그램을 확인해 주세요.`);
      const clash = [...new Set((p.clash || []).map((n) => text(n, 40, '중복 불가 프로그램')).filter(Boolean))];
      const term = p.term == null || p.term === '' ? 0 : Number(p.term); // 0 = 모든 기
      if (!Number.isInteger(term) || term < 0 || term > terms) throw bad(`${where}: "${name}"의 기를 확인해 주세요. (1~${terms}기)`);
      for (const n of term ? [term] : Array.from({ length: terms }, (_, i) => i + 1)) {
        const k = `${name}|${time}|${cohort}|${n}`;
        if (seen.has(k)) throw bad(`${where}: "${name}" ${time} ${cohort}반 수업이 ${terms > 1 ? n + '기에 ' : ''}두 번 적혀 있습니다.`);
        seen.add(k);
      }
      return { name, time, cohort, term, capacity, place: text(p.place, 100, '장소'), description: text(p.description, 300, '설명'), clash };
    });
  }

  /** 중복 불가 묶음: 서로 중복 불가로 고른 프로그램을 따라가며 한 묶음으로 모은다(가↔나, 나↔다 이면 가·나·다 가운데 하나만). 이름 → 묶음 값('' = 묶이지 않음) */
  function clashPacks(cfg) {
    const parent = new Map();
    const find = (x) => { if (!parent.has(x)) parent.set(x, x); while (parent.get(x) !== x) x = parent.get(x); return x; };
    const rows = AREAS.flatMap((a) => cfg.programs[a]);
    const known = new Set(rows.map((p) => normName(p.name)));
    for (const p of rows) for (const n of p.clash || []) if (known.has(normName(n))) { const a = find(normName(p.name)), b = find(normName(n)); if (a !== b) parent.set(a < b ? b : a, a < b ? a : b); }
    const size = new Map();
    for (const x of parent.keys()) size.set(find(x), (size.get(find(x)) || 0) + 1);
    return (name) => { const k = normName(name); return parent.has(k) && size.get(find(k)) > 1 ? find(k) : ''; };
  }
  /** 요일·교시와 정원이 모두 있어야 시간대에 들어간다 */
  const sessionReady = (p) => !!p.time && Number.isInteger(p.capacity);

  /** 묶음 설정대로 시간대(모집)를 만들고·고치고·지운다. 접수를 시작한 뒤에는 할 수 없다 */
  function materialize(t, key) {
    const g = groupRow(key, t);
    const cfg = groupConfig(g);
    const existing = groupRounds(key, t);
    if (existing.some((r) => r.status !== 'PREP')) throw new HttpError(409, 'WRONG_STATUS', '접수를 시작한 뒤에는 묶음 구성을 바꿀 수 없습니다. 모든 시간대를 준비 단계로 되돌린 뒤 고쳐 주세요.');
    const roster = groupRoster(g, cfg);
    const cohortOf = (s) => cfg.cohorts.find((c) => c.classes.includes(s.class)) || cfg.cohorts.find((c) => !c.classes.length) || null;
    const many = cfg.cohorts.length > 1;
    const packOf = clashPacks(cfg);
    const wanted = [];
    for (let term = 1; term <= g.terms; term++) {
      for (const area of AREAS) {
        for (const c of cfg.cohorts) {
          const rows = cfg.programs[area].filter((p) => p.cohort === c.name && sessionReady(p));
          const times = [...new Set(rows.map((p) => p.time))];
          times.forEach((time, i) => wanted.push({
            key: `${term}|${area}|${c.name}|${time}`, term, area, cohort: c,
            label: `${g.terms > 1 ? term + '기 ' : ''}${area} ${time}${many ? ` · ${c.name}반` : ''}`,
            col: `${g.terms > 1 ? term + '기 ' : ''}${area}${times.length > 1 ? ' ' + (i + 1) : ''}`,
            programs: rows.filter((p) => p.time === time && (!p.term || p.term === term)),
          }));
        }
      }
    }
    const byKey = new Map(existing.map((r) => [r.slot_key, r]));
    const s = cfg.settings;
    wanted.forEach((w, i) => {
      let id = byKey.has(w.key) ? byKey.get(w.key).id : null;
      if (!id) id = db.run("INSERT INTO rounds (school_id, owner_id, slug, year, title, created_at, group_key, group_mode, slot_key) VALUES (?,?,?,?,?,?,?,'FCFS',?)", t.school_id, g.owner_id, crypto.randomBytes(9).toString('base64url'), g.year, g.title, iso(), key, w.key).lastInsertRowid;
      byKey.delete(w.key);
      db.run('UPDATE rounds SET grade = ? WHERE id = ?', g.grade, id);
      db.run(`UPDATE rounds SET year = ?, title = ?, group_title = ?, group_sort = ?, slot_label = ?, slot_area = ?, slot_term = ?, slot_col = ?, avoid = '[]',
              auth_mode = ?, device_lock = ?, entry_pin = ?, deadline_at = ?, open_at = ?, contact = ?, notice = ? WHERE id = ?`,
        g.year, `${g.title} · ${w.label}`, g.title, i, w.label, w.area, w.term, w.col,
        s.authMode, s.deviceLock ? 1 : 0, s.entryPin, s.deadlineAt, s.openAt, s.contact, s.notices && cfg.cohorts.length > 1 ? String(s.notices[w.cohort.name] || '') : s.notice, id);
      // 이름이 같은 프로그램은 번호를 유지한다
      const names = new Map(db.all('SELECT id, name FROM programs WHERE round_id = ?', id).map((p) => [p.name, p.id]));
      w.programs.forEach((p, j) => {
        const pid = names.get(p.name);
        if (pid) {
          db.run('UPDATE programs SET description = ?, place = ?, target = ?, max_capacity = NULL, sort = ?, dup_key = ? WHERE id = ?', p.description, p.place, p.capacity, j, packOf(p.name), pid);
          names.delete(p.name);
        } else db.run('INSERT INTO programs (school_id, round_id, name, description, place, target, sort, dup_key) VALUES (?,?,?,?,?,?,?,?)', t.school_id, id, p.name, p.description, p.place, p.capacity, j, packOf(p.name));
      });
      for (const pid of names.values()) db.run('DELETE FROM programs WHERE id = ?', pid);
      mergeRoster(t.school_id, id, roster.filter((st) => cohortOf(st) === w.cohort));
      reconcileApplications(t, id);
    });
    for (const r of byKey.values()) db.run('DELETE FROM rounds WHERE id = ?', r.id);
    return wanted.length;
  }

  route('POST', '/api/teacher/groups', (ctx) => {
    const t = needTeacher(ctx);
    if (!freeSemester) throw new HttpError(403, 'FREE_SEMESTER_OFF', '이 사이트에서는 자유학기 묶음을 쓰지 않습니다.');
    const title = text(ctx.body.title, 40, '모집 이름', true);
    const year = Number(ctx.body.year);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw bad('학년도를 확인해 주세요.');
    const terms = Number(ctx.body.terms);
    if (!Number.isInteger(terms) || terms < 1 || terms > 4) throw bad('기 수는 1~4 사이로 정해 주세요.');
    const key = crypto.randomBytes(9).toString('base64url');
    db.run('INSERT INTO groups (key, school_id, title, year, terms, created_at, grade, owner_id) VALUES (?,?,?,?,?,?,?,?)', key, t.school_id, title, year, terms, iso(), cleanGrade(ctx.body.grade), t.id);
    audit(t.school_id, null, `teacher:${t.id}`, 'GROUP_CREATED', `${title} · ${terms}기`);
    return { key };
  });

  route('GET', '/api/teacher/groups/:key', (ctx) => {
    const t = needTeacher(ctx);
    const g = groupRow(ctx.params.key, t);
    const cfg = groupConfig(g);
    const roster = groupRoster(g, cfg);
    let rounds = groupRounds(g.key, t.school_id);
    // 학교 신청코드 묶음: 학교 설정에서 학번이 바뀌었으면(전입·전출) 준비 단계의 시간대 명부를 다시 맞춘다
    if (cfg.settings.authMode === 'SCHOOL' && rounds.length && rounds.every((r) => r.status === 'PREP')) {
      const inRounds = db.get(`SELECT COUNT(*) AS n FROM (SELECT DISTINCT grade, class, number FROM students WHERE round_id IN (${rounds.map(() => '?').join(',')}))`, ...rounds.map((r) => r.id)).n;
      const placed = roster.filter((st) => cfg.cohorts.some((c) => !c.classes.length || c.classes.includes(st.class))).length;
      if (inRounds !== placed) { db.tx(() => materialize(t, g.key)); rounds = groupRounds(g.key, t.school_id); }
    }
    const byClass = new Map();
    for (const st of roster) byClass.set(st.class, (byClass.get(st.class) || 0) + 1);
    const lost = cfg.cohorts.some((c) => !c.classes.length) ? [] : [...byClass.keys()].filter((n) => !cfg.cohorts.some((c) => c.classes.includes(n)));
    // 접수 시작 전 점검: 시간대마다의 점검에서 걸린 것만 모아 보여 준다
    const checks = [{ ok: roster.length > 0, text: `명부 ${roster.length}명` }, { ok: rounds.length > 0, text: `시간대 ${rounds.length}개` }];
    const blank = AREAS.flatMap((a) => cfg.programs[a]).filter((p) => !sessionReady(p)).length;
    if (blank) checks.push({ ok: false, text: `요일·교시나 정원이 빠진 수업 ${blank}개` });
    if (lost.length) checks.push({ ok: false, text: `어느 반에도 들지 않은 학급: ${lost.sort((x, y) => x - y).join(', ')}반` });
    // 자유학기 사이트로 보낼 묶음: 받는 쪽이 통째로 거절할 내용을 접수 전에 미리 알려 준다(접수를 시작하면 고칠 수 없다)
    if (freesemOn(t.school_id)) for (const x of freesem.problemsOf(AREAS.flatMap((a) => cfg.programs[a].map((p) => ({ area: a, time: p.time, name: p.name }))))) checks.push({ ok: false, text: x });
    const failed = new Map();
    if (rounds.length && rounds.every((r) => r.status === 'PREP')) {
      for (const r of rounds) for (const c of openChecks(r)) if (!c.ok) { const k = /전원 겹치지|입장|마감 시각|시작 시각/.test(c.text) ? c.text : `${r.slot_label}: ${c.text}`; failed.set(k, !!c.soft && failed.get(k) !== false); }
      const few = [...failed].filter(([x, soft]) => soft && /정원 합계 \d+ < 학생/.test(x)); // 시간대마다 늘어놓지 않고 한 줄로
      if (few.length > 1) { for (const [x] of few) failed.delete(x); checks.push({ ok: false, soft: true, text: `정원이 학생보다 적은 시간대 ${few.length}개` }); }
      for (const [x, soft] of failed) checks.push({ ok: false, soft, text: /전원 겹치지/.test(x) ? '정원이 모자라 못 고르는 학생이 생길 수 있음' : x });
      if (!failed.size && !lost.length) checks.push({ ok: true, text: '전원 겹치지 않게 배정 가능' });
    }
    return {
      group: { key: g.key, title: g.title, year: g.year, terms: g.terms, grade: g.grade, ...cfg },
      roster: { count: roster.length, classes: [...byClass].sort((x, y) => x[0] - y[0]) },
      rounds: rounds.map((r) => ({ id: r.id, slotLabel: r.slot_label, status: r.status, students: db.get('SELECT COUNT(*) AS n FROM students WHERE round_id = ?', r.id).n, groupSort: r.group_sort })),
      url: joinUrl(ctx.req, g.key, 'g'),
      checks,
    };
  });

  // 묶음 설정 저장: 보낸 항목만 바꾼 뒤 시간대를 다시 맞춘다. 하나라도 잘못되면 아무것도 바꾸지 않는다.
  route('PUT', '/api/teacher/groups/:key/setup', (ctx) => {
    const t = needTeacher(ctx);
    const body = ctx.body;
    const parsed = body.csv !== undefined ? parseRoster(body.csv) : null;
    if (parsed && parsed.errors.length) throw bad('명부에 고칠 곳이 있어 저장하지 않았습니다.', 'ROSTER_ERRORS', { errors: parsed.errors.slice(0, 50), errorCount: parsed.errors.length });
    return db.tx(() => {
      const g = groupRow(ctx.params.key, t);
      const cfg = groupConfig(g);
      let { title, year, terms } = g;
      if (body.title !== undefined) title = text(body.title, 40, '모집 이름', true);
      if (body.year !== undefined) { year = Number(body.year); if (!Number.isInteger(year) || year < 2000 || year > 2100) throw bad('학년도를 확인해 주세요.'); }
      if (body.terms !== undefined) { terms = Number(body.terms); if (!Number.isInteger(terms) || terms < 1 || terms > 4) throw bad('기 수는 1~4 사이로 정해 주세요.'); }
      if (body.cohorts !== undefined) {
        cfg.cohorts = cleanCohorts(body.cohorts);
        // 반 이름이 바뀌었으면 그 반의 수업도 따라 바뀌어야 하므로, 없는 반을 가리키는 수업이 남아 있으면 알려 준다
        for (const area of AREAS) for (const p of body.programs && body.programs[area] !== undefined ? [] : cfg.programs[area]) if (!cfg.cohorts.some((c) => c.name === p.cohort)) {
          if (cfg.cohorts.length === 1) p.cohort = cfg.cohorts[0].name;
          else throw bad(`${area} "${p.name}" 수업의 반 "${p.cohort}"이(가) 없어집니다. 수업 표의 반을 먼저 고쳐 주세요.`);
        }
      }
      if (body.programs !== undefined) for (const area of AREAS) if (body.programs[area] !== undefined) { cfg.programs[area] = cleanSessions(area, body.programs[area], cfg.cohorts, terms); checkRecordNames(t.school_id, cfg.programs[area].map((p) => p.name)); }
      if (body.settings !== undefined) {
        const s = body.settings;
        if (codeOnly ? s.authMode !== 'SCHOOL' : !['NAME', 'PIN', 'SCHOOL'].includes(s.authMode)) throw bad(codeOnly ? '이 서버는 학생 이름을 저장하지 않아, 자유학기 묶음은 학교 신청코드로만 들어옵니다.' : '입장 방법은 학교 신청코드, 학번+이름, 입장 번호 가운데 골라 주세요.');
        const deadlineAt = parseDeadline(s.deadlineAt), openAt = parseDeadline(s.openAt);
        if (openAt && deadlineAt && openAt >= deadlineAt) throw bad('시작 시각은 마감 시각보다 앞이어야 합니다.');
        const notice = String(s.notice == null ? '' : s.notice).split(String.fromCharCode(13)).join('').trim();
        if (notice.length > 600) throw bad('안내문은 600자 이내로 적어 주세요.');
        const pin = s.authMode === 'PIN' ? (cfg.settings.entryPin && !s.newPin ? cfg.settings.entryPin : String(crypto.randomInt(10000)).padStart(4, '0')) : cfg.settings.entryPin;
        // 반마다 다른 안내문: { 반 이름: 글 }. 없는 반 이름은 버리고, 한 반만 적어도 된다(빈 칸인 반에는 안내문이 없다)
        let notices = null;
        if (s.notices && typeof s.notices === 'object' && cfg.cohorts.length > 1) {
          notices = {};
          for (const c of cfg.cohorts) {
            const v = String(s.notices[c.name] == null ? '' : s.notices[c.name]).split(String.fromCharCode(13)).join('').trim();
            if (v.length > 600) throw bad('안내문은 600자 이내로 적어 주세요.');
            notices[c.name] = v;
          }
        }
        cfg.settings = { authMode: s.authMode, deviceLock: !!s.deviceLock, entryPin: pin, deadlineAt, openAt, contact: text(s.contact, 100, '문의처'), notice, notices };
      }
      { // 없는 프로그램이나 자기 자신을 가리키는 중복 불가는 지운다(이름을 바꾸거나 지운 경우)
        const known = new Set(AREAS.flatMap((a) => cfg.programs[a].map((p) => normName(p.name))));
        for (const area of AREAS) for (const p of cfg.programs[area]) { p.clash = (p.clash || []).filter((n) => known.has(normName(n)) && normName(n) !== normName(p.name)); delete p.dup; }
      }
      for (const area of AREAS) for (const p of cfg.programs[area]) if (p.term > terms) throw bad(`${area} "${p.name}" 수업이 ${p.term}기로 적혀 있습니다. 수업 표의 기를 먼저 고쳐 주세요.`);
      db.run('UPDATE groups SET title = ?, year = ?, terms = ?, config = ? WHERE key = ?', title, year, terms, JSON.stringify(cfg), g.key);
      if (body.grade !== undefined) db.run('UPDATE groups SET grade = ? WHERE key = ?', cleanGrade(body.grade), g.key);
      if (parsed && groupConfig(db.get('SELECT * FROM groups WHERE key = ?', g.key)).settings.authMode === 'SCHOOL') throw bad('학교 신청코드로 들어오는 묶음은 학교 설정에 등록한 학번을 그대로 씁니다. 명부를 따로 올리지 않습니다.', codeOnly ? 'NAMES_LOCKED' : 'BAD_REQUEST');
      if (parsed) db.run('UPDATE groups SET roster = ? WHERE key = ?', JSON.stringify(parsed.students.map((st) => ({ grade: st.grade, class: st.class, number: st.number, name: st.name }))), g.key);
      const slots = materialize(t, g.key);
      audit(t.school_id, null, `teacher:${t.id}`, 'GROUP_SETUP', `${title} · 시간대 ${slots}개`);
      return { ok: true, slots };
    });
  });

  // ── 신입생 안내 · 연습 ──
  // 실제 접수를 시작하기 전에, 학교 공통 QR 로 들어온 학생에게 정한 시각부터 프로그램을 보여 주고 연습 신청을 열어 준다.
  // 연습은 학생 브라우저 안에서만 돌아가고 서버에는 아무것도 남기지 않는다(코드·학번도 묻지 않는다).
  const classSpan = (list) => {
    const x = [...list].sort((a, b) => a - b), out = [];
    for (let i = 0; i < x.length; i++) { let j = i; while (j + 1 < x.length && x[j + 1] === x[j] + 1) j++; out.push(j > i ? `${x[i]}~${x[j]}` : String(x[i])); i = j; }
    return out.join(', ');
  };
  const cohortLabels = (cfg) => cfg.cohorts.map((c, i) => ({ i, label: `${cfg.cohorts.length === 2 ? (i ? '뒷반' : '앞반') : cfg.cohorts.length > 1 ? c.name + '반' : ''}${c.classes.length ? ` (${classSpan(c.classes)}반)` : ''}`.trim() }));
  /** 이 묶음의 안내 상태. 안내를 정하지 않았거나 실제 접수가 열린 뒤에는 null */
  /** 선생님이 「그날 화면」을 미리 볼 때의 단계(0 여는 날 전 · 1 안내가 열린 뒤 · 2 연습이 열린 뒤). 그 학교 선생님이 로그인한 브라우저에서만 통한다 */
  const guideAs = (ctx, schoolId) => {
    const v = ctx.query.get('as');
    if (v !== '0' && v !== '1' && v !== '2') return null;
    const t = teacherOf(ctx.req);
    return t && t.school_id === schoolId ? Number(v) : null;
  };
  const guideOf = (g, as = null) => {
    if (!freeSemester || !g) return null;
    const cfg = groupConfig(g), x = cfg.guide;
    if (!x.guideAt && !x.trialAt) return null;
    if (db.all('SELECT * FROM rounds WHERE group_key = ?', g.key).some((r) => !['before', 'paused', 'scheduled'].includes(publicStatus(r)))) return null;
    const now = iso(), trialOpen = !!x.trialAt && (as === null ? now >= x.trialAt : as >= 2);
    return { cfg, guideAt: x.guideAt || x.trialAt, trialAt: x.trialAt, note: x.note, trialOpen, guideOpen: trialOpen || (as === null ? !!x.guideAt && now >= x.guideAt : as >= 1), as };
  };
  /** 한 반 묶음의 시간대와 프로그램(설정에서 바로 만든다. 시간대를 만들기 전에도 보인다) */
  const guideSlots = (g, cfg, cohort) => {
    const packOf = clashPacks(cfg), out = [];
    let id = 0;
    for (let term = 1; term <= g.terms; term++) for (const area of AREAS) {
      const rows = cfg.programs[area].filter((p) => p.cohort === cohort.name && sessionReady(p));
      for (const time of [...new Set(rows.map((p) => p.time))]) out.push({
        slug: `${term}|${area}|${time}`, term, area, time, label: `${g.terms > 1 ? term + '기 ' : ''}${area} ${time}`,
        programs: rows.filter((p) => p.time === time && (!p.term || p.term === term)).map((p) => ({ id: ++id, dk: packOf(p.name) ? `d:${normName(packOf(p.name))}` : `n:${area}:${normName(p.name)}`, name: p.name, description: '', place: p.place || '', capacity: p.capacity, left: p.capacity })),
      });
    }
    return out.filter((x) => x.programs.length);
  };
  const guideGroup = (key, ctx) => {
    const g = db.get('SELECT * FROM groups WHERE key = ?', key), st = guideOf(g, g ? guideAs(ctx, g.school_id) : null);
    if (!st) throw new HttpError(404, 'NOT_FOUND', '지금은 볼 수 없습니다. 학교 QR로 다시 들어와 주세요.');
    return { g, st };
  };
  route('PUT', '/api/teacher/groups/:key/guide', (ctx) => {
    const t = needTeacher(ctx);
    const g = groupRow(ctx.params.key, t), cfg = groupConfig(g);
    const guideAt = parseDeadline(ctx.body.guideAt), trialAt = parseDeadline(ctx.body.trialAt);
    if (guideAt && trialAt && guideAt > trialAt) throw bad('프로그램 안내는 연습보다 늦게 열 수 없습니다.');
    cfg.guide = { guideAt, trialAt, note: text(ctx.body.note, 60, '실제 신청 안내') };
    db.run('UPDATE groups SET config = ? WHERE key = ?', JSON.stringify(cfg), g.key);
    audit(t.school_id, null, `teacher:${t.id}`, 'GROUP_GUIDE', `${g.title} · 안내 ${guideAt || '없음'} · 연습 ${trialAt || '없음'}`);
    return { ok: true, guide: cfg.guide };
  });
  // 프로그램 안내(정한 시각부터): 반 묶음마다 어떤 활동이 언제 어디서 열리는지
  route('GET', '/api/public/groups/:key/guide', (ctx) => {
    const { g, st } = guideGroup(ctx.params.key, ctx);
    if (!st.guideOpen) throw new HttpError(403, 'NOT_YET', '프로그램 안내가 아직 열리지 않았습니다.');
    const labels = cohortLabels(st.cfg);
    return { title: g.title, terms: g.terms, trialOpen: st.trialOpen, trialAt: st.trialAt,
      cohorts: st.cfg.cohorts.map((c, i) => ({ i, label: labels[i].label, slots: guideSlots(g, st.cfg, c).map((x) => ({ term: x.term, area: x.area, time: x.time, programs: x.programs.map((p) => ({ name: p.name, place: p.place, capacity: p.capacity })) })) })) };
  });
  // 연습(정한 시각부터): 학생 화면이 미리보기와 같은 방식으로 그릴 자료만 준다. 신청은 서버로 오지 않는다
  route('GET', '/api/public/groups/:key/trial', (ctx) => {
    const { g, st } = guideGroup(ctx.params.key, ctx);
    if (!st.trialOpen) throw new HttpError(403, 'NOT_YET', '연습이 아직 열리지 않았습니다.');
    const i = Number(ctx.query.get('cohort')), c = st.cfg.cohorts[i];
    if (!Number.isInteger(i) || !c) throw new HttpError(404, 'NOT_FOUND', '주소를 찾을 수 없습니다.');
    const slots = guideSlots(g, st.cfg, c);
    if (!slots.length) throw new HttpError(404, 'NOT_FOUND', '아직 등록된 프로그램이 없습니다.');
    return { pkey: `try:${g.key}:${i}`, portal: `/s/${schoolSlug(g.school_id)}${st.as === null ? '' : `?as=${st.as}`}`,
      info: { title: g.title, contact: st.cfg.settings.contact, mode: 'FCFS', solo: false, auth: 'SCHOOL', notice: '' },
      view: { title: g.title, contact: st.cfg.settings.contact, trial: cohortLabels(st.cfg)[i].label, student: { grade: gradesOf(g.grade)[0] || 1, class: 0, number: 0, name: '' },
        slots: slots.map((x) => ({ slug: x.slug, label: x.label, area: x.area, status: 'open', deadlineAt: null, openAt: null, member: true, programs: x.programs, claim: null, byTeacher: false, result: null })) } };
  });

  // ── 자유학기 운영지원시스템 연동 ──
  // 공개한 시간대의 배정을 묶음 통째로 보낸다. 학생 이름은 보내지 않는다(학년·반·번호만). 받는 쪽 명부에 없는 학번은 그쪽에서 학번으로 학생을 만든다.
  // 연동 키는 암호화해 서버에만 두고, 어떤 응답에도 내보내지 않는다. 체험 학교는 쓸 수 없다(누구나 만들 수 있는 학교가 바깥으로 요청하지 못하게).
  const freesemLocal = !!opts.freesemAllowLocal; // 개발·시험 때만: http 와 이 컴퓨터 주소를 허용
  const linkCipherKey = crypto.createHmac('sha256', secret).update('freesem-link-key').digest();
  const sealKey = (plain) => {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', linkCipherKey, iv);
    const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), body].map((b) => b.toString('base64url')).join('.');
  };
  const openKey = (sealed) => {
    try {
      const [iv, tag, body] = String(sealed).split('.').map((x) => Buffer.from(x, 'base64url'));
      const d = crypto.createDecipheriv('aes-256-gcm', linkCipherKey, iv);
      d.setAuthTag(tag);
      return Buffer.concat([d.update(body), d.final()]).toString('utf8');
    } catch { return null; } // 서버 비밀값이 바뀌었으면 키를 다시 넣어야 한다
  };
  const freesemOn = (schoolId) => freeSemester && !isDemo(schoolId);
  const needFreesem = (t) => { if (!freesemOn(t.school_id)) throw new HttpError(403, 'FREESEM_OFF', '이 학교에서는 자유학기 사이트 연동을 쓸 수 없습니다.'); };
  const freesemLink = (schoolId) => {
    const row = db.get('SELECT url, key_enc FROM freesem_links WHERE school_id = ?', schoolId);
    const key = row ? openKey(row.key_enc) : null;
    return row ? { url: row.url, key } : null;
  };
  const freesemLast = (groupKey, schoolId) => {
    const x = db.get('SELECT at, ok, text, failed, auto, sent FROM freesem_sends WHERE group_key = ? AND school_id = ?', groupKey, schoolId);
    return x ? { at: x.at, ok: !!x.ok, text: x.text, failed: JSON.parse(x.failed), auto: !!x.auto, rows: x.sent } : null;
  };
  /** 묶음에서 공개한 시간대의 배정: 한 줄 = 학생 한 명의 수업 하나(이름 없음) */
  /** review = true: 공개하기 전(배정 검토) 시간대도 넣는다 — 미리 확인할 때만 쓴다(받는 쪽은 아무것도 저장하지 않는다) */
  const freesemRows = (rounds, review = false) => {
    const rows = [];
    for (const r of rounds) {
      let runId = r.status === 'PUBLISHED' ? r.active_run_id : null;
      if (!runId && review && r.status === 'REVIEW') { const run = verifiedRun(r.id); runId = run ? run.id : null; }
      if (!runId) continue;
      const [, , cohort = '', time = ''] = String(r.slot_key || '').split('|');
      for (const x of db.all('SELECT s.grade, s.class, s.number, p.name AS program, p.place, p.target FROM results x JOIN students s ON s.id = x.student_id JOIN programs p ON p.id = x.program_id WHERE x.run_id = ?', runId)) {
        rows.push({ term: r.slot_term || 1, area: r.slot_area, time, cohort: cohort === '전체' ? '' : cohort, program: x.program, place: x.place || '', capacity: Number.isInteger(x.target) ? x.target : null, grade: x.grade, class: x.class, number: x.number });
      }
    }
    return rows;
  };
  /** 받는 서버가 잠들어 있거나 잠깐 느릴 때를 넘긴다: 연결 실패·시간 초과·5xx 는 조금 기다렸다가 두 번 더 보낸다(같은 내용을 다시 받아도 결과는 같다) */
  async function freesemCall(args) {
    const waits = opts.freesemRetry || [3000, 8000];
    for (let i = 0; ; i++) {
      try {
        const r = await freesem.call({ ...args, allowLocal: freesemLocal, timeoutMs: opts.freesemTimeout || 30000 });
        if (r.status < 500 || i >= waits.length) return r;
      } catch (e) { if (!(e instanceof freesem.LinkError) || !e.retry || i >= waits.length) throw e; }
      await new Promise((ok) => setTimeout(ok, waits[i]));
    }
  }
  const freesemBusy = new Map(); // 묶음 → 보내는 중인 전송(같은 묶음을 겹쳐 보내지 않는다)
  /** 묶음 전체를 보내고 결과를 남긴다. mode: apply 저장 · preview 요약만. 실패해도 던지지 않고 결과로 돌려준다 */
  async function freesemSend(schoolId, groupKey, { auto = false, actor = 'system', mode = 'apply' } = {}) {
    const apply = mode === 'apply'; // 미리 확인은 받는 쪽에 아무것도 남기지 않으므로 겹쳐도 된다(전송을 가로막지 않는다)
    if (apply && freesemBusy.has(groupKey)) return freesemBusy.get(groupKey);
    const job = (async () => {
      let ok = false, text = '', failed = [], sent = 0, notes = [], warnings = [];
      try {
        const link = freesemLink(schoolId);
        if (!link) throw new freesem.LinkError('자유학기 사이트 연동을 먼저 설정해 주세요.');
        if (!link.key) throw new freesem.LinkError('연동 키를 다시 넣어 주세요.');
        const rounds = db.all('SELECT * FROM rounds WHERE group_key = ? AND school_id = ? ORDER BY group_sort, id', groupKey, schoolId);
        if (!rounds.length) throw new freesem.LinkError('묶음을 찾을 수 없습니다.');
        const preview = mode === 'preview';
        // 선생님이 직접 보낼 때는 공개 전(배정 검토) 결과도 보낸다: 자유학기 사이트에서 검토 · 준비를 끝낸 뒤 학생에게 공개한다. 공개할 때 저절로 나가는 것은 공개한 시간대만
        const rows = freesemRows(rounds, preview || !auto);
        sent = rows.length;
        if (!rows.length) throw new freesem.LinkError(preview || !auto ? '아직 배정한 시간대가 없습니다. 배정한 뒤 보내 주세요.' : '공개한 시간대가 없습니다. 결과를 공개한 뒤 보내 주세요.');
        if (rows.length > 20000) throw new freesem.LinkError('한 번에 보낼 수 있는 양(20,000줄)을 넘습니다.');
        // 받는 쪽이 통째로 거절할 내용은 보내기 전에 여기서 알려 준다
        const seen = new Map();
        for (const x of rows) seen.set(x.area + '|' + x.time + '|' + x.program, { area: x.area, time: x.time, name: x.program });
        const mine = freesem.problemsOf([...seen.values()]);
        if (mine.length) { failed = mine.slice(1); throw new freesem.LinkError(mine[0]); }
        const r = await freesemCall({ base: link.url, key: link.key, method: 'POST', body: { year: rounds[0].year, mode, rows } });
        ok = r.status === 200 && r.data.ok === true;
        const sum = freesem.notesOf(r.data.summary);
        notes = sum.notes; warnings = sum.warnings;
        text = freesem.line(ok ? r.data.message : r.data.error) || (ok ? (preview ? '보낼 수 있습니다' + (sum.count ? ' · ' + sum.count : '') : '자유학기 사이트에 반영했습니다.') : r.status === 401 ? '연동 키가 맞지 않습니다. 키를 다시 넣어 주세요.' : r.status === 404 ? '자유학기 사이트 주소를 확인해 주세요. 찜콩 연동을 받는 곳이 없습니다.' : '자유학기 사이트가 받지 않았습니다. (응답 ' + r.status + ')');
        const said = freesem.lines(r.data.problems).filter((x) => x !== text);
        failed = freesem.lines(r.data.failed).concat(ok ? [] : said).slice(0, 200);
      } catch (e) {
        if (!(e instanceof freesem.LinkError)) console.error('[freesem]', e && e.message);
        text = e instanceof freesem.LinkError ? e.message : '자유학기 사이트로 보내지 못했습니다.';
      }
      if (mode === 'apply') {
        db.run('INSERT INTO freesem_sends (group_key, school_id, at, ok, text, failed, auto, sent) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(group_key) DO UPDATE SET school_id = excluded.school_id, at = excluded.at, ok = excluded.ok, text = excluded.text, failed = excluded.failed, auto = excluded.auto, sent = excluded.sent',
          groupKey, schoolId, iso(), ok ? 1 : 0, text, JSON.stringify(failed), auto ? 1 : 0, sent);
        audit(schoolId, null, actor, ok ? 'FREESEM_SENT' : 'FREESEM_FAILED', (auto ? 'auto' : 'manual') + ' · rows:' + sent);
      }
      return { ok, text, failed, rows: sent, auto, preview: mode === 'preview', notes, warnings };
    })().finally(() => { if (apply) freesemBusy.delete(groupKey); });
    if (apply) freesemBusy.set(groupKey, job);
    return job;
  }
  // 결과를 공개하면 잠시 뒤 묶음 전체를 저절로 보낸다. 「모두 공개」는 시간대를 하나씩 공개하므로, 마지막 공개 뒤에 한 번만 나가게 모은다
  const freesemTimers = new Map();
  const freesemAuto = (schoolId, groupKey, actor) => {
    if (!groupKey || !freesemOn(schoolId) || !db.get('SELECT 1 AS x FROM freesem_links WHERE school_id = ?', schoolId)) return;
    clearTimeout(freesemTimers.get(groupKey));
    const timer = setTimeout(() => {
      freesemTimers.delete(groupKey);
      // 앞선 전송이 아직 가는 중이면(받는 쪽이 느릴 때) 그 전송에는 방금 공개한 시간대가 빠져 있다. 끝난 뒤 한 번 더 보낸다
      const busy = freesemBusy.get(groupKey);
      const go = () => freesemSend(schoolId, groupKey, { auto: true, actor }).catch(() => {});
      if (busy) busy.catch(() => {}).then(go); else go();
    }, opts.freesemDelay == null ? 4000 : opts.freesemDelay);
    if (timer.unref) timer.unref();
    freesemTimers.set(groupKey, timer);
  };

  /**
   * 자유학기 사이트에서 넘어오기: 그 사이트가 연동 키로 서명한 일회용 입장권을 확인하고, 맞으면 이 학교 선생님으로 로그인시킨다.
   * 입장권 = B.S · B = base64url(JSON) · S = base64url(HMAC-SHA256(sha256(연동 키), "freesem-enter-v1." + B))
   * 돌려주는 값: 로그인시킬 선생님 번호, 아니면 null(이유는 밖에 알리지 않는다)
   */
  const originOf = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();
  function freesemEnter(ticket, ip) {
    const ipKey = 'fsenter:' + ip;
    if (isLocked(ipKey, 20) || isLocked('fsenter-all', 600)) return null;
    const fail = (schoolId, why) => {
      addFail(ipKey, 10 * 60000);
      addFail('fsenter-all', 10 * 60000);
      if (schoolId) audit(schoolId, null, 'freesem', 'FREESEM_ENTER_FAILED', why);
      return null;
    };
    const m = /^([A-Za-z0-9_-]{20,3000})\.([A-Za-z0-9_-]{43})$/.exec(String(ticket || ''));
    if (!freeSemester || !m) return fail(null);
    let c;
    try { c = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')); } catch { return fail(null); }
    if (!c || typeof c !== 'object' || typeof c.iss !== 'string' || c.iss.length > 200) return fail(null);
    // 그 주소로 연동해 둔 학교 가운데, 서명이 맞는 학교(주소가 같아도 키가 다르면 다른 학교다)
    const given = Buffer.from(m[2], 'base64url');
    let schoolId = null;
    for (const row of db.all('SELECT school_id, url, key_enc FROM freesem_links')) {
      if (originOf(row.url) !== originOf(c.iss)) continue;
      const key = openKey(row.key_enc);
      if (!key) continue;
      const want = crypto.createHmac('sha256', crypto.createHash('sha256').update(key).digest()).update('freesem-enter-v1.' + m[1]).digest();
      if (given.length === want.length && crypto.timingSafeEqual(given, want)) { schoolId = row.school_id; break; }
    }
    if (!schoolId) return fail(null);
    if (!freesemOn(schoolId)) return fail(null);
    const at = now().getTime();
    if (c.v !== 1 || !Number.isInteger(c.iat) || !Number.isInteger(c.exp)) return fail(schoolId, 'shape');
    if (c.exp <= at || c.iat > at + 2 * 60000 || c.exp - c.iat > 10 * 60000) return fail(schoolId, 'time');
    if (typeof c.n !== 'string' || !/^[0-9a-f]{32}$/.test(c.n) || !Number.isInteger(c.sid) || c.sid < 1) return fail(schoolId, 'shape');
    const name = String(c.name == null ? '' : c.name).normalize('NFKC').replace(/\s+/g, ' ').trim().slice(0, 30);
    return db.tx(() => {
      db.run('DELETE FROM freesem_tickets WHERE exp <= ?', at);
      if (db.get('SELECT 1 AS x FROM freesem_tickets WHERE n = ?', c.n)) return fail(schoolId, 'used'); // 입장권은 한 번만
      db.run('INSERT INTO freesem_tickets (n, exp) VALUES (?,?)', c.n, c.exp);
      let id;
      if (c.admin === true) {
        // 자유학기 담당자 → 이 학교의 관리자(학교를 만든 선생님)
        const a = db.get("SELECT id FROM teachers WHERE school_id = ? AND role = 'ADMIN' AND fs_sid IS NULL ORDER BY id LIMIT 1", schoolId);
        if (!a) return fail(schoolId, 'no-admin');
        id = a.id;
      } else {
        // 교과 선생님만. 외부 강사(개인위탁)는 학교 선생님 화면에 들이지 않는다
        if (c.kind !== '교사' || !name) return fail(schoolId, 'kind');
        const old = db.get('SELECT id, name FROM teachers WHERE school_id = ? AND fs_sid = ?', schoolId, c.sid);
        if (old) {
          id = old.id;
          if (old.name !== name) db.run('UPDATE teachers SET name = ? WHERE id = ?', name, id);
        } else {
          if (db.get('SELECT COUNT(*) AS n FROM teachers WHERE school_id = ? AND fs_sid IS NOT NULL', schoolId).n >= 300) return fail(schoolId, 'too-many');
          // 아이디에 가입 화면에서 쓸 수 없는 글자(:)를 넣고, 비밀번호는 아무도 모르는 값으로 둔다
          const salt = crypto.randomBytes(16).toString('hex');
          const hash = crypto.scryptSync(crypto.randomBytes(32), salt, 64).toString('hex');
          id = db.run("INSERT INTO teachers (school_id, login_id, name, pw_salt, pw_hash, created_at, role, fs_sid) VALUES (?,?,?,?,?,?,'MEMBER',?)", schoolId, `fs:${schoolId}:${c.sid}`, name, salt, hash, iso(), c.sid).lastInsertRowid;
          audit(schoolId, null, `teacher:${id}`, 'TEACHER_JOINED', name + ' (자유학기 사이트)');
        }
      }
      audit(schoolId, null, `teacher:${id}`, 'FREESEM_ENTER', 'sid:' + c.sid + (c.admin === true ? ' admin' : ''));
      return id;
    });
  }

  route('GET', '/api/teacher/freesem', (ctx) => {
    const t = needTeacher(ctx);
    const row = freesemOn(t.school_id) ? db.get('SELECT url, updated_at FROM freesem_links WHERE school_id = ?', t.school_id) : null;
    return { available: freesemOn(t.school_id), canEdit: isAdmin(t), url: row ? row.url : '', keySet: !!row, updatedAt: row ? row.updated_at : null };
  });
  // 저장하기 전에 그 주소와 키로 실제로 연결해 본다. 연결되지 않으면 저장하지 않는다
  route('PUT', '/api/teacher/freesem', async (ctx) => {
    const t = needAdmin(ctx);
    needFreesem(t);
    const lock = 'freesem-set:' + t.school_id;
    if (isLocked(lock, 20)) throw new HttpError(429, 'TOO_MANY', '잠시 후 다시 시도해 주세요.');
    addFail(lock, 10 * 60 * 1000);
    let url, key;
    try {
      url = freesem.normalizeBase(ctx.body.url, freesemLocal);
      const old = freesemLink(t.school_id);
      // 주소를 바꾸면 키도 다시 넣는다(저장해 둔 키가 다른 주소로 나가지 않게)
      key = ctx.body.key ? freesem.cleanKey(ctx.body.key) : old && old.url === url && old.key ? old.key : null;
      if (!key) throw new freesem.LinkError('연동 키를 넣어 주세요.');
    } catch (e) { if (e instanceof freesem.LinkError) throw bad(e.message, 'FREESEM_INPUT'); throw e; }
    let r;
    try { r = await freesemCall({ base: url, key }); } catch (e) {
      if (e instanceof freesem.LinkError) throw bad(e.message, 'FREESEM_UNREACHABLE');
      throw e;
    }
    if (r.status === 401) throw bad('연동 키가 맞지 않습니다. 자유학기 사이트에서 키를 다시 확인해 주세요.', 'FREESEM_KEY');
    if (r.status !== 200 || r.data.ok !== true) throw bad(freesem.line(r.data.error) || '자유학기 사이트가 응답하지 않았습니다. 주소를 확인해 주세요. (응답 ' + r.status + ')', 'FREESEM_UNREACHABLE');
    db.run('INSERT INTO freesem_links (school_id, url, key_enc, updated_at) VALUES (?,?,?,?) ON CONFLICT(school_id) DO UPDATE SET url = excluded.url, key_enc = excluded.key_enc, updated_at = excluded.updated_at', t.school_id, url, sealKey(key), iso());
    audit(t.school_id, null, 'teacher:' + t.id, 'FREESEM_LINKED', url);
    return { ok: true, url, school: freesem.line(r.data.school, 60), year: Number.isInteger(r.data.year) ? r.data.year : null };
  });
  route('POST', '/api/teacher/freesem/delete', (ctx) => {
    const t = needAdmin(ctx);
    db.run('DELETE FROM freesem_links WHERE school_id = ?', t.school_id);
    audit(t.school_id, null, 'teacher:' + t.id, 'FREESEM_UNLINKED');
    return { ok: true };
  });
  route('GET', '/api/teacher/groups/:key/freesem', (ctx) => {
    const t = needTeacher(ctx);
    const g = groupRow(ctx.params.key, t);
    const on = freesemOn(t.school_id);
    return { available: on, linked: on && !!db.get('SELECT 1 AS x FROM freesem_links WHERE school_id = ?', t.school_id), canEdit: isAdmin(t), last: on ? freesemLast(g.key, t.school_id) : null };
  });
  // 자유학기 사이트에 선생님들이 낸 프로그램 조사(영역 · 1기 · 2기 프로그램명)를 가져온다. 여기서는 저장하지 않는다(수업 표에 넣고 선생님이 저장한다)
  route('GET', '/api/teacher/groups/:key/freesem/programs', async (ctx) => {
    const t = needTeacher(ctx);
    needFreesem(t);
    const g = groupRow(ctx.params.key, t);
    const lock = 'freesem-load:' + t.school_id;
    if (isLocked(lock, 30)) throw new HttpError(429, 'TOO_MANY', '잠시 후 다시 시도해 주세요.');
    addFail(lock, 10 * 60 * 1000);
    const link = freesemLink(t.school_id);
    if (!link) throw bad('자유학기 사이트 연동을 먼저 설정해 주세요. (학교 관리자가 주소와 연동 키를 넣습니다)', 'FREESEM_NOT_LINKED');
    if (!link.key) throw bad('연동 키를 다시 넣어 주세요.', 'FREESEM_KEY');
    let r;
    try { r = await freesemCall({ base: link.url, key: link.key, sub: '/programs' }); } catch (e) {
      if (e instanceof freesem.LinkError) throw bad(e.message, 'FREESEM_UNREACHABLE');
      throw e;
    }
    if (r.status === 401) throw bad('연동 키가 맞지 않습니다. 키를 다시 넣어 주세요.', 'FREESEM_KEY');
    if (r.status === 404) throw bad('자유학기 사이트가 아직 프로그램 조사를 내주지 않습니다. 자유학기 사이트를 새로 올린 뒤 다시 눌러 주세요.', 'FREESEM_UNREACHABLE');
    if (r.status !== 200 || r.data.ok !== true) throw bad('자유학기 사이트에서 가져오지 못했습니다. (응답 ' + r.status + ')', 'FREESEM_UNREACHABLE');
    const year = Number.isInteger(r.data.year) ? r.data.year : null;
    return { year, sameYear: year === g.year, programs: freesem.surveyOf(r.data.programs) };
  });
  route('POST', '/api/teacher/groups/:key/freesem', async (ctx) => {
    const t = needTeacher(ctx);
    needFreesem(t);
    const g = groupRow(ctx.params.key, t);
    const lock = 'freesem-send:' + t.school_id;
    if (isLocked(lock, 30)) throw new HttpError(429, 'TOO_MANY', '잠시 후 다시 시도해 주세요.');
    addFail(lock, 10 * 60 * 1000);
    return freesemSend(t.school_id, g.key, { actor: 'teacher:' + t.id, mode: ctx.body.mode === 'preview' ? 'preview' : 'apply' });
  });

  route('POST', '/api/teacher/groups/:key/delete', (ctx) => {
    const t = needTeacher(ctx);
    const g = groupRow(ctx.params.key, t);
    db.tx(() => {
      db.run('DELETE FROM inquiries WHERE school_id = ? AND round_id IN (SELECT id FROM rounds WHERE group_key = ? AND school_id = ?)', t.school_id, g.key, t.school_id);
      db.run('DELETE FROM rounds WHERE group_key = ? AND school_id = ?', g.key, t.school_id); // 딸린 자료는 함께 지워진다
      db.run('DELETE FROM groups WHERE key = ?', g.key);
      db.run('DELETE FROM freesem_sends WHERE group_key = ?', g.key);
      audit(t.school_id, null, `teacher:${t.id}`, 'GROUP_DELETED');
    });
    return { ok: true };
  });

  /** 묶음의 시간대(모집)들. 두 번째 값이 교사면 그 교사가 볼 수 있는 것만, 학교 번호면 그 학교 것만 */
  const groupRounds = (key, scope) => db.all('SELECT * FROM rounds WHERE group_key = ? ORDER BY group_sort, id', key)
    .filter((r) => !scope || (typeof scope === 'object' ? owns(scope, r) : r.school_id === scope));

  route('GET', '/api/teacher/groups/:key/qr.svg', async (ctx) => {
    const t = needTeacher(ctx);
    if (!groupRounds(ctx.params.key, t).length) throw new HttpError(404, 'NOT_FOUND', '묶음을 찾을 수 없습니다.');
    const svg = await QRCode.toString(joinUrl(ctx.req, ctx.params.key, 'g'), { type: 'svg', margin: 2, errorCorrectionLevel: 'M' });
    return { raw: svg, type: 'image/svg+xml' };
  });

  // 묶음 한 번에 준비: 같은 프로그램 목록을 고른 시간대들에 넣는다(이름이 같은 프로그램은 번호를 유지)
  route('PUT', '/api/teacher/groups/:key/programs', (ctx) => {
    const t = needTeacher(ctx);
    const clean = cleanPrograms(ctx.body.programs, t.school_id);
    const ids = ctx.body.roundIds;
    if (!Array.isArray(ids) || !ids.length) throw bad('넣을 시간대를 골라 주세요.');
    return db.tx(() => {
      const rounds = groupRounds(ctx.params.key, t).filter((r) => ids.includes(r.id));
      if (!rounds.length) throw new HttpError(404, 'NOT_FOUND', '묶음을 찾을 수 없습니다.');
      for (const r of rounds) {
        if (r.status !== 'PREP') throw new HttpError(409, 'WRONG_STATUS', `${r.slot_label}: 준비 단계에서만 프로그램을 바꿀 수 있습니다.`);
        const byName = new Map(db.all('SELECT id, name FROM programs WHERE round_id = ?', r.id).map((p) => [p.name, p.id]));
        clean.forEach((p, i) => {
          const pid = byName.get(p.name);
          if (pid) {
            db.run('UPDATE programs SET description = ?, place = ?, target = ?, max_capacity = ?, sort = ? WHERE id = ?', p.description, p.place, p.target, p.max, i, pid);
            byName.delete(p.name);
          } else db.run('INSERT INTO programs (school_id, round_id, name, description, place, target, max_capacity, sort) VALUES (?,?,?,?,?,?,?,?)', t.school_id, r.id, p.name, p.description, p.place, p.target, p.max, i);
        });
        for (const pid of byName.values()) db.run('DELETE FROM programs WHERE id = ?', pid);
        reconcileApplications(t, r.id);
      }
      audit(t.school_id, rounds[0].id, `teacher:${t.id}`, 'GROUP_PROGRAMS', `시간대 ${rounds.length}개 · 프로그램 ${clean.length}개`);
      return { applied: rounds.length };
    });
  });

  // ───────── 자리 현황: 막힌 학생 보기 · 정원 늘리기 · 교사가 자리 넣기(접수 중·마감 뒤, 배정 전) ─────────
  /** 자리를 손볼 수 있는 자유학기 묶음의 시간대들 */
  function seatRounds(ctx) {
    const t = needTeacher(ctx);
    const rounds = groupRounds(ctx.params.key, t);
    if (!rounds.length) throw new HttpError(404, 'NOT_FOUND', '묶음을 찾을 수 없습니다.');
    if (!isFcfs(rounds[0]) || isSolo(rounds[0])) throw bad('선착순 묶음에서만 쓸 수 있습니다.');
    return { t, rounds };
  }
  const seatEditable = (r) => { if (r.status !== 'OPEN' && r.status !== 'CLOSED') throw new HttpError(409, 'WRONG_STATUS', '접수 중이거나 마감한 뒤, 배정하기 전에만 할 수 있습니다.'); };
  /** 정원을 바꾼다. 묶음 설정(수업 표)에도 같이 적어, 준비 단계로 되돌렸다 다시 열어도 그대로이게 한다 */
  function setCapacity(t, round, program, capacity) {
    db.run('UPDATE programs SET target = ? WHERE id = ?', capacity, program.id);
    const g = db.get('SELECT * FROM groups WHERE key = ?', round.group_key);
    if (g) {
      const cfg = groupConfig(g);
      const [term, area, cohort, time] = String(round.slot_key || '').split('|');
      const list = cfg.programs[area] || [];
      const i = list.findIndex((p) => p.name === program.name && p.cohort === cohort && p.time === time && (!p.term || p.term === Number(term)));
      if (i >= 0) {
        // 모든 기에 함께 쓰는 줄이면 기마다 한 줄로 나눠, 이 기의 정원만 바꾼다
        const split = !list[i].term && g.terms > 1 ? Array.from({ length: g.terms }, (_, k) => ({ ...list[i], term: k + 1 })) : [{ ...list[i] }];
        for (const p of split) if (!p.term || p.term === Number(term)) p.capacity = capacity;
        list.splice(i, 1, ...split);
        db.run('UPDATE groups SET config = ? WHERE key = ?', JSON.stringify(cfg), g.key);
      }
    }
    audit(t.school_id, round.id, `teacher:${t.id}`, 'SEAT_CAPACITY', `program:${program.id} ${program.target} → ${capacity}`);
  }
  route('GET', '/api/teacher/groups/:key/seats', (ctx) => {
    const { rounds } = seatRounds(ctx);
    const { input } = groupInput(rounds[0]);
    const taken = new Map(), mine = new Map(), chosen = new Set();
    const program = new Map(input.programs.map((p) => [p.id, p]));
    for (const [k, slot, pid] of input.claims) {
      taken.set(pid, (taken.get(pid) || 0) + 1);
      chosen.add(`${slot}|${k}`);
      if (!mine.has(k)) mine.set(k, new Set());
      mine.get(k).add(program.get(pid).key);
    }
    const banned = new Set(input.forbidden.map(([k, pid]) => `${k}|${pid}`));
    const waiting = new Map();
    for (const slot of input.slots) {
      const list = input.programs.filter((p) => p.slot === slot.id);
      for (const k of slot.students) {
        if (chosen.has(`${slot.id}|${k}`)) continue;
        const blocked = list.filter((p) => (mine.has(k) && mine.get(k).has(p.key)) || banned.has(`${k}|${p.id}`)).map((p) => p.id);
        // 막힘: 겹치지 않는 빈자리가 한 곳 이하(서버가 갈 곳을 남겨 두므로 0곳까지 가는 일은 드물다)
        const stuck = list.filter((p) => !blocked.includes(p.id) && (taken.get(p.id) || 0) < p.capacity).length <= 1;
        if (!waiting.has(k)) waiting.set(k, []);
        waiting.get(k).push({ roundId: slot.id, stuck, blocked });
      }
    }
    return {
      slots: rounds.map((r) => ({ id: r.id, label: r.slot_label, status: r.status, programs: programsOf(r.id).map((p) => ({ id: p.id, name: p.name, capacity: p.target, taken: taken.get(p.id) || 0 })) })),
      waiting: [...waiting].map(([k, slots]) => { const [grade, cls, number] = k.split('-').map(Number); return { grade, class: cls, number, slots }; }).sort((a, b) => a.grade - b.grade || a.class - b.class || a.number - b.number),
    };
  });
  route('PUT', '/api/teacher/groups/:key/capacity', (ctx) => {
    const { t } = seatRounds(ctx);
    const capacity = ctx.body.capacity;
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 999) throw bad('정원은 1 이상의 숫자여야 합니다.');
    return db.tx(() => {
      const { rounds } = seatRounds(ctx);
      const p = db.get('SELECT * FROM programs WHERE id = ?', Number(ctx.body.programId));
      const round = p && rounds.find((r) => r.id === p.round_id);
      if (!round) throw new HttpError(404, 'NOT_FOUND', '프로그램을 찾을 수 없습니다.');
      seatEditable(round);
      if (capacity < p.target) {
        const { input } = groupInput(round);
        const n = input.claims.filter(([, , pid]) => pid === p.id).length;
        if (capacity < n) throw new HttpError(409, 'CAPACITY_TAKEN', `이미 ${n}명이 신청해 그보다 줄일 수 없습니다.`);
        const before = fcfs.shortage(input);
        input.programs.find((x) => x.id === p.id).capacity = capacity;
        if (fcfs.shortage(input) > before) throw new HttpError(409, 'CAPACITY_NEEDED', '줄이면 아직 못 고른 학생이 겹치지 않게 들어갈 자리가 모자랍니다.');
      }
      if (capacity !== p.target) setCapacity(t, round, p, capacity);
      return { ok: true, capacity };
    });
  });
  // 교사가 학생 한 명을 자리에 넣는다. 정원이 찼으면 raise 일 때만 한 명 늘려 넣는다. 중복 불가와 참여 제한은 그대로 지킨다
  route('POST', '/api/teacher/groups/:key/place', (ctx) => {
    const { t } = seatRounds(ctx);
    const b = ctx.body;
    return db.tx(() => {
      const { rounds } = seatRounds(ctx);
      const round = rounds.find((r) => r.id === Number(b.roundId));
      if (!round) throw new HttpError(404, 'NOT_FOUND', '시간대를 찾을 수 없습니다.');
      seatEditable(round);
      const st = db.get('SELECT * FROM students WHERE round_id = ? AND grade = ? AND class = ? AND number = ?', round.id, Number(b.grade), Number(b.class), Number(b.number));
      if (!st) throw new HttpError(404, 'NOT_FOUND', '학생을 찾을 수 없습니다.');
      const p = programIn(round, b.programId);
      const done = typeof b.requestId === 'string' && db.get('SELECT receipt FROM application_versions WHERE round_id = ? AND student_id = ? AND request_id = ?', round.id, st.id, b.requestId);
      if (done) return { ok: true, raised: false, capacity: p.target, receipt: done.receipt }; // 같은 요청이 다시 왔다: 정원을 또 늘리지 않는다
      const cur = db.get('SELECT * FROM applications WHERE round_id = ? AND student_id = ?', round.id, st.id);
      if (cur && cur.kind === 'SUBMITTED') throw new HttpError(409, 'ALREADY_PICKED', '그사이 학생이 이 시간을 골랐습니다. 화면을 새로 고쳤습니다.');
      const res = fcfs.tryClaim(groupInput(round).input, skey(st), round.id, p.id);
      const raised = !res.ok && (res.code === 'FULL' || (res.code === 'HELD' && !res.self)); // 이 학생 자신의 다른 시간이 막히는 것(self)은 정원을 늘려도 풀리지 않는다: 교사가 넣는 것은 그대로 받는다
      if (raised) {
        if (b.raise !== true) throw new HttpError(409, 'NEED_RAISE', `"${p.name}"의 정원을 한 명 늘려야 넣을 수 있습니다.`);
        setCapacity(t, round, p, p.target + 1);
      }
      const out = saveApplication({ roundId: round.id, student: st, actor: `teacher:${t.id}`, kind: 'SUBMITTED', prefs: [p.id], note: '', requestId: b.requestId, baseVersion: cur ? cur.version : 0, ownSeat: raised || !!res.self });
      return { ok: true, raised, capacity: p.target + (raised ? 1 : 0), receipt: out.receipt };
    });
  });

  // 선착순 묶음 배정: 잡은 자리는 그대로 확정하고, 못 잡은 시간대만 남은 자리에 무작위로 채운다. 모든 시간대를 한 번에 한다.
  route('POST', '/api/teacher/groups/:key/allocate', (ctx) => {
    const t = needTeacher(ctx);
    return db.tx(() => {
      const rounds = groupRounds(ctx.params.key, t);
      if (!rounds.length) throw new HttpError(404, 'NOT_FOUND', '묶음을 찾을 수 없습니다.');
      if (!isFcfs(rounds[0])) throw bad('선착순 묶음이 아닙니다. 시간대마다 배정해 주세요.');
      if (rounds.every((r) => verifiedRun(r.id))) return { ok: true }; // 두 번 눌러도 결과는 하나
      const open = rounds.filter((r) => r.status !== 'CLOSED');
      if (open.length) throw new HttpError(409, 'WRONG_STATUS', `모든 시간대를 마감한 뒤 배정합니다. (${open.map((r) => r.slot_label).join(', ')})`);
      const { input, idOf } = groupInput(rounds[0]);
      const out = fcfs.fill(input, rounds[0].lottery_seed || engine.newSeed());
      const check = fcfs.verify(input, out.fills);
      const at = iso();
      const claimed = new Map(input.claims.map(([s, slot, p]) => [`${slot}|${s}`, p]));
      const filled = new Map(out.fills.map(([s, slot, p]) => [`${slot}|${s}`, p]));
      const forced = new Map(out.flags.map((f) => [`${f.slot}|${f.student}`, f.why]));
      for (const r of rounds) {
        const unsubmitted = new Set(db.all('SELECT id FROM students WHERE round_id = ? AND id NOT IN (SELECT student_id FROM applications WHERE round_id = ?)', r.id, r.id).map((s) => s.id));
        for (const sid of unsubmitted) markUnsubmitted(t, r.id, sid, at);
        const snap = buildSnapshot(r);
        const flagged = input.slots.find((s) => s.id === r.id).students.filter((k) => forced.has(`${r.id}|${k}`));
        const verification = {
          ok: check.ok && !flagged.length, method: out.method,
          checks: [...check.checks, ...(flagged.length ? [{ name: 'FORCED', label: `겹치지 않는 자리가 없어 조건을 풀어 배정 ${flagged.length}명 (${flagged.join(', ')})`, ok: false, detail: '' }] : [])],
        };
        const run = db.run(
          'INSERT INTO runs (school_id, round_id, status, algorithm, seed, snapshot_hash, snapshot, verification, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
          t.school_id, r.id, 'VERIFIED', fcfs.ALGORITHM, r.lottery_seed || '', snap.hash, snap.snapshot, JSON.stringify(verification), t.id, at
        );
        for (const k of input.slots.find((s) => s.id === r.id).students) {
          const sid = idOf.get(`${r.id}|${k}`);
          const mine = claimed.get(`${r.id}|${k}`);
          // 단계: 1 = 선착순으로 잡은 자리, R = 남은 자리 무작위
          db.run('INSERT INTO results (run_id, student_id, program_id, stage, trail) VALUES (?,?,?,?,?)', run.lastInsertRowid, sid, mine || filled.get(`${r.id}|${k}`), mine ? '1' : 'R',
            JSON.stringify({ trail: [], noPreference: !mine, unsubmitted: unsubmitted.has(sid), forced: forced.get(`${r.id}|${k}`) || null }));
        }
        db.run("UPDATE rounds SET status = 'REVIEW' WHERE id = ?", r.id);
        audit(t.school_id, r.id, `teacher:${t.id}`, 'ALLOCATED', `run:${run.lastInsertRowid} ${fcfs.ALGORITHM} ${out.method}`);
      }
      return { ok: true, method: out.method, filled: out.fills.length, forced: out.flags.length };
    });
  });

  // 선착순 묶음 배정 취소: 무작위로 채운 자리만 지운다. 학생이 잡은 자리는 그대로 남는다.
  route('POST', '/api/teacher/groups/:key/unallocate', (ctx) => {
    const t = needTeacher(ctx);
    return db.tx(() => {
      const rounds = groupRounds(ctx.params.key, t);
      if (!rounds.length) throw new HttpError(404, 'NOT_FOUND', '묶음을 찾을 수 없습니다.');
      const published = rounds.filter((r) => r.status === 'PUBLISHED');
      if (published.length) throw new HttpError(409, 'WRONG_STATUS', `공개한 시간대는 먼저 공개를 취소해 주세요. (${published.map((r) => r.slot_label).join(', ')})`);
      for (const r of rounds.filter((x) => x.status === 'REVIEW')) {
        db.run("UPDATE rounds SET status = 'CLOSED', active_run_id = NULL WHERE id = ?", r.id);
        db.run('DELETE FROM runs WHERE round_id = ?', r.id);
        db.run('DELETE FROM applications WHERE round_id = ? AND note = ?', r.id, UNSUBMITTED_NOTE);
        audit(t.school_id, r.id, `teacher:${t.id}`, 'ALLOCATION_CANCELLED', 'group');
      }
      return { ok: true };
    });
  });

  // 학생 화면 미리보기용: 묶음의 시간대와 프로그램을 학생이 보는 모양으로(신청·학생 정보는 넣지 않는다)
  route('GET', '/api/teacher/groups/:key/preview', (ctx) => {
    const t = needTeacher(ctx);
    const rounds = groupRounds(ctx.params.key, t);
    if (!rounds.length) throw new HttpError(404, 'NOT_FOUND', '묶음을 찾을 수 없습니다.');
    return {
      info: { title: rounds[0].group_title, contact: rounds[0].contact, mode: rounds[0].group_mode, solo: isSolo(rounds[0]), auth: studentAuth(rounds[0].auth_mode), notice: rounds[0].notice || '' },
      slots: rounds.map((r) => ({
        id: r.id, slug: r.slug, label: r.slot_label, area: r.slot_area, deadlineAt: r.deadline_at,
        programs: programsOf(r.id).map((p) => ({ id: p.id, name: p.name, description: p.description, place: p.place, capacity: p.target, left: p.target })),
      })),
    };
  });

  // 미리보기 틀 안에서 공통 화면의 모집을 눌렀을 때: 그 모집의 학생 화면을 예시 학생으로 보여 줄 자료.
  // 교사 접속으로만 읽을 수 있고, 아무것도 바꾸지 않는다.
  route('GET', '/api/teacher/preview', (ctx) => {
    const t = needTeacher(ctx);
    const url = String(ctx.query.get('url') || '');
    const portal = `/s/${schoolSlug(t.school_id)}`;
    let rounds = [];
    if (url.startsWith('/g/')) rounds = groupRounds(url.slice(3), t);
    else if (url.startsWith('/r/')) {
      const r = db.get('SELECT * FROM rounds WHERE slug = ? AND school_id = ?', url.slice(3), t.school_id);
      if (owns(t, r)) rounds = isFcfs(r) ? groupRounds(r.group_key, t) : [r];
    }
    if (!rounds.length) throw new HttpError(404, 'NOT_FOUND', '모집을 찾을 수 없습니다.');
    const first = rounds[0];
    if (isFcfs(first)) {
      // 선착순·자유학기: 명부의 첫 학생이 보는 화면. 접수 중인 시간대는 아직 신청하지 않은 모습으로 보여 준다.
      const s = db.get('SELECT * FROM students WHERE round_id = ? ORDER BY grade, class, number LIMIT 1', first.id) || { grade: first.grade || 1, class: 1, number: 1, name: '김하늘' };
      const twins = new Map();
      for (const r of rounds) {
        const twin = db.get('SELECT * FROM students WHERE round_id = ? AND grade = ? AND class = ? AND number = ?', r.id, s.grade, s.class, s.number);
        if (twin) twins.set(r.id, twin);
      }
      const view = groupView(s, rounds, twins);
      for (const slot of view.slots) if (slot.status === 'open') { slot.claim = null; slot.byTeacher = false; }
      return { kind: 'group', portal, pkey: first.group_key, info: { title: first.group_title, contact: first.contact, mode: first.group_mode, solo: isSolo(first), auth: studentAuth(first.auth_mode), notice: groupNotice(rounds, s) }, view };
    }
    const pub = publicRound(first);
    const all = programsOf(first.id);
    // 결과가 공개된 모집은 배정받은 학생 한 명의 결과 화면, 그 밖에는 신청 화면
    const shown = pub.status === 'published' && first.active_run_id
      ? db.get('SELECT s.* FROM results x JOIN students s ON s.id = x.student_id WHERE x.run_id = ? ORDER BY s.grade, s.class, s.number LIMIT 1', first.active_run_id) : null;
    const got = shown ? db.get('SELECT p.name, p.place FROM results x JOIN programs p ON p.id = x.program_id WHERE x.run_id = ? AND x.student_id = ?', first.active_run_id, shown.id) : null;
    const app = shown ? db.get('SELECT * FROM applications WHERE round_id = ? AND student_id = ?', first.id, shown.id) : null;
    return {
      kind: 'student', portal, pkey: 'r' + first.id,
      roster: db.all('SELECT grade, class, number, name FROM students WHERE round_id = ? ORDER BY grade, class, number', first.id).map((x) => [x.grade, x.class, x.number, x.name]),
      me: {
        round: pub,
        student: shown ? { grade: shown.grade, class: shown.class, number: shown.number, name: shown.name } : { grade: first.grade || 1, class: 1, number: 1, name: '김하늘' },
        programs: all.map((p) => ({ id: p.id, name: p.name, description: p.description, place: p.place })),
        maxPrefs: Math.min(engine.MAX_PREFS, all.length), taken: [], group: null,
        application: applicationView(app) || null,
        result: got ? { programName: got.name, place: got.place } : null,
      },
    };
  });

  // 묶음 전체 배정표: 학생마다 시간대별 배정 프로그램을 한 줄로(반별 명렬표)
  route('GET', '/api/teacher/groups/:key/table', (ctx) => {
    const t = needTeacher(ctx);
    const rounds = groupRounds(ctx.params.key, t);
    if (!rounds.length) throw new HttpError(404, 'NOT_FOUND', '묶음을 찾을 수 없습니다.');
    const students = new Map();
    const slots = [];
    const sample = ctx.query.get('sample') === '1' && isDemo(t.school_id) && isFcfs(rounds[0]);
    const lessons = []; // 한 줄 = 학생 한 명의 수업 하나(자유학기 운영 사이트가 읽는 모양)
    for (const r of rounds) {
      const run = verifiedRun(r.id);
      if (!run && sample) { // 체험: 배정하기 전에도 지금 신청한 대로 출석부가 어떻게 나오는지 본다
        const [, , cohort = '', time = ''] = String(r.slot_key || '').split('|');
        for (const x of db.all("SELECT s.grade, s.class, s.number, s.name, p.name AS program, p.place, p.target FROM applications a JOIN students s ON s.id = a.student_id JOIN programs p ON p.id = json_extract(a.prefs, '$[0]') WHERE a.round_id = ? AND a.kind = 'SUBMITTED'", r.id)) lessons.push({ term: r.slot_term, area: r.slot_area, time, cohort, program: x.program, place: x.place, capacity: x.target, grade: x.grade, class: x.class, number: x.number, name: x.name });
      }
      if (!run) continue;
      const col = r.slot_col || r.slot_label;
      if (!slots.includes(col)) slots.push(col);
      const [, , cohort = '', time = ''] = String(r.slot_key || '').split('|');
      for (const x of db.all('SELECT s.grade, s.class, s.number, s.name, p.name AS program, p.place, p.target FROM results x JOIN students s ON s.id = x.student_id JOIN programs p ON p.id = x.program_id WHERE x.run_id = ?', run.id)) lessons.push({ term: r.slot_term || 1, area: r.slot_area, time, cohort: cohort === '전체' ? '' : cohort, program: x.program, place: x.place, capacity: x.target, grade: x.grade, class: x.class, number: x.number, name: x.name });
      for (const row of db.all('SELECT s.grade, s.class, s.number, s.name, p.name AS program FROM results x JOIN students s ON s.id = x.student_id JOIN programs p ON p.id = x.program_id WHERE x.run_id = ?', run.id)) {
        const k = `${row.grade}-${row.class}-${row.number}`;
        if (!students.has(k)) students.set(k, { grade: row.grade, class: row.class, number: row.number, name: row.name, programs: {} });
        students.get(k).programs[col] = row.program;
      }
    }
    audit(t.school_id, rounds[0].id, `teacher:${t.id}`, 'EXPORTED', 'group-table');
    return {
      title: rounds[0].group_title, year: rounds[0].year, slots,
      lessons: lessons.sort((a, b) => a.term - b.term || a.grade - b.grade || a.class - b.class || a.number - b.number),
      pending: rounds.filter((r) => !verifiedRun(r.id)).map((r) => r.slot_label),
      rows: [...students.values()].sort((a, b) => a.grade - b.grade || a.class - b.class || a.number - b.number),
    };
  });

  // ── 학생코드: 원문은 발급 응답에서 한 번만 제공하고 서버에는 검증값만 남긴다 ──
  function issueCodes(round, students, teacher) {
    const out = [];
    db.tx(() => {
      for (const s of students) {
        const code = genCode();
        db.run('UPDATE students SET code_hash = ?, code_version = code_version + 1 WHERE id = ?', codeHash(s.id, code), s.id);
        db.run('DELETE FROM student_sessions WHERE student_id = ?', s.id); // 이전 코드로 만든 세션 폐기
        out.push({ grade: s.grade, class: s.class, number: s.number, name: s.name, code: code.slice(0, 4) + '-' + code.slice(4) });
      }
      audit(teacher.school_id, round.id, `teacher:${teacher.id}`, 'CODES_ISSUED', `${students.length}명`);
    });
    return out;
  }
  route('POST', '/api/teacher/rounds/:id/codes', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    needStatus(round, 'PREP', 'OPEN');
    if (round.auth_mode === 'SCHOOL') throw bad('이 모집은 학교 코드를 씁니다. 코드는 학교 설정에서 발급합니다.', 'SCHOOL_ROUND');
    const all = studentsOf(round.id);
    const targets = ctx.body.mode === 'all' ? all : all.filter((s) => !s.code_hash);
    if (ctx.body.mode === 'all' && round.status !== 'PREP') throw new HttpError(409, 'WRONG_STATUS', '접수 중에는 전체 재발급 대신 학생별 재발급을 사용해 주세요.');
    return { codes: issueCodes(round, targets, t) };
  });
  route('POST', '/api/teacher/rounds/:id/students/:sid/code', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    const s = db.get('SELECT * FROM students WHERE id = ? AND round_id = ?', Number(ctx.params.sid), round.id);
    if (!s) throw new HttpError(404, 'NOT_FOUND', '학생을 찾을 수 없습니다.');
    if (round.auth_mode === 'SCHOOL') return { codes: issueSchoolCodes(t, [schoolStudent(t.school_id, s.grade, s.class, s.number)].filter(Boolean)) };
    return { codes: issueCodes(round, [s], t) };
  });

  route('GET', '/api/teacher/rounds/:id/qr.svg', async (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    const svg = await QRCode.toString(joinUrl(ctx.req, round.slug), { type: 'svg', margin: 2, errorCorrectionLevel: 'M' });
    return { raw: svg, type: 'image/svg+xml' };
  });

  // ── 상태 전환 ──
  route('POST', '/api/teacher/rounds/:id/open', (ctx) => {
    const t = needTeacher(ctx);
    const id = roundFor(t, ctx.params.id).id;
    db.tx(() => {
      const round = db.get('SELECT * FROM rounds WHERE id = ?', id);
      needStatus(round, 'PREP');
      const failed = openChecks(round).filter((c) => !c.ok && !c.soft);
      if (failed.length) throw new HttpError(409, 'NOT_READY', '접수를 시작하려면 먼저 확인이 필요합니다: ' + failed.map((c) => c.text).join(', '));
      // 추첨 기준은 서버의 보안 난수로 한 번만 만들고 보존한다. 교사가 고르거나 다시 뽑을 수 없다.
      db.run("UPDATE rounds SET status = 'OPEN', lottery_seed = COALESCE(lottery_seed, ?) WHERE id = ?", engine.newSeed(), id);
      audit(t.school_id, id, `teacher:${t.id}`, 'OPENED');
    });
    applyPreassign(t, id);
    return { ok: true };
  });

  // 접수 중 → 준비 단계로 돌아가기(접수 멈춤). 학생은 자기 신청을 볼 수만 있고 고칠 수 없다. 추첨 기준은 그대로 둔다.
  route('POST', '/api/teacher/rounds/:id/pause', (ctx) => {
    const t = needTeacher(ctx);
    const id = roundFor(t, ctx.params.id).id;
    db.tx(() => {
      needStatus(db.get('SELECT * FROM rounds WHERE id = ?', id), 'OPEN', 'CLOSED'); // 배정하기 전(접수 중·마감)이면 돌아갈 수 있다
      db.run("UPDATE rounds SET status = 'PREP' WHERE id = ?", id);
      audit(t.school_id, id, `teacher:${t.id}`, 'BACK_TO_PREP');
    });
    return { ok: true };
  });

  route('POST', '/api/teacher/rounds/:id/close', (ctx) => {
    const t = needTeacher(ctx);
    const id = roundFor(t, ctx.params.id).id;
    db.tx(() => {
      needStatus(db.get('SELECT * FROM rounds WHERE id = ?', id), 'OPEN');
      db.run("UPDATE rounds SET status = 'CLOSED' WHERE id = ?", id);
      audit(t.school_id, id, `teacher:${t.id}`, 'CLOSED');
    });
    return { ok: true };
  });

  route('POST', '/api/teacher/rounds/:id/reopen', (ctx) => {
    const t = needTeacher(ctx);
    const id = roundFor(t, ctx.params.id).id;
    const reason = text(ctx.body.reason, 200, '재개 사유'); // 선택 입력. 누가 언제 다시 열었는지는 기록된다
    const deadline = parseDeadline(ctx.body.deadlineAt);
    if (deadline && deadline <= iso()) throw bad('새 마감 시각은 현재보다 뒤여야 합니다.');
    db.tx(() => {
      needStatus(db.get('SELECT * FROM rounds WHERE id = ?', id), 'CLOSED'); // 배정 결과를 본 뒤에는 재개할 수 없다
      db.run("UPDATE rounds SET status = 'OPEN', deadline_at = ? WHERE id = ?", deadline, id);
      audit(t.school_id, id, `teacher:${t.id}`, 'REOPENED', reason);
    });
    return { ok: true };
  });

  // ───────── 배정 뒤 고치기: 전출 · 전입 · 배정 바꾸기 ─────────
  // 배정을 다시 돌리지 않고 교사가 한 명씩 고친다. 고친 내용은 기록에 남고, 검증 결과도 지금 상태로 다시 계산한다.
  function resultTarget(ctx) {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    needStatus(round, 'REVIEW', 'PUBLISHED');
    const run = verifiedRun(round.id);
    if (!run) throw new HttpError(409, 'NO_RUN', '배정 결과가 없습니다. 화면을 새로 고쳐 주세요.');
    return { t, round, run };
  }
  const programIn = (round, id) => {
    const p = db.get('SELECT * FROM programs WHERE id = ? AND round_id = ?', Number(id), round.id);
    if (!p) throw bad('이 모집에 없는 프로그램입니다.');
    return p;
  };
  /** 자유학기 묶음: 이 학생이 다른 시간에 이미 배정받은 프로그램과 중복해서 들을 수 없는 곳이면 막는다 */
  function noOverlap(round, st, p) {
    if (!round.group_key || !isFcfs(round) || isSolo(round)) return;
    const key = dupKeyOf(round.slot_area || round.slot_label, p);
    for (const r of groupRounds(round.group_key, round.school_id)) {
      if (r.id === round.id) continue;
      const run = verifiedRun(r.id);
      const x = run && db.get('SELECT p.* FROM results x JOIN students s ON s.id = x.student_id JOIN programs p ON p.id = x.program_id WHERE x.run_id = ? AND s.grade = ? AND s.class = ? AND s.number = ?', run.id, st.grade, st.class, st.number);
      if (x && dupKeyOf(r.slot_area || r.slot_label, x) === key) throw new HttpError(409, 'SEAT_DUPLICATE', `${st.class}반 ${st.number}번은 ${r.slot_label}에 「${x.name}」이(가) 있어 「${p.name}」과(와) 중복해서 들을 수 없습니다.`);
    }
  }
  /** 직접 고친 뒤: 검증 결과와 입력 기록을 지금 상태로 맞춘다(공개 전 확인에서 "입력이 달라짐"으로 막히지 않게) */
  function afterManual(t, round, run, what) {
    const students = db.all('SELECT id FROM students WHERE round_id = ?', round.id);
    const res = db.all('SELECT student_id, program_id FROM results WHERE run_id = ?', run.id);
    const has = new Set(res.map((r) => r.student_id));
    const missing = students.filter((s) => !has.has(s.id)).length;
    const counts = new Map();
    for (const r of res) counts.set(r.program_id, (counts.get(r.program_id) || 0) + 1);
    const fcfsRound = isFcfs(round);
    const fit = new Map((fcfsRound ? [] : fitTargets(round.id, students.length) || []).map((p) => [p.id, p.target]));
    const off = programsOf(round.id).filter((p) => (fcfsRound ? (counts.get(p.id) || 0) > p.target : (counts.get(p.id) || 0) !== (fit.has(p.id) ? fit.get(p.id) : p.target))).length;
    const banned = new Set(restrictionsOf(round.id).map((r) => `${r.student_id}|${r.program_id}`));
    const violations = res.filter((r) => banned.has(`${r.student_id}|${r.program_id}`)).length;
    let old = {};
    try { old = JSON.parse(run.verification) || {}; } catch { old = {}; }
    const manual = (old.manual || 0) + 1;
    const verification = {
      ok: missing === 0 && off === 0 && violations === 0, manual,
      checks: [
        { name: 'ALL_ASSIGNED_ONCE', label: '전원 배정', ok: missing === 0, detail: `누락 ${missing}` },
        { name: 'TARGETS_MET', label: off ? `${fcfsRound ? '정원을 넘은' : '인원이 달라진'} 프로그램 ${off}개` : fcfsRound ? '정원 이내' : '정원 충족', ok: off === 0, detail: '' },
        { name: 'RESTRICTIONS_RESPECTED', label: '참여 제한 준수', ok: violations === 0, detail: `위반 ${violations}` },
        { name: 'MANUAL', label: `직접 고침 ${manual}건`, ok: true, detail: '' },
      ],
    };
    const snap = buildSnapshot(round);
    db.run('UPDATE runs SET snapshot = ?, snapshot_hash = ?, verification = ? WHERE id = ?', snap.snapshot, snap.hash, JSON.stringify(verification), run.id);
    audit(t.school_id, round.id, `teacher:${t.id}`, 'RESULT_EDITED', what);
  }

  // 배정 바꾸기: 한 학생을 다른 프로그램으로 옮긴다
  route('PUT', '/api/teacher/rounds/:id/students/:sid/result', (ctx) => {
    const { t, round, run } = resultTarget(ctx);
    return db.tx(() => {
      const s = db.get('SELECT * FROM students WHERE id = ? AND round_id = ?', Number(ctx.params.sid), round.id);
      if (!s) throw new HttpError(404, 'NOT_FOUND', '학생을 찾을 수 없습니다.');
      const p = programIn(round, ctx.body.programId);
      noOverlap(round, s, p);
      const cur = db.get('SELECT * FROM results WHERE run_id = ? AND student_id = ?', run.id, s.id);
      if (cur) db.run("UPDATE results SET program_id = ?, stage = 'R', trail = ? WHERE run_id = ? AND student_id = ?", p.id, JSON.stringify({ trail: [], manual: true }), run.id, s.id);
      else db.run("INSERT INTO results (run_id, student_id, program_id, stage, trail) VALUES (?,?,?,'R',?)", run.id, s.id, p.id, JSON.stringify({ trail: [], manual: true }));
      afterManual(t, round, run, `move student:${s.id} → program:${p.id}`);
      return { ok: true };
    });
  });

  // 1:1 맞바꾸기: 두 학생의 배정을 서로 바꾼다. 인원이 그대로라 정원이 찬 프로그램으로도 옮길 수 있다. 바꾼 뒤 검증을 다시 한다
  route('POST', '/api/teacher/rounds/:id/results/swap', (ctx) => {
    const { t, round, run } = resultTarget(ctx);
    const a = Number(ctx.body.a), b = Number(ctx.body.b);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a === b) throw bad('맞바꿀 학생 두 명을 골라 주세요.');
    return db.tx(() => {
      const ra = db.get('SELECT r.* FROM results r JOIN students s ON s.id = r.student_id WHERE r.run_id = ? AND r.student_id = ? AND s.round_id = ?', run.id, a, round.id);
      const rb = db.get('SELECT r.* FROM results r JOIN students s ON s.id = r.student_id WHERE r.run_id = ? AND r.student_id = ? AND s.round_id = ?', run.id, b, round.id);
      if (!ra || !rb) throw new HttpError(404, 'NOT_FOUND', '배정된 학생을 찾을 수 없습니다. 화면을 새로 고쳐 주세요.');
      if (ra.program_id === rb.program_id) throw bad('두 학생이 이미 같은 프로그램입니다.');
      const banned = new Set(restrictionsOf(round.id).map((r) => `${r.student_id}|${r.program_id}`));
      if (banned.has(`${a}|${rb.program_id}`) || banned.has(`${b}|${ra.program_id}`)) throw bad('참여 제한에 걸리는 학생이 있어 맞바꿀 수 없습니다.', 'RESTRICTED');
      const who = (id) => db.get('SELECT * FROM students WHERE id = ?', id);
      noOverlap(round, who(a), programIn(round, rb.program_id));
      noOverlap(round, who(b), programIn(round, ra.program_id));
      const trail = JSON.stringify({ trail: [], manual: true });
      db.run("UPDATE results SET program_id = ?, stage = 'R', trail = ? WHERE run_id = ? AND student_id = ?", rb.program_id, trail, run.id, a);
      db.run("UPDATE results SET program_id = ?, stage = 'R', trail = ? WHERE run_id = ? AND student_id = ?", ra.program_id, trail, run.id, b);
      afterManual(t, round, run, `swap student:${a} ↔ student:${b}`);
      return { ok: true, verification: JSON.parse(db.get('SELECT verification FROM runs WHERE id = ?', run.id).verification) };
    });
  });

  // 전출: 명단과 배정 결과에서 뺀다(신청 기록·접속도 함께 지워진다)
  route('POST', '/api/teacher/rounds/:id/students/:sid/transfer-out', (ctx) => {
    const { t, round, run } = resultTarget(ctx);
    return db.tx(() => {
      const s = db.get('SELECT * FROM students WHERE id = ? AND round_id = ?', Number(ctx.params.sid), round.id);
      if (!s) throw new HttpError(404, 'NOT_FOUND', '학생을 찾을 수 없습니다.');
      db.run('DELETE FROM results WHERE run_id = ? AND student_id = ?', run.id, s.id);
      db.run('DELETE FROM students WHERE id = ?', s.id);
      afterManual(t, round, run, `transfer-out ${s.grade}-${s.class}-${s.number}`);
      return { ok: true };
    });
  });

  // 전입: 명단에 더하고 고른 프로그램에 바로 배정한다
  route('POST', '/api/teacher/rounds/:id/transfer-in', (ctx) => {
    const { t, round, run } = resultTarget(ctx);
    if (round.auth_mode === 'ANON') throw bad('번호만 쓰는 모집은 전입 학생을 추가할 수 없습니다.', 'ANON_ROUND');
    const g = Number(ctx.body.grade), c = Number(ctx.body.class), n = Number(ctx.body.number);
    if (![g, c, n].every((v) => Number.isInteger(v) && v > 0 && v < 1000)) throw bad('학년·반·번호를 숫자로 적어 주세요.');
    const name = codeOnly || round.auth_mode === 'SCHOOL' ? '' : text(ctx.body.name, 40, '이름', true); // 이름 저장 잠금: 학번만
    return db.tx(() => {
      if (db.get('SELECT 1 AS x FROM students WHERE round_id = ? AND grade = ? AND class = ? AND number = ?', round.id, g, c, n)) throw new HttpError(409, 'DUPLICATE', `${g}학년 ${c}반 ${n}번은 이미 명단에 있습니다.`);
      const p = programIn(round, ctx.body.programId);
      noOverlap(round, { grade: g, class: c, number: n }, p);
      const sid = db.run('INSERT INTO students (school_id, round_id, grade, class, number, name) VALUES (?,?,?,?,?,?)', t.school_id, round.id, g, c, n, name).lastInsertRowid;
      db.run("INSERT INTO results (run_id, student_id, program_id, stage, trail) VALUES (?,?,?,'R',?)", run.id, sid, p.id, JSON.stringify({ trail: [], manual: true, transferIn: true }));
      afterManual(t, round, run, `transfer-in ${g}-${c}-${n} → program:${p.id}`);
      let needCode = false; // 학교 코드 모집: 학교 학번에도 올려 두고, 코드가 없으면 알려 준다
      if (round.auth_mode === 'SCHOOL') {
        let x = schoolStudent(t.school_id, g, c, n);
        if (!x) { db.run('INSERT INTO school_students (school_id, grade, class, number, name) VALUES (?,?,?,?,?)', t.school_id, g, c, n, ''); x = schoolStudent(t.school_id, g, c, n); }
        needCode = !x.code_hash;
      }
      return { ok: true, id: sid, needCode };
    });
  });

  // ───────── 문의 ─────────
  // 학생이 들어온 화면에서 선생님께 글을 남기고, 교사는 문의함에서 모아 본다.
  route('POST', '/api/student/inquiry', (ctx) => {
    const s = needStudent(ctx);
    const body = String(ctx.body.text == null ? '' : ctx.body.text).split(String.fromCharCode(13)).join('').trim();
    if (!body) throw bad('문의 내용을 적어 주세요.');
    if (body.length > 500) throw bad('문의는 500자 이내로 적어 주세요.');
    const round = db.get('SELECT * FROM rounds WHERE id = ?', s.round_id);
    const key = `${round.school_id}:${s.grade}-${s.class}-${s.number}`;
    const hourAgo = new Date(new Date(iso()).getTime() - 3600000).toISOString();
    if (db.get('SELECT COUNT(*) AS n FROM inquiries WHERE student_key = ? AND created_at > ?', key, hourAgo).n >= 5) throw new HttpError(429, 'TOO_MANY', '문의를 여러 번 보냈습니다. 잠시 뒤에 다시 보내 주세요.');
    db.run('INSERT INTO inquiries (school_id, round_id, round_title, who, student_key, text, created_at) VALUES (?,?,?,?,?,?,?)',
      round.school_id, round.id, round.group_title || round.title, `${s.grade}-${s.class}-${s.number} ${s.name}`, key, body, iso());
    return { ok: true };
  });
  // 시연용: 교사 화면의 미리보기에서 보낸 문의. 실제 학생 문의와 구분되도록 '테스트'로 표시한다.
  route('POST', '/api/teacher/inquiries/test', (ctx) => {
    const t = needTeacher(ctx);
    const body = String(ctx.body.text == null ? '' : ctx.body.text).split(String.fromCharCode(13)).join('').trim();
    if (!body) throw bad('문의 내용을 적어 주세요.');
    if (body.length > 500) throw bad('문의는 500자 이내로 적어 주세요.');
    const clip = (v, n, d) => (String(v == null ? '' : v).trim().slice(0, n) || d);
    db.run('INSERT INTO inquiries (school_id, teacher_id, round_id, round_title, who, student_key, text, created_at) VALUES (?,?,?,?,?,?,?,?)',
      t.school_id, t.id, null, clip(ctx.body.title, 80, '미리보기'), clip(ctx.body.who, 40, '예시 학생'), 'preview', body, iso());
    return { ok: true };
  });
  // 함께 쓰는 선생님 → 같은 학교 담당자(관리자). 담당자의 문의함에만 보이고, 보낸 사람과 다른 선생님에게는 보이지 않는다.
  route('POST', '/api/teacher/inquiries/staff', (ctx) => {
    const t = needTeacher(ctx);
    if (isAdmin(t)) throw bad('담당자 본인은 보낼 수 없습니다.');
    const body = String(ctx.body.text == null ? '' : ctx.body.text).split(String.fromCharCode(13)).join('').trim();
    if (!body) throw bad('쪽지 내용을 적어 주세요.');
    if (body.length > 500) throw bad('쪽지는 500자 이내로 적어 주세요.');
    const key = `staff:${t.id}`;
    const hourAgo = new Date(new Date(iso()).getTime() - 3600000).toISOString();
    if (db.get('SELECT COUNT(*) AS n FROM inquiries WHERE school_id = ? AND student_key = ? AND created_at > ?', t.school_id, key, hourAgo).n >= 10) throw new HttpError(429, 'TOO_MANY', '쪽지를 여러 번 보냈습니다. 잠시 뒤에 다시 보내 주세요.');
    db.run('INSERT INTO inquiries (school_id, teacher_id, round_id, round_title, who, student_key, text, created_at) VALUES (?,?,?,?,?,?,?,?)',
      t.school_id, null, null, '선생님 쪽지', `${t.name} 선생님${t.dept ? ` · ${t.dept}` : ''}`.slice(0, 80), key, body, iso());
    audit(t.school_id, null, `teacher:${t.id}`, 'STAFF_NOTE_SENT', '');
    return { ok: true };
  });
  /** 이 선생님이 볼 수 있는 문의만 고르는 조건(뒤에 붙는 값 두 개: 학교, 선생님) */
  const INQ = "school_id = ? AND (? IN (SELECT id FROM teachers WHERE role = 'ADMIN') OR round_id IN (SELECT r.id FROM rounds r JOIN teachers o ON o.id = r.owner_id WHERE r.owner_id = teachers_me.id OR o.dept = (SELECT dept FROM teachers WHERE id = teachers_me.id)) OR (round_id IS NULL AND teacher_id = teachers_me.id))";
  const inqWhere = (t) => [INQ.replace(/teachers_me\.id/g, String(Number(t.id))), t.school_id, t.id];
  route('GET', '/api/teacher/inquiries', (ctx) => {
    const t = needTeacher(ctx);
    const [w, ...p] = inqWhere(t);
    return {
      unread: db.get(`SELECT COUNT(*) AS n FROM inquiries WHERE ${w} AND read_at IS NULL`, ...p).n,
      items: db.all(`SELECT * FROM inquiries WHERE ${w} ORDER BY id DESC LIMIT 100`, ...p).map((q) => ({ id: q.id, who: q.who, roundTitle: q.round_title, text: q.text, at: q.created_at, read: !!q.read_at, test: q.student_key === 'preview', staff: String(q.student_key).startsWith('staff:') })),
    };
  });
  route('POST', '/api/teacher/inquiries/read', (ctx) => {
    const t = needTeacher(ctx);
    const [w, ...p] = inqWhere(t);
    db.run(`UPDATE inquiries SET read_at = ? WHERE ${w} AND read_at IS NULL`, iso(), ...p);
    return { ok: true };
  });
  route('POST', '/api/teacher/inquiries/clear', (ctx) => {
    const t = needTeacher(ctx);
    const [w, ...p] = inqWhere(t);
    db.run(`DELETE FROM inquiries WHERE ${w}`, ...p);
    return { ok: true };
  });
  route('POST', '/api/teacher/inquiries/:qid/read', (ctx) => {
    const t = needTeacher(ctx);
    const [w, ...p] = inqWhere(t);
    db.run(`UPDATE inquiries SET read_at = ? WHERE id = ? AND ${w} AND read_at IS NULL`, iso(), Number(ctx.params.qid), ...p);
    return { ok: true };
  });
  route('POST', '/api/teacher/inquiries/:qid/delete', (ctx) => {
    const t = needTeacher(ctx);
    const [w, ...p] = inqWhere(t);
    db.run(`DELETE FROM inquiries WHERE id = ? AND ${w}`, Number(ctx.params.qid), ...p);
    return { ok: true };
  });

  // ───────── 개인정보 수집·이용 동의 ─────────
  // 만 14세 미만은 법정대리인 동의가 필요하다(개인정보 보호법 제22조의2). 찜콩은 보호자 본인 확인(문자 등)을 할 수 없으므로
  // 학교가 정한 학년 이상만 학생 본인이 온라인으로 동의하고, 그 아래 학년은 보호자가 서명한 종이 동의서를 교사가 확인 표시한다.
  function consentState(round, s) {
    const sc = db.get('SELECT * FROM schools WHERE id = ?', round.school_id);
    if (!sc || !sc.consent_on || round.auth_mode === 'OPEN' || round.auth_mode === 'ANON') return null; // 누구나 체험(연수·시연)과 코드만 쓰는 모집(이름·학번이 없음)은 제외
    const rec = db.get('SELECT * FROM consents WHERE school_id = ? AND grade = ? AND class = ? AND number = ?', round.school_id, s.grade, s.class, s.number);
    const same = !!rec && normName(rec.name) === normName(s.name);
    const self = sc.self_grade > 0 && s.grade >= sc.self_grade;
    const p = privacyOf(sc);
    return {
      required: true, self,
      agreed: same && !!rec.agreed && (rec.kind === 'PAPER' || self), // 본인 학년이 아닌 학생의 본인 동의는 인정하지 않는다
      refused: same && !rec.agreed,
      school: sc.name, retention: p.retention || '해당 학년도가 끝날 때', alternative: p.alternative || '종이 신청서',
    };
  }
  function needConsent(round, s) {
    const c = consentState(round, s);
    if (c && !c.agreed) throw new HttpError(403, 'CONSENT_REQUIRED', c.self ? '개인정보 수집·이용에 동의해야 신청할 수 있습니다.' : '보호자 개인정보 동의서가 아직 확인되지 않았습니다. 가정통신문 동의서를 담임 선생님께 내 주세요.');
  }
  const upsertConsent = (schoolId, x, kind, agreed, by) => db.run(
    'INSERT INTO consents (school_id, grade, class, number, name, kind, agreed, at, by) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(school_id, grade, class, number) DO UPDATE SET name = excluded.name, kind = excluded.kind, agreed = excluded.agreed, at = excluded.at, by = excluded.by',
    schoolId, x.grade, x.class, x.number, x.name, kind, agreed ? 1 : 0, iso(), by);
  route('POST', '/api/student/consent', (ctx) => {
    const s = needStudent(ctx);
    const round = db.get('SELECT * FROM rounds WHERE id = ?', s.round_id);
    const c = consentState(round, s);
    if (!c) return { consent: null };
    if (!c.self) throw new HttpError(403, 'GUARDIAN_REQUIRED', '만 14세 미만은 보호자 동의가 필요합니다. 가정통신문 동의서를 보호자 서명을 받아 담임 선생님께 내 주세요.');
    if (typeof ctx.body.agree !== 'boolean') throw bad('동의 여부를 골라 주세요.');
    upsertConsent(round.school_id, s, 'SELF', ctx.body.agree, 'student');
    audit(round.school_id, round.id, 'student', 'CONSENT_SELF', `${s.grade}-${s.class}-${s.number} ${ctx.body.agree ? '동의' : '거부'}`);
    return { consent: consentState(round, s) };
  });
  route('GET', '/api/teacher/school/consent', (ctx) => {
    const t = needTeacher(ctx);
    const sc = db.get('SELECT consent_on, self_grade FROM schools WHERE id = ?', t.school_id);
    return {
      on: !!sc.consent_on, selfGrade: sc.self_grade,
      records: db.all('SELECT grade, class, number, name, kind, agreed, at FROM consents WHERE school_id = ? ORDER BY grade, class, number', t.school_id).map((r) => ({ ...r, agreed: !!r.agreed })),
    };
  });
  route('PUT', '/api/teacher/school/consent/settings', (ctx) => {
    const t = needAdmin(ctx);
    const g = Number(ctx.body.selfGrade);
    if (!Number.isInteger(g) || g < 0 || g > 6) throw bad('본인 동의 학년을 골라 주세요.');
    db.run('UPDATE schools SET consent_on = ?, self_grade = ? WHERE id = ?', ctx.body.on ? 1 : 0, g, t.school_id);
    audit(t.school_id, null, `teacher:${t.id}`, 'CONSENT_SETTINGS', `${ctx.body.on ? 'on' : 'off'} 본인 ${g}학년 이상`);
    return { ok: true };
  });
  // 보호자 종이 동의서를 받은 학생: 학교 명단에서 체크한 목록 전체로 바꾼다(체크를 푼 학생의 종이 동의 기록은 지운다)
  route('PUT', '/api/teacher/school/consent/paper', (ctx) => {
    const t = needAdmin(ctx);
    const keys = ctx.body.keys;
    if (!Array.isArray(keys) || keys.length > 5000 || !keys.every((k) => typeof k === 'string' && /^\d{1,3}-\d{1,3}-\d{1,3}$/.test(k))) throw bad('학생 목록이 올바르지 않습니다.');
    const roster = new Map(db.all('SELECT grade, class, number, name FROM school_students WHERE school_id = ?', t.school_id).map((x) => [`${x.grade}-${x.class}-${x.number}`, x]));
    const want = new Set(keys);
    for (const k of want) if (!roster.has(k)) throw bad(`학교 명단에 없는 학생입니다: ${k}`);
    let added = 0, removed = 0;
    db.tx(() => {
      for (const r of db.all("SELECT grade, class, number FROM consents WHERE school_id = ? AND kind = 'PAPER'", t.school_id)) {
        if (!want.has(`${r.grade}-${r.class}-${r.number}`)) { db.run('DELETE FROM consents WHERE school_id = ? AND grade = ? AND class = ? AND number = ?', t.school_id, r.grade, r.class, r.number); removed++; }
      }
      for (const k of want) {
        const cur = db.get('SELECT kind, agreed FROM consents WHERE school_id = ? AND grade = ? AND class = ? AND number = ?', t.school_id, ...k.split('-').map(Number));
        if (cur && cur.kind === 'PAPER' && cur.agreed) continue;
        upsertConsent(t.school_id, roster.get(k), 'PAPER', true, `teacher:${t.id}`);
        added++;
      }
      audit(t.school_id, null, `teacher:${t.id}`, 'CONSENT_PAPER', `확인 ${added}명 · 해제 ${removed}명`);
    });
    return { ok: true, added, removed };
  });

  // ───────── 학기 초 준비: 학교 공통 명단 ─────────
  // 학기 초에 한 번 넣고, 모집마다 대상 학생(학년·반·학생)을 골라 그 모집의 명부로 쓴다.
  const schoolStudent = (schoolId, g, c, n) => db.get('SELECT * FROM school_students WHERE school_id = ? AND grade = ? AND class = ? AND number = ?', schoolId, g, c, n);
  /** 학교 명단 바꾸기: 학년·반·번호가 같은 학생은 그대로 두고(코드 유지, 이름만 갱신), 새 학생은 더하고, 빠진 학생만 지운다 */
  function mergeSchool(schoolId, students) {
    if (codeOnly && students.some((x) => x.name !== '')) throw bad(NAMES_LOCKED, 'NAMES_LOCKED');
    const existing = new Map(db.all('SELECT id, grade, class, number, name FROM school_students WHERE school_id = ? AND trial = 0', schoolId).map((x) => [`${x.grade}-${x.class}-${x.number}`, x]));
    const trialKeys = new Set(db.all('SELECT grade, class, number FROM school_students WHERE school_id = ? AND trial = 1', schoolId).map((x) => `${x.grade}-${x.class}-${x.number}`));
    if (students.some((x) => trialKeys.has(`${x.grade}-${x.class}-${x.number}`))) throw bad('체험용 가짜 학번(6학년)과 겹치는 학번이 있습니다. 학교 설정에서 가짜 학번을 먼저 지워 주세요.');
    let added = 0;
    for (const x of students) {
      const key = `${x.grade}-${x.class}-${x.number}`;
      const cur = existing.get(key);
      if (cur) { if (cur.name !== x.name) db.run('UPDATE school_students SET name = ? WHERE id = ?', x.name, cur.id); existing.delete(key); }
      else { db.run('INSERT INTO school_students (school_id, grade, class, number, name) VALUES (?,?,?,?,?)', schoolId, x.grade, x.class, x.number, x.name); added++; }
    }
    for (const gone of existing.values()) db.run('DELETE FROM school_students WHERE id = ?', gone.id);
    return { added, removed: existing.size };
  }
  /** 학교 공통 코드 발급: 원문은 이 응답에서 한 번만 나간다. 그 학생이 여러 모집에 열어 둔 접속은 모두 끊는다 */
  function issueSchoolCodes(teacher, list) {
    const out = [];
    db.tx(() => {
      for (const x of list) {
        const code = genCode();
        db.run('UPDATE school_students SET code_hash = ?, code_key = ?, code_sealed = ?, code_version = code_version + 1 WHERE id = ?', schoolCodeHash(x.id, code), schoolCodeKey(teacher.school_id, code), sealCode(x.id, code), x.id);
        db.run('DELETE FROM portal_sessions WHERE school_student_id = ?', x.id);
        db.run("DELETE FROM student_sessions WHERE student_id IN (SELECT st.id FROM students st JOIN rounds r ON r.id = st.round_id WHERE r.school_id = ? AND r.auth_mode = 'SCHOOL' AND st.grade = ? AND st.class = ? AND st.number = ?)", teacher.school_id, x.grade, x.class, x.number);
        out.push({ grade: x.grade, class: x.class, number: x.number, name: x.name, code: code.slice(0, 4) + '-' + code.slice(4) });
      }
      audit(teacher.school_id, null, `teacher:${teacher.id}`, 'SCHOOL_CODES_ISSUED', `${list.length}명`);
    });
    return out;
  }
  const studentKey = (v, lim = { grade: 9, class: 99, number: 99 }) => {
    const g = Number(v && v.grade), c = Number(v && v.class), n = Number(v && v.number);
    if (![g, c, n].every(Number.isInteger) || g < 1 || g > lim.grade || c < 1 || c > lim.class || n < 1 || n > lim.number) throw bad('학년·반·번호를 확인해 주세요.');
    return { grade: g, class: c, number: n };
  };
  route('GET', '/api/teacher/school/roster', (ctx) => {
    const t = needTeacher(ctx);
    const sc = db.get('SELECT trial_claim FROM schools WHERE id = ?', t.school_id);
    const trial = db.get('SELECT COUNT(*) AS n, COUNT(claimed_at) AS claimed FROM school_students WHERE school_id = ? AND trial = 1', t.school_id);
    return { students: db.all('SELECT grade, class, number, name, code_hash, trial FROM school_students WHERE school_id = ? ORDER BY trial, grade, class, number', t.school_id).map((x) => ({ grade: x.grade, class: x.class, number: x.number, name: x.name, hasCode: !!x.code_hash, ...(x.trial ? { trial: true } : {}) })),
      ...(trial.n ? { trial: { count: trial.n, claimed: trial.claimed, claimOn: !!sc.trial_claim } } : {}) }; // 가짜 학번이 있을 때만
  });
  route('PUT', '/api/teacher/school/roster', (ctx) => {
    const t = needAdmin(ctx);
    if (codeOnly) throw bad(NAMES_LOCKED, 'NAMES_LOCKED');
    const { students, errors } = parseRoster(ctx.body.csv);
    if (errors.length) throw bad('명단에 고칠 곳이 있어 저장하지 않았습니다.', 'ROSTER_ERRORS', { errors: errors.slice(0, 50) });
    if (students.length > 5000) throw bad('학교 명단은 5000명까지 넣을 수 있습니다.');
    const merged = db.tx(() => {
      const m = mergeSchool(t.school_id, students);
      audit(t.school_id, null, `teacher:${t.id}`, 'SCHOOL_ROSTER', `${students.length}명 (추가 ${m.added} · 삭제 ${m.removed})`);
      return m;
    });
    return { ok: true, count: students.length, ...merged };
  });
  // 학번만 등록(이름 없이). 이름 저장 잠금 서버에서 쓰는 길: 브라우저가 명단에서 이름을 떼고 학년·반·번호만 보낸다
  route('PUT', '/api/teacher/school/numbers', (ctx) => {
    const t = needAdmin(ctx);
    if (!Array.isArray(ctx.body.students) || ctx.body.students.length > 5000) throw bad('학번은 5000명까지 넣을 수 있습니다.');
    const seen = new Set();
    const students = ctx.body.students.map((v) => studentKey(v)).filter((x) => { const k = `${x.grade}-${x.class}-${x.number}`; if (seen.has(k)) return false; seen.add(k); return true; });
    if (!students.length) throw bad('학번이 하나도 없습니다.');
    const names = new Map(codeOnly ? [] : db.all('SELECT grade, class, number, name FROM school_students WHERE school_id = ?', t.school_id).map((x) => [`${x.grade}-${x.class}-${x.number}`, x.name]));
    const merged = db.tx(() => {
      const m = mergeSchool(t.school_id, students.map((x) => ({ ...x, name: names.get(`${x.grade}-${x.class}-${x.number}`) || '' })));
      audit(t.school_id, null, `teacher:${t.id}`, 'SCHOOL_NUMBERS', `${students.length}명 (추가 ${m.added} · 삭제 ${m.removed})`);
      return m;
    });
    return { ok: true, count: students.length, ...merged };
  });
  // 연수·강당 시연용 가짜 학번: 6학년 N반 N번으로 만든다(실제 학생과 섞이지 않게). 학생 화면에서 한 명에 하나씩 받아 간다
  const TRIAL_GRADE = 6, TRIAL_MAX = 500;
  route('POST', '/api/teacher/school/trial', (ctx) => {
    const t = needAdmin(ctx);
    if (ctx.body.action === 'clear') {
      const n = db.tx(() => { const c = db.run('DELETE FROM school_students WHERE school_id = ? AND trial = 1', t.school_id).changes; db.run('UPDATE schools SET trial_claim = 0 WHERE id = ?', t.school_id); return c; });
      audit(t.school_id, null, `teacher:${t.id}`, 'TRIAL_CLEARED', `${n}명`);
      return { ok: true, removed: n };
    }
    if (ctx.body.action !== 'make') throw bad('만들기 또는 지우기를 골라 주세요.');
    const count = Number(ctx.body.count);
    if (!Number.isInteger(count) || count < 1 || count > TRIAL_MAX) throw bad(`가짜 학번은 1~${TRIAL_MAX}명까지 만듭니다.`);
    if (db.get('SELECT 1 AS x FROM school_students WHERE school_id = ? AND trial = 0 AND grade = ? LIMIT 1', t.school_id, TRIAL_GRADE)) throw bad('6학년에 실제 학번이 있어 가짜 학번을 만들 수 없습니다.');
    db.tx(() => {
      db.run('DELETE FROM school_students WHERE school_id = ? AND trial = 1', t.school_id);
      for (let i = 0; i < count; i++) db.run('INSERT INTO school_students (school_id, grade, class, number, name, trial) VALUES (?,?,?,?,?,1)', t.school_id, TRIAL_GRADE, Math.floor(i / 25) + 1, (i % 25) + 1, '');
      audit(t.school_id, null, `teacher:${t.id}`, 'TRIAL_MADE', `${count}명`);
    });
    return { ok: true, count };
  });
  route('PUT', '/api/teacher/school/trial-claim', (ctx) => {
    const t = needAdmin(ctx);
    if (typeof ctx.body.on !== 'boolean') throw bad('켜기 또는 끄기를 골라 주세요.');
    if (ctx.body.on && !db.get('SELECT 1 AS x FROM school_students WHERE school_id = ? AND trial = 1 LIMIT 1', t.school_id)) throw bad('가짜 학번을 먼저 만들어 주세요.');
    db.run('UPDATE schools SET trial_claim = ? WHERE id = ?', ctx.body.on ? 1 : 0, t.school_id);
    audit(t.school_id, null, `teacher:${t.id}`, 'TRIAL_CLAIM_SET', ctx.body.on ? '켬' : '끔');
    return { ok: true, on: ctx.body.on };
  });
  // 학교 공통 코드: 미발급만 / 전체 다시(관리자) / 한 명 다시(잃어버린 학생·전입생. 같은 학교 선생님이면 누구나)
  route('POST', '/api/teacher/school/codes', (ctx) => {
    const mode = ctx.body.mode;
    if (mode === 'one') {
      const t = needTeacher(ctx);
      const k = studentKey(ctx.body);
      let x = schoolStudent(t.school_id, k.grade, k.class, k.number);
      if (!x && ctx.body.create === true) { // 전입생: 학번을 더하고 바로 코드를 준다
        if (db.get('SELECT COUNT(*) AS n FROM school_students WHERE school_id = ?', t.school_id).n >= 5000) throw bad('학번은 5000명까지 넣을 수 있습니다.');
        db.run('INSERT INTO school_students (school_id, grade, class, number, name) VALUES (?,?,?,?,?)', t.school_id, k.grade, k.class, k.number, '');
        audit(t.school_id, null, `teacher:${t.id}`, 'SCHOOL_STUDENT_ADDED', `${k.grade}-${k.class}-${k.number}`);
        x = schoolStudent(t.school_id, k.grade, k.class, k.number);
      }
      if (!x) throw new HttpError(404, 'NOT_FOUND', '등록되지 않은 학번입니다.');
      return { codes: issueSchoolCodes(t, [x]) };
    }
    if (mode === 'some') { // 고른 학생만(쪽지를 잃어버린 학생 몇 명, 한 반). 예전 코드는 못 쓰게 된다
      const t = needTeacher(ctx);
      if (!Array.isArray(ctx.body.students) || !ctx.body.students.length || ctx.body.students.length > 500) throw bad('발급할 학생을 골라 주세요(한 번에 500명까지).');
      const picked = new Map();
      for (const v of ctx.body.students) {
        const k = studentKey(v);
        const x = schoolStudent(t.school_id, k.grade, k.class, k.number);
        if (!x) throw bad(`등록되지 않은 학번이 있습니다: ${k.grade}학년 ${k.class}반 ${k.number}번`);
        picked.set(x.id, x);
      }
      return { codes: issueSchoolCodes(t, [...picked.values()]) };
    }
    const t = needAdmin(ctx);
    if (mode !== 'missing' && mode !== 'all') throw bad('발급 방법을 골라 주세요.');
    const all = db.all('SELECT * FROM school_students WHERE school_id = ? AND trial = 0 ORDER BY grade, class, number', t.school_id);
    return { codes: issueSchoolCodes(t, mode === 'all' ? all : all.filter((x) => !x.code_hash)) };
  });
  // 학번별 코드 열람: 같은 학교 선생님(쪽지를 뽑아 나눠 주는 사람). 누가 언제 열람했는지 기록에 남는다. 보관 전에 발급해 암호문이 없는 학생은 수만 알려 준다
  route('GET', '/api/teacher/school/codes', (ctx) => {
    const t = needTeacher(ctx);
    const rows = db.all('SELECT id, grade, class, number, code_hash, code_sealed FROM school_students WHERE school_id = ? AND trial = 0 AND code_hash IS NOT NULL ORDER BY grade, class, number', t.school_id);
    const codes = [];
    let unknown = 0;
    for (const x of rows) {
      const code = x.code_sealed ? openCode(x.id, x.code_sealed) : null;
      // 암호문이 지금 확인값과 맞을 때만 내보낸다(어긋난 값은 없는 것으로 본다)
      if (code && crypto.timingSafeEqual(Buffer.from(schoolCodeHash(x.id, code), 'hex'), Buffer.from(x.code_hash, 'hex'))) codes.push({ grade: x.grade, class: x.class, number: x.number, code: code.slice(0, 4) + '-' + code.slice(4) });
      else unknown++;
    }
    if (codes.length) audit(t.school_id, null, `teacher:${t.id}`, 'SCHOOL_CODES_VIEWED', `${codes.length}명`);
    return { codes, unknown };
  });
  // 선생님 컴퓨터의 대조표에 적힌 코드가 지금도 맞는지 본다(다시 발급하지 않고 쪽지를 뽑기 전에). 틀린 학번만 알려 준다
  route('POST', '/api/teacher/school/codes/check', (ctx) => {
    const t = needTeacher(ctx);
    if (!Array.isArray(ctx.body.items) || ctx.body.items.length > 5000) throw bad('확인할 코드는 5000개까지 보낼 수 있습니다.');
    const wrong = [];
    for (const v of ctx.body.items) {
      const k = studentKey(v);
      const x = schoolStudent(t.school_id, k.grade, k.class, k.number);
      const given = Buffer.from(schoolCodeHash(x ? x.id : 0, normCode(v.code).slice(0, 40)), 'hex');
      if (!x || !x.code_hash || !crypto.timingSafeEqual(given, Buffer.from(x.code_hash, 'hex'))) { wrong.push(k); continue; }
      // 보관 전에 발급한 코드: 대조표의 코드가 맞으면 그때 암호문을 채운다(다시 발급하지 않아도 이후로는 열람된다)
      if (!x.code_sealed) db.run('UPDATE school_students SET code_sealed = ? WHERE id = ? AND code_sealed IS NULL', sealCode(x.id, normCode(v.code).slice(0, 40)), x.id);
    }
    return { wrong };
  });
  // 모집의 대상 학생을 학교 학번에서 고른다. 이 모집은 학교 공통 코드(학번 + 코드)로 들어온다
  route('PUT', '/api/teacher/rounds/:id/school-students', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    needStatus(round, 'PREP');
    ownEdit(round);
    if (round.group_key && !isSolo(round)) throw bad('자유학기 묶음에서는 학교 코드를 쓸 수 없습니다.');
    if (!Array.isArray(ctx.body.students) || !ctx.body.students.length || ctx.body.students.length > 5000) throw bad('대상 학생을 골라 주세요.');
    const school = new Map(db.all('SELECT grade, class, number, name FROM school_students WHERE school_id = ?', t.school_id).map((x) => [`${x.grade}-${x.class}-${x.number}`, x]));
    const picked = new Map();
    for (const v of ctx.body.students) {
      const k = studentKey(v);
      const x = school.get(`${k.grade}-${k.class}-${k.number}`);
      if (!x) throw bad(`학교에 등록되지 않은 학번이 있습니다: ${k.grade}학년 ${k.class}반 ${k.number}번`);
      picked.set(`${k.grade}-${k.class}-${k.number}`, { ...k, name: codeOnly ? '' : x.name });
    }
    return db.tx(() => {
      if (round.auth_mode !== 'SCHOOL') db.run('DELETE FROM students WHERE round_id = ?', round.id); // 다른 입장 방법으로 만든 명부는 비운다(코드·이름이 섞이지 않게)
      db.run("UPDATE rounds SET auth_mode = 'SCHOOL', entry_pin = NULL WHERE id = ?", round.id);
      const merged = mergeRoster(t.school_id, round.id, [...picked.values()]);
      audit(t.school_id, round.id, `teacher:${t.id}`, 'SCHOOL_TARGETS', `${picked.size}명 (추가 ${merged.added} · 삭제 ${merged.removed})`);
      return { ok: true, count: picked.size, ...merged, reset: reconcileApplications(t, round.id) };
    });
  });
  // 전입생을 진행 중인 모집(준비·접수 중·마감)의 명부에도 넣는다. dry: 어디에 들어갈지만 알려 준다
  route('POST', '/api/teacher/school/students/join-rounds', (ctx) => {
    const t = needTeacher(ctx);
    const k = studentKey(ctx.body);
    if (!schoolStudent(t.school_id, k.grade, k.class, k.number)) throw new HttpError(404, 'NOT_FOUND', '등록되지 않은 학번입니다.');
    const mine = db.all("SELECT * FROM rounds WHERE school_id = ? AND auth_mode = 'SCHOOL' ORDER BY id", t.school_id)
      .filter((r) => owns(t, r) && inGrade(r.grade, k.grade) && !db.get('SELECT 1 AS x FROM students WHERE round_id = ? AND grade = ? AND class = ? AND number = ?', r.id, k.grade, k.class, k.number));
    const now = mine.filter((r) => ['PREP', 'OPEN', 'CLOSED'].includes(r.status));
    const out = { rounds: now.map((r) => r.title), later: mine.filter((r) => ['REVIEW', 'PUBLISHED'].includes(r.status)).map((r) => r.title) };
    if (ctx.body.dry === true) return out;
    return db.tx(() => {
      for (const r of now) {
        db.run('INSERT INTO students (school_id, round_id, grade, class, number, name) VALUES (?,?,?,?,?,?)', t.school_id, r.id, k.grade, k.class, k.number, '');
        audit(t.school_id, r.id, `teacher:${t.id}`, 'STUDENT_JOINED', `${k.grade}-${k.class}-${k.number}`);
      }
      return { ok: true, ...out };
    });
  });
  route('POST', '/api/teacher/school/roster/clear', (ctx) => {
    const t = needAdmin(ctx);
    const n = db.run('DELETE FROM school_students WHERE school_id = ?', t.school_id).changes;
    audit(t.school_id, null, `teacher:${t.id}`, 'SCHOOL_ROSTER_CLEARED', `${n}명`);
    return { ok: true };
  });
  route('GET', '/api/teacher/school/settings', (ctx) => {
    const t = needTeacher(ctx);
    return { recordNames: !!db.get('SELECT record_names FROM schools WHERE id = ?', t.school_id).record_names };
  });
  route('PUT', '/api/teacher/school/settings', (ctx) => {
    const t = needAdmin(ctx);
    const on = ctx.body.recordNames ? 1 : 0;
    db.run('UPDATE schools SET record_names = ? WHERE id = ?', on, t.school_id);
    audit(t.school_id, null, `teacher:${t.id}`, 'RECORD_NAMES', on ? 'on' : 'off');
    return { ok: true };
  });

  // ───────── 미리 배정 ─────────
  /** 미리 배정을 신청으로 넣는다. 이미 같은 신청이면 그대로 둔다 */
  function applyPreassign(t, roundId) {
    const round = db.get('SELECT * FROM rounds WHERE id = ?', roundId);
    if (!round || round.status !== 'OPEN') return 0;
    let n = 0;
    for (const a of db.all('SELECT student_id, program_id FROM preassign WHERE round_id = ?', roundId)) {
      const cur = db.get('SELECT * FROM applications WHERE round_id = ? AND student_id = ?', roundId, a.student_id);
      if (cur && cur.kind === 'SUBMITTED' && JSON.parse(cur.prefs)[0] === a.program_id) continue;
      const student = db.get('SELECT * FROM students WHERE id = ?', a.student_id);
      saveApplication({ roundId, student, actor: `teacher:${t.id}`, kind: 'SUBMITTED', prefs: [a.program_id], note: '미리 배정', requestId: `pre-${a.student_id}-${a.program_id}-${Date.now().toString(36)}`, baseVersion: cur ? cur.version : 0 });
      n++;
    }
    return n;
  }
  // 담당 교사가 정해 둔 학생(예: 운동부 선수)은 그 프로그램에 확정. 준비 중이면 접수 시작 때, 접수 중이면 바로 신청으로 들어간다.
  route('PUT', '/api/teacher/rounds/:id/preassign', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    needStatus(round, 'PREP', 'OPEN');
    const items = ctx.body.items;
    if (!Array.isArray(items) || items.length > 2000) throw bad('미리 배정 목록이 올바르지 않습니다.');
    const programs = new Map(programsOf(round.id).map((p) => [p.id, p]));
    const students = new Set(db.all('SELECT id FROM students WHERE round_id = ?', round.id).map((x) => x.id));
    const seen = new Set();
    const per = new Map();
    for (const it of items) {
      const sid = Number(it && it.studentId), pid = Number(it && it.programId);
      if (!students.has(sid)) throw bad('이 모집의 명부에 없는 학생입니다.');
      if (!programs.has(pid)) throw bad('이 모집에 없는 프로그램입니다.');
      if (seen.has(sid)) throw bad('한 학생은 한 프로그램에만 미리 배정할 수 있습니다.');
      seen.add(sid);
      per.set(pid, (per.get(pid) || 0) + 1);
    }
    for (const [pid, n] of per) if (n > programs.get(pid).target) throw bad(`"${programs.get(pid).name}"에 미리 배정한 학생(${n}명)이 정원(${programs.get(pid).target}명)보다 많습니다.`);
    const reset = db.tx(() => {
      db.run('DELETE FROM preassign WHERE round_id = ?', round.id);
      for (const it of items) db.run('INSERT INTO preassign (round_id, student_id, program_id) VALUES (?,?,?)', round.id, Number(it.studentId), Number(it.programId));
      audit(t.school_id, round.id, `teacher:${t.id}`, 'PREASSIGN', `${items.length}명`);
      return reconcileApplications(t, round.id);
    });
    const applied = applyPreassign(t, round.id);
    return { ok: true, count: items.length, reset, applied };
  });

  // ───────── 출석부 ─────────
  // 배정이 끝나면(검토·공개) 프로그램마다 출석부. 시수 칸 수와 날짜(빈칸 가능)는 담당자가 정한다.
  route('GET', '/api/teacher/rounds/:id/attendance', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    const q = ctx.query;
    const sessions = Number(q.get('sessions') || 17);
    if (!Number.isInteger(sessions) || sessions < 1 || sessions > 80) throw bad('시수는 1~80 사이로 적어 주세요.');
    const dates = String(q.get('dates') || '').split(',').map((x) => x.trim().slice(0, 12)).slice(0, 80);
    const blankRows = Math.min(10, Math.max(0, Number(q.get('blank') || 0) || 0));
    const only = q.get('program') ? Number(q.get('program')) : null;
    // 공개 전(배정 검토)에도 마지막 점검용으로 받을 수 있다
    const run = (round.active_run_id && db.get('SELECT * FROM runs WHERE id = ?', round.active_run_id)) || verifiedRun(round.id);
    if (!run) throw new HttpError(409, 'NO_RUN', '배정을 마친 뒤에 출석부를 내려받을 수 있습니다.');
    const studentsById = new Map(studentsOf(round.id).map((x) => [x.id, x]));
    const byProgram = new Map();
    for (const r of db.all('SELECT student_id, program_id FROM results WHERE run_id = ?', run.id)) {
      const st = studentsById.get(r.student_id);
      if (!st) continue;
      if (!byProgram.has(r.program_id)) byProgram.set(r.program_id, []);
      byProgram.get(r.program_id).push(st);
    }
    const groups = programsOf(round.id).filter((p) => !only || p.id === only).map((p) => ({
      name: p.name, place: p.place,
      students: (byProgram.get(p.id) || []).sort((a, b) => a.grade - b.grade || a.class - b.class || a.number - b.number).map((x) => ({ grade: x.grade, class: x.class, number: x.number, name: x.name })),
    }));
    const school = db.get('SELECT name FROM schools WHERE id = ?', t.school_id).name;
    const title = round.group_title || round.title;
    audit(t.school_id, round.id, `teacher:${t.id}`, 'EXPORTED', 'attendance');
    if (q.get('format') === 'csv') {
      const head = ['프로그램', '번호', '학년', '반', '번호(학생)', '이름', ...Array.from({ length: sessions }, (_, i) => dates[i] || `${i + 1}차시`)];
      const rows = [head];
      for (const g of groups) g.students.forEach((x, i) => rows.push([g.name, i + 1, x.grade, x.class, x.number, x.name, ...Array(sessions).fill('')]));
      return { raw: toCsv(rows), type: 'text/csv; charset=utf-8', headers: { 'Content-Disposition': `attachment; filename="attendance.csv"; filename*=UTF-8''${encodeURIComponent(title + '_출석부.csv')}` } };
    }
    const pdf = require('./sheets-pdf').buildAttendance({ school, roundTitle: title, teacher: String(q.get('teacher') || '').slice(0, 30), sessions, dates, blankRows, groups });
    return { raw: pdf, type: 'application/pdf', headers: { 'Content-Disposition': `attachment; filename="attendance.pdf"; filename*=UTF-8''${encodeURIComponent(title + '_출석부.pdf')}` } };
  });

  // ───────── 가정통신문 ─────────
  // 개인정보 수집·이용 동의서 / 학교 공통 QR 이 박힌 신청 안내문(모집 일정 자동). 문구까지 채워 바로 인쇄해 쓴다.
  const KDAY = ['일', '월', '화', '수', '목', '금', '토'];
  const whenText = (at) => { if (!at) return ''; const d = new Date(at); const k = new Date(d.getTime() + 9 * 3600000); return `${k.getUTCMonth() + 1}/${k.getUTCDate()}(${KDAY[k.getUTCDay()]}) ${String(k.getUTCHours()).padStart(2, '0')}:${String(k.getUTCMinutes()).padStart(2, '0')}`; };
  route('GET', '/api/teacher/notice/:kind', async (ctx) => {
    const t = needTeacher(ctx);
    const kind = ctx.params.kind;
    if (kind !== 'consent' && kind !== 'apply') throw new HttpError(404, 'NOT_FOUND', '찾을 수 없습니다.');
    const q = ctx.query;
    const field = (k, max) => String(q.get(k) || '').trim().slice(0, max);
    const school = db.get('SELECT * FROM schools WHERE id = ?', t.school_id);
    const schedule = [];
    const seenGroups = new Set();
    for (const r of db.all("SELECT * FROM rounds WHERE school_id = ? AND status IN ('PREP','OPEN') ORDER BY COALESCE(open_at, deadline_at, created_at), id", t.school_id)) {
      if (r.group_key && !isSolo(r)) { if (seenGroups.has(r.group_key)) continue; seenGroups.add(r.group_key); }
      const name = r.group_key && !isSolo(r) ? r.group_title : r.title;
      const when = r.open_at || r.deadline_at ? `${whenText(r.open_at) || '지금'} ~ ${whenText(r.deadline_at)}` : '선생님이 따로 안내';
      schedule.push({ title: name, target: gradeLabel(r.grade), when });
    }
    const notice = {
      kind, codeOnly, school: school.name, no: field('no', 20), dept: field('dept', 20), tel: field('tel', 20), date: field('date', 30), title: field('title', 60),
      privacy: privacyOf(school), privacyUrl: joinUrl(ctx.req, schoolSlug(t.school_id), 'privacy'),
      qrUrl: joinUrl(ctx.req, schoolSlug(t.school_id), 's'), schedule: schedule.slice(0, 12),
    };
    const hwpx = q.get('format') === 'hwpx'; // 한글에서 열어 문구를 고쳐 쓰는 파일
    audit(t.school_id, null, `teacher:${t.id}`, 'NOTICE', `${kind}${hwpx ? ' hwpx' : ''}`);
    const fname = `${kind === 'consent' ? '가정통신문_개인정보_동의서' : '가정통신문_신청안내'}.${hwpx ? 'hwpx' : 'pdf'}`;
    const raw = hwpx ? Buffer.from(await require('./notice-hwpx').buildNoticeHwpx(notice)) : require('./sheets-pdf').buildNotice(notice);
    return { raw, type: hwpx ? 'application/hwp+zip' : 'application/pdf', headers: { 'Content-Disposition': `attachment; filename="notice.${hwpx ? 'hwpx' : 'pdf'}"; filename*=UTF-8''${encodeURIComponent(fname)}` } };
  });

  // ───────── 학교 공통 학생 주소 ─────────
  // QR 하나로 들어와, 접수 중이거나 결과가 발표된 모집을 골라 들어간다.
  function schoolSlug(schoolId) {
    const row = db.get('SELECT slug FROM schools WHERE id = ?', schoolId);
    if (row.slug) return row.slug;
    // 무작위 72비트라 겹칠 일은 사실상 없지만, 데이터베이스가 겹침을 막으므로(UNIQUE) 만에 하나 겹치면 다시 뽑는다
    for (let i = 0; ; i++) {
      const slug = crypto.randomBytes(9).toString('base64url');
      try { db.run('UPDATE schools SET slug = ? WHERE id = ?', slug, schoolId); return slug; } catch (e) { if (i >= 4 || !/UNIQUE/i.test(String(e && e.message))) throw e; }
    }
  }
  // ───────── 여러 선생님: 초대 코드 · 선생님 목록 ─────────
  route('GET', '/api/teacher/school/teachers', (ctx) => {
    const t = needAdmin(ctx);
    const sc = db.get('SELECT invite_hash, invite_at FROM schools WHERE id = ?', t.school_id);
    return {
      invite: sc.invite_hash ? { at: sc.invite_at } : null, // 코드 원문은 만들 때 한 번만 보여 준다
      teachers: db.all('SELECT id, name, login_id, role, dept, created_at, fs_sid FROM teachers WHERE school_id = ? ORDER BY id', t.school_id).map((x) => ({
        id: x.id, name: x.name, loginId: x.fs_sid != null ? '자유학기 사이트' : x.login_id, viaFreesem: x.fs_sid != null, admin: x.role === 'ADMIN', dept: x.dept, me: x.id === t.id, createdAt: x.created_at,
        rounds: db.get('SELECT COUNT(*) AS n FROM rounds WHERE owner_id = ? AND group_key IS NULL', x.id).n + db.get('SELECT COUNT(*) AS n FROM groups WHERE owner_id = ?', x.id).n,
      })),
    };
  });
  route('POST', '/api/teacher/school/invite', (ctx) => {
    const t = needAdmin(ctx);
    const code = Array.from({ length: 12 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('').replace(/(.{4})(?=.)/g, '$1-');
    db.run('UPDATE schools SET invite_hash = ?, invite_at = ? WHERE id = ?', inviteHash(normCode(code)), iso(), t.school_id); // 예전 코드는 바로 못 쓴다
    audit(t.school_id, null, `teacher:${t.id}`, 'INVITE_ISSUED');
    return { code };
  });
  route('POST', '/api/teacher/school/invite/off', (ctx) => {
    const t = needAdmin(ctx);
    db.run('UPDATE schools SET invite_hash = NULL, invite_at = NULL WHERE id = ?', t.school_id);
    audit(t.school_id, null, `teacher:${t.id}`, 'INVITE_OFF');
    return { ok: true };
  });
  // 부서 정하기: 같은 부서 선생님끼리 모집을 함께 보고 관리한다(관리자만 정한다)
  route('PUT', '/api/teacher/school/teachers/:tid/dept', (ctx) => {
    const t = needAdmin(ctx);
    const x = db.get('SELECT * FROM teachers WHERE id = ? AND school_id = ?', Number(ctx.params.tid), t.school_id);
    if (!x) throw new HttpError(404, 'NOT_FOUND', '선생님을 찾을 수 없습니다.');
    const dept = String(ctx.body.dept == null ? '' : ctx.body.dept).normalize('NFKC').replace(/\s+/g, ' ').trim();
    if (dept.length > 20) throw bad('부서 이름은 20자 이내로 적어 주세요.');
    db.run('UPDATE teachers SET dept = ? WHERE id = ?', dept, x.id);
    audit(t.school_id, null, `teacher:${t.id}`, 'TEACHER_DEPT', `${x.name} → ${dept || '(없음)'}`);
    return { ok: true };
  });
  // 선생님 비밀번호 초기화: 비밀번호도 복구 코드도 잃어버린 선생님에게 관리자가 임시 비밀번호를 만들어 준다.
  // 관리자 본인의 비밀번호를 한 번 더 확인한다(열려 있는 관리자 화면만으로는 남의 계정을 못 연다). 같은 학교의 관리자 아닌 선생님만.
  route('POST', '/api/teacher/school/teachers/:tid/reset-password', (ctx) => {
    const t = needAdmin(ctx);
    if (isDemo(t.school_id)) throw bad('체험 학교에서는 쓸 수 없습니다.');
    const key = 'trecode:' + t.id;
    if (isLocked(key, 5)) throw new HttpError(429, 'LOCKED', '여러 번 틀려 잠시 잠겼습니다. 5분 뒤 다시 시도해 주세요.');
    const x = db.get('SELECT * FROM teachers WHERE id = ? AND school_id = ?', Number(ctx.params.tid), t.school_id);
    if (!x) throw new HttpError(404, 'NOT_FOUND', '선생님을 찾을 수 없습니다.');
    if (x.id === t.id) throw bad('내 비밀번호는 「검사 · 계정」의 「비밀번호 바꾸기」에서 바꿉니다.');
    if (x.role === 'ADMIN') throw bad('관리자의 비밀번호는 초기화할 수 없습니다.');
    if (x.fs_sid != null) throw bad('자유학기 사이트로 들어오는 선생님은 비밀번호가 없습니다. 자유학기 사이트에서 콩 모양을 눌러 들어옵니다.');
    const me = db.get('SELECT * FROM teachers WHERE id = ?', t.id);
    const hash = crypto.scryptSync(String(ctx.body.password || '').slice(0, 200), me.pw_salt, 64);
    if (!crypto.timingSafeEqual(hash, Buffer.from(me.pw_hash, 'hex'))) {
      addFail(key, 5 * 60000);
      throw new HttpError(401, 'BAD_PASSWORD', '내 비밀번호가 맞지 않습니다.');
    }
    fails.delete(key);
    const ABC = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    const tempPassword = Array.from({ length: 14 }, () => ABC[crypto.randomInt(ABC.length)]).join('');
    db.tx(() => {
      setPassword(x.id, tempPassword); // 그 선생님이 열어 둔 화면은 모두 로그아웃된다
      db.run('UPDATE teachers SET recovery_salt = NULL, recovery_hash = NULL WHERE id = ?', x.id); // 예전 복구 코드도 끝: 들어와서 새로 받는다
      audit(t.school_id, null, `teacher:${t.id}`, 'PASSWORD_RESET', `${x.name} (${x.login_id})`);
    });
    // 비밀번호를 틀려 걸려 있던 로그인 잠금도 푼다(안 풀면 임시 비밀번호로도 한동안 못 들어간다)
    for (const k of [...fails.keys()]) if (k === 'tlogin:' + x.login_id.toLowerCase() || k.startsWith('tlogin:' + x.login_id.toLowerCase() + ':')) fails.delete(k);
    return { tempPassword }; // 원문은 이번 한 번만. 서버에는 되돌릴 수 없는 값만 남는다
  });
  // 선생님 내보내기: 그 선생님의 모집·묶음은 관리자에게 넘어오고, 로그인은 바로 끊긴다
  route('POST', '/api/teacher/school/teachers/:tid/remove', (ctx) => {
    const t = needAdmin(ctx);
    const x = db.get('SELECT * FROM teachers WHERE id = ? AND school_id = ?', Number(ctx.params.tid), t.school_id);
    if (!x) throw new HttpError(404, 'NOT_FOUND', '선생님을 찾을 수 없습니다.');
    if (x.id === t.id) throw bad('자기 자신은 내보낼 수 없습니다.');
    if (x.role === 'ADMIN') throw bad('관리자는 내보낼 수 없습니다.');
    db.tx(() => {
      db.run('UPDATE rounds SET owner_id = ? WHERE owner_id = ?', t.id, x.id);
      db.run('UPDATE groups SET owner_id = ? WHERE owner_id = ?', t.id, x.id);
      db.run('UPDATE inquiries SET teacher_id = ? WHERE teacher_id = ?', t.id, x.id);
      db.run('DELETE FROM teacher_sessions WHERE teacher_id = ?', x.id);
      db.run('DELETE FROM teachers WHERE id = ?', x.id);
      audit(t.school_id, null, `teacher:${t.id}`, 'TEACHER_REMOVED', `${x.name} (${x.login_id})`);
    });
    return { ok: true };
  });

  route('GET', '/api/teacher/school/qr.svg', async (ctx) => {
    const t = needTeacher(ctx);
    const svg = await QRCode.toString(joinUrl(ctx.req, schoolSlug(t.school_id), 's'), { type: 'svg', margin: 2, errorCorrectionLevel: 'M' });
    return { raw: svg, type: 'image/svg+xml' };
  });
  // 학생 개인 QR 쪽지: 학교 공통 주소 뒤(# 다음)에 그 학생의 코드를 붙인 QR. 찍으면 코드를 다시 적지 않고 자기 목록으로 들어간다.
  // # 뒤는 브라우저가 서버로 보내지 않는다(접속 기록·주소 기록에 코드가 남지 않는다). 받은 코드는 QR 그림을 만드는 데만 쓰고 저장하거나 기록하지 않는다.
  route('POST', '/api/teacher/school/slip-qr', async (ctx) => {
    const t = needTeacher(ctx);
    const codes = ctx.body.codes;
    if (!Array.isArray(codes) || !codes.length || codes.length > 300) throw bad('쪽지 QR을 만들 코드가 올바르지 않습니다.');
    const base = joinUrl(ctx.req, schoolSlug(t.school_id), 's');
    const svgs = [];
    for (const c of codes) {
      const code = normCode(c);
      if (code.length !== CODE_LENGTH || !/^[A-Z0-9]+$/.test(code)) throw bad('쪽지 QR을 만들 코드가 올바르지 않습니다.');
      svgs.push(await QRCode.toString(`${base}#${code}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }));
    }
    return { svgs };
  });
  // ───────── 개인정보 처리방침 ─────────
  // 누구나 볼 수 있는 화면(/privacy/…). 학교마다 다른 내용(보호책임자·보유 기간 등)만 교사가 적는다.
  const PRIVACY_FIELDS = ['officer', 'manager', 'retention', 'place', 'alternative', 'effective'];
  const privacyOf = (school) => {
    let v = {};
    try { v = JSON.parse(school.privacy || '{}') || {}; } catch { v = {}; }
    return Object.fromEntries(PRIVACY_FIELDS.map((k) => [k, typeof v[k] === 'string' ? v[k] : '']));
  };
  route('GET', '/api/teacher/privacy', (ctx) => {
    const t = needTeacher(ctx);
    return { settings: privacyOf(db.get('SELECT * FROM schools WHERE id = ?', t.school_id)), url: joinUrl(ctx.req, schoolSlug(t.school_id), 'privacy') };
  });
  route('PUT', '/api/teacher/privacy', (ctx) => {
    const t = needAdmin(ctx);
    const clean = {};
    for (const k of PRIVACY_FIELDS) {
      const v = String(ctx.body[k] === undefined || ctx.body[k] === null ? '' : ctx.body[k]).trim();
      if (v.length > 100) throw bad('한 칸은 100자 이내로 적어 주세요.');
      clean[k] = v;
    }
    db.run('UPDATE schools SET privacy = ? WHERE id = ?', JSON.stringify(clean), t.school_id);
    audit(t.school_id, null, `teacher:${t.id}`, 'PRIVACY_SAVED');
    return { ok: true, settings: clean };
  });
  route('GET', '/api/public/privacy/:slug', (ctx) => {
    const school = db.get('SELECT * FROM schools WHERE slug = ?', ctx.params.slug);
    if (!school) throw new HttpError(404, 'NOT_FOUND', '주소를 찾을 수 없습니다.');
    // 자유학기 운영 사이트로 배정을 보내는 학교는 처리방침에 그 사실이 저절로 적힌다(어디로, 무엇을)
    const link = freeSemester && !school.demo_at ? db.get('SELECT url FROM freesem_links WHERE school_id = ?', school.id) : null;
    return { schoolName: school.name, settings: privacyOf(school), sendsTo: link ? new URL(link.url).host : null };
  });

  route('GET', '/api/public/schools/:slug', (ctx) => {
    const school = db.get('SELECT * FROM schools WHERE slug = ?', ctx.params.slug);
    if (!school) throw new HttpError(404, 'NOT_FOUND', '주소를 찾을 수 없습니다. QR을 다시 확인해 주세요.');
    const show = new Set(['scheduled', 'open', 'published']); // 시작 예정 · 접수 중 · 결과 발표
    const items = [];
    const seen = new Set();
    const me = portalStudent(ctx.req, school.id); // 신청코드로 들어온 학생(없으면 null)
    const rowIn = (r) => db.get('SELECT * FROM students WHERE round_id = ? AND grade = ? AND class = ? AND number = ?', r.id, me.grade, me.class, me.number);
    // 들어온 학생에게는 자기가 대상인 모집만 보여 준다. 학교 공통 코드 모집은 명부에 있어야 하고, 다른 방식의 모집은 학년이 맞으면 보인다
    const mine = (r, rounds) => !me || (r.auth_mode === 'SCHOOL' ? rounds.some((x) => rowIn(x)) : inGrade(r.grade, me.grade));
    const extra = (r) => {
      const st = me && r.auth_mode === 'SCHOOL' ? rowIn(r) : null;
      if (!st) return {};
      const app = db.get('SELECT kind, note FROM applications WHERE round_id = ? AND student_id = ?', r.id, st.id);
      const out = { submitted: !!app && app.note !== UNSUBMITTED_NOTE, result: null };
      if (r.status === 'PUBLISHED' && r.active_run_id && !viewEnded(r)) {
        const res = db.get('SELECT p.name, p.place FROM results x JOIN programs p ON p.id = x.program_id WHERE x.run_id = ? AND x.student_id = ?', r.active_run_id, st.id);
        if (res) out.result = { programName: res.name, place: res.place };
      }
      return out;
    };
    for (const r of db.all('SELECT * FROM rounds WHERE school_id = ? ORDER BY id DESC', school.id)) {
      if (!mine(r, r.group_key ? groupRounds(r.group_key) : [r])) continue;
      if (r.group_key && !isSolo(r)) {
        // 자유학기 묶음은 한 줄로: 접수 중인 시간대가 있으면 접수 중, 모두 발표됐으면 결과 발표
        if (seen.has(r.group_key)) continue;
        seen.add(r.group_key);
        const all = groupRounds(r.group_key).map(publicStatus);
        const status = all.includes('open') ? 'open' : all.includes('scheduled') ? 'scheduled' : all.length && all.every((x) => x === 'published') ? 'published' : null;
        // 들어온 학생: 자기 시간대를 모두 신청했으면 「신청 완료」
        const own = me && r.auth_mode === 'SCHOOL' ? groupRounds(r.group_key).map((x) => [x, rowIn(x)]).filter(([, st]) => st) : [];
        const picks = own.map(([x, st]) => { const app = db.get('SELECT note, prefs FROM applications WHERE round_id = ? AND student_id = ?', x.id, st.id); return app && app.note !== UNSUBMITTED_NOTE ? { x, pid: JSON.parse(app.prefs)[0] } : { x, none: true }; });
        const keyOf = (x, p) => dupKeyOf(x.slot_area || x.slot_label, p);
        const have = new Set(picks.filter((p) => p.pid).map((p) => keyOf(p.x, db.get('SELECT * FROM programs WHERE id = ?', p.pid))));
        // 겹치지 않는 빈자리가 없어 비워 둔 칸은 더 할 일이 없는 것으로 본다
        const open = (x) => db.all("SELECT p.*, (SELECT COUNT(*) FROM applications a WHERE a.round_id = p.round_id AND a.kind = 'SUBMITTED' AND json_extract(a.prefs, '$[0]') = p.id) AS taken FROM programs p WHERE p.round_id = ?", x.id).some((p) => p.taken < p.target && !have.has(keyOf(x, p)));
        const submitted = picks.some((p) => !p.none) && picks.every((p) => !p.none || (isFcfs(p.x) && !open(p.x)));
        if (status) items.push({ title: r.group_title, grade: r.grade, grades: gradesOf(r.grade), status, url: `/g/${r.group_key}`, deadlineAt: r.deadline_at, openAt: r.open_at, ...(own.length ? { submitted } : {}) });
        continue;
      }
      const status = publicStatus(r);
      if (show.has(status)) items.push({ title: r.title, grade: r.grade, grades: gradesOf(r.grade), status, url: `/r/${r.slug}`, alt: r.group_key ? `/g/${r.group_key}` : null, deadlineAt: r.deadline_at, openAt: r.open_at, ...extra(r) }); // alt: 선착순 한 모집이 실제로 열리는 주소
    }
    // 신입생 안내: 접수 전인 자유학기 묶음의 프로그램 안내·연습(여는 시각과 지금 열렸는지)
    const as = guideAs(ctx, school.id);
    const guides = db.all('SELECT * FROM groups WHERE school_id = ? ORDER BY created_at', school.id).filter((g) => !me || inGrade(g.grade, me.grade)).map((g) => {
      const st = guideOf(g, as);
      return st ? { key: g.key, title: g.title, grade: g.grade, guideAt: st.guideAt, trialAt: st.trialAt, guideOpen: st.guideOpen, trialOpen: st.trialOpen, note: st.note, cohorts: cohortLabels(st.cfg) } : null;
    }).filter(Boolean);
    return { schoolName: school.name, items, guides, ...(as === null ? {} : { as }),
      codeLogin: !!db.get('SELECT 1 AS x FROM school_students WHERE school_id = ? AND code_hash IS NOT NULL LIMIT 1', school.id) || !!school.trial_claim, // 코드를 나눠 준 학교: 코드로 먼저 들어온다
      trialClaim: !!school.trial_claim, // 연수·시연: 「내 체험 번호 바로 받기」
      me: me ? { grade: me.grade, class: me.class, number: me.number } : null };
  });

  // ── 대리 입력 / 무희망 확인 ──
  const proxyTarget = (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    const s = db.get('SELECT * FROM students WHERE id = ? AND round_id = ?', Number(ctx.params.sid), round.id);
    if (!s) throw new HttpError(404, 'NOT_FOUND', '학생을 찾을 수 없습니다.');
    return { t, round, s };
  };
  route('POST', '/api/teacher/rounds/:id/students/:sid/application', (ctx) => {
    const { t, round, s } = proxyTarget(ctx);
    const note = text(ctx.body.note, 200, '학생 의사 확인 방법'); // 선택 입력. 비워도 누가 언제 대신 입력했는지는 기록된다
    return saveApplication({ roundId: round.id, student: s, actor: `teacher:${t.id}`, kind: 'SUBMITTED', prefs: ctx.body.prefs, note, requestId: ctx.body.requestId, baseVersion: ctx.body.baseVersion });
  });
  route('POST', '/api/teacher/rounds/:id/students/:sid/no-preference', (ctx) => {
    const { t, round, s } = proxyTarget(ctx);
    if (!round.allow_no_pref) throw new HttpError(409, 'NO_PREF_POLICY', '이 모집은 희망 없음 처리를 사용하지 않습니다. (준비 단계에서 학교 정책으로 정한 경우에만 가능)');
    const note = text(ctx.body.note, 200, '확인 근거', true);
    return saveApplication({ roundId: round.id, student: s, actor: `teacher:${t.id}`, kind: 'NO_PREFERENCE_CONFIRMED', prefs: [], note, requestId: ctx.body.requestId, baseVersion: ctx.body.baseVersion });
  });

  // ── 배정: 계산(비공개) 과 공개(확정) 를 분리 ──
  route('POST', '/api/teacher/rounds/:id/allocate', (ctx) => {
    const t = needTeacher(ctx);
    const id = roundFor(t, ctx.params.id).id;
    let failure = null;
    let runId = null;
    try {
      runId = db.tx(() => {
      const existing = verifiedRun(id);
      if (existing) return existing.id; // 두 기기에서 눌러도, 다시 눌러도 같은 실행 하나만 존재
      const round = db.get('SELECT * FROM rounds WHERE id = ?', id);
      needStatus(round, 'CLOSED');
      if (isFcfs(round)) throw new HttpError(409, 'GROUP_ONLY', '선착순 모집은 선착순 배정으로 한 번에 배정합니다.');
      // 겹치지 않게 걸어 둔 모집을 먼저 배정해야 그 결과를 뺄 수 있다
      const waiting = avoidRounds(round).filter((r) => !verifiedRun(r.id));
      if (waiting.length) throw new HttpError(409, 'AVOID_PENDING', `먼저 "${waiting[0].title}" 모집을 배정해 주세요. 그 결과와 겹치지 않게 배정합니다.`);
      let snap = buildSnapshot(round);
      const unsubmitted = new Set(snap.unresolved);
      if (unsubmitted.size) {
        // 미제출 학생이 있으면 교사가 "미제출 포함"을 분명히 고른 경우에만 진행한다(화면에서 확인 창으로 묻는다).
        if (ctx.body.includeUnsubmitted !== true) {
          throw new HttpError(409, 'UNRESOLVED', `신청이 확인되지 않은 학생이 ${unsubmitted.size}명 있어 배정할 수 없습니다.`, { unresolved: snap.unresolved });
        }
        // 미제출 학생은 지망 단계에 참가하지 않고 남은 자리에 배정된다. 누가 그렇게 정했는지 신청 기록으로 남긴다.
        const at = iso();
        for (const sid of unsubmitted) {
          const version = db.get('SELECT COALESCE(MAX(version), 0) AS v FROM application_versions WHERE round_id = ? AND student_id = ?', id, sid).v + 1;
          const ins = db.run(
            `INSERT INTO application_versions (school_id, round_id, student_id, version, kind, prefs, accepted_at, entered_by, note, receipt, request_id, payload_hash)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
            t.school_id, id, sid, version, 'NO_PREFERENCE_CONFIRMED', '[]', at, `teacher:${t.id}`, UNSUBMITTED_NOTE, '', `unsubmitted-${version}-${at}`, 'unsubmitted'
          );
          const receipt = `${at.slice(2, 10).replace(/-/g, '')}-${String(ins.lastInsertRowid).padStart(6, '0')}`;
          db.run('UPDATE application_versions SET receipt = ? WHERE id = ?', receipt, ins.lastInsertRowid);
          db.run(
            'INSERT INTO applications (school_id, round_id, student_id, kind, prefs, version, accepted_at, entered_by, note, receipt) VALUES (?,?,?,?,?,?,?,?,?,?)',
            t.school_id, id, sid, 'NO_PREFERENCE_CONFIRMED', '[]', version, at, `teacher:${t.id}`, UNSUBMITTED_NOTE, receipt
          );
        }
        audit(t.school_id, id, `teacher:${t.id}`, 'UNSUBMITTED_INCLUDED', `${unsubmitted.size}명을 남은 자리 배정으로 처리`);
        snap = buildSnapshot(round);
      }
      let out;
      try {
        out = engine.allocate({ ...snap.input, students: snap.input.students.map(({ v, ...s }) => s) }, round.lottery_seed);
      } catch (e) {
        if (e instanceof engine.AllocationError) failure = e; // 아래에서 트랜잭션을 되돌린다(미제출 처리도 함께 취소)
        throw e;
      }
      const run = db.run(
        'INSERT INTO runs (school_id, round_id, status, algorithm, seed, snapshot_hash, snapshot, verification, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        t.school_id, id, 'VERIFIED', out.algorithm, round.lottery_seed, snap.hash, snap.snapshot, JSON.stringify(out.verification), t.id, iso()
      );
      for (const a of out.assignments) {
        db.run('INSERT INTO results (run_id, student_id, program_id, stage, trail) VALUES (?,?,?,?,?)', run.lastInsertRowid, a.studentId, a.programId, a.stage, JSON.stringify({ trail: a.trail, noPreference: a.noPreference, unsubmitted: unsubmitted.has(a.studentId) }));
      }
      db.run("UPDATE rounds SET status = 'REVIEW' WHERE id = ?", id);
      audit(t.school_id, id, `teacher:${t.id}`, 'ALLOCATED', `run:${run.lastInsertRowid} ${out.algorithm}`);
      return run.lastInsertRowid;
      });
    } catch (e) {
      if (!failure || e !== failure) throw e; // 배정 실패가 아니면 그대로 올린다
    }
    if (failure) {
      audit(t.school_id, id, `teacher:${t.id}`, 'ALLOCATION_FAILED', failure.code);
      // 누가·왜 막혔는지 함께 알려 준다(이름은 서버에 없으므로 학번으로). 예전 결과가 있었다면 그대로 남는다
      const stuck = ((failure.details && failure.details.studentsWithoutOption) || []).map((sid) => db.get('SELECT grade, class, number FROM students WHERE id = ? AND round_id = ?', sid, id)).filter(Boolean);
      const who = stuck.length ? ` 참여 제한 때문에 갈 수 있는 프로그램이 없는 학생 ${stuck.length}명: ${stuck.slice(0, 10).map((x) => (x.grade || x.class ? `${x.grade}-${x.class}-${x.number}` : `${x.number}번`)).join(', ')}${stuck.length > 10 ? ' 외' : ''}.` : '';
      throw new HttpError(422, 'ALLOCATION_FAILED', failure.message + who + ' 결과는 만들어지지 않았습니다.', { code: failure.code, stuck: stuck.length });
    }
    return { runId };
  });

  route('POST', '/api/teacher/rounds/:id/publish', (ctx) => {
    const t = needTeacher(ctx);
    const id = roundFor(t, ctx.params.id).id;
    db.tx(() => {
      const round = db.get('SELECT * FROM rounds WHERE id = ?', id);
      if (round.status === 'PUBLISHED') return;
      needStatus(round, 'REVIEW');
      const run = verifiedRun(id);
      if (!run || run.id !== Number(ctx.body.runId)) throw new HttpError(409, 'RUN_MISMATCH', '검토한 결과와 현재 결과가 다릅니다. 화면을 새로 고쳐 주세요.');
      if (buildSnapshot(round).hash !== run.snapshot_hash) throw new HttpError(409, 'INPUT_CHANGED', '배정 뒤 입력이 달라져 공개할 수 없습니다.');
      // 배정되지 않은 학생이 있는 결과는 공개하지 않는다(다른 확인 필요 항목은 화면에서 경고하고 교사가 정한다)
      const placed = db.get('SELECT COUNT(*) AS n FROM results WHERE run_id = ?', run.id).n, total = db.get('SELECT COUNT(*) AS n FROM students WHERE round_id = ?', id).n;
      if (placed < total) throw new HttpError(409, 'INCOMPLETE', `배정되지 않은 학생이 ${total - placed}명 있어 공개할 수 없습니다. 명단에서 배정하거나 다시 배정해 주세요.`);
      // 활성 결과 포인터를 한 번에 바꾼다. 학생마다 반쪽 결과를 보는 일이 없다.
      db.run("UPDATE rounds SET status = 'PUBLISHED', active_run_id = ? WHERE id = ?", run.id, id);
      db.run('UPDATE runs SET published_at = ? WHERE id = ?', iso(), run.id);
      audit(t.school_id, id, `teacher:${t.id}`, 'PUBLISHED', `run:${run.id}`);
    });
    freesemAuto(t.school_id, db.get('SELECT group_key FROM rounds WHERE id = ?', id).group_key, `teacher:${t.id}`); // 자유학기 묶음이면 잠시 뒤 자유학기 사이트로 보낸다(실패해도 공개는 그대로)
    return { ok: true };
  });

  // 공개를 거둔다: 학생 화면에서 결과가 사라지고 '배정 검토'로 돌아간다. 배정 결과 자체는 그대로다.
  route('POST', '/api/teacher/rounds/:id/unpublish', (ctx) => {
    const t = needTeacher(ctx);
    const id = roundFor(t, ctx.params.id).id;
    db.tx(() => {
      const round = db.get('SELECT * FROM rounds WHERE id = ?', id);
      needStatus(round, 'PUBLISHED');
      db.run("UPDATE rounds SET status = 'REVIEW', active_run_id = NULL WHERE id = ?", id);
      db.run('UPDATE runs SET published_at = NULL WHERE round_id = ?', id);
      audit(t.school_id, id, `teacher:${t.id}`, 'UNPUBLISHED');
    });
    return { ok: true };
  });

  // 배정을 취소하고 접수 마감으로 돌아간다. 배정 결과는 지워지고, '미제출 포함'으로 처리했던 학생은 다시 미제출이 된다.
  // 추첨 기준은 그대로라, 신청이 바뀌지 않았다면 다시 배정해도 같은 결과가 나온다(마음에 드는 결과를 고를 수 없다).
  route('POST', '/api/teacher/rounds/:id/unallocate', (ctx) => {
    const t = needTeacher(ctx);
    const id = roundFor(t, ctx.params.id).id;
    db.tx(() => {
      needStatus(db.get('SELECT * FROM rounds WHERE id = ?', id), 'REVIEW');
      if (isFcfs(db.get('SELECT * FROM rounds WHERE id = ?', id))) throw new HttpError(409, 'GROUP_ONLY', '선착순 모집은 선착순 배정 취소로 한 번에 취소합니다.');
      // 이 모집의 결과를 빼고 배정한 모집이 있으면, 그쪽 배정부터 취소해야 한다
      const after = db.all('SELECT * FROM rounds WHERE school_id = ? AND id != ?', t.school_id, id).filter((r) => avoidIds(r).includes(id) && verifiedRun(r.id));
      if (after.length) throw new HttpError(409, 'AVOID_IN_USE', `"${after[0].title}" 모집이 이 결과를 기준으로 배정되었습니다. 그 모집의 배정을 먼저 취소해 주세요.`);
      db.run("UPDATE rounds SET status = 'CLOSED', active_run_id = NULL WHERE id = ?", id);
      db.run('DELETE FROM runs WHERE round_id = ?', id);
      const back = db.run('DELETE FROM applications WHERE round_id = ? AND note = ?', id, UNSUBMITTED_NOTE).changes;
      audit(t.school_id, id, `teacher:${t.id}`, 'ALLOCATION_CANCELLED', `미제출로 되돌린 학생 ${back}명`);
    });
    return { ok: true };
  });

  // 준비 단계 초기화: 명부·프로그램·참여 제한·받은 신청을 모두 지운다. 모집 이름과 설정(입장 방법·안내문·시각)은 남는다.
  route('POST', '/api/teacher/rounds/:id/reset', (ctx) => {
    const t = needTeacher(ctx);
    const id = roundFor(t, ctx.params.id).id;
    let removed;
    db.tx(() => {
      needStatus(db.get('SELECT * FROM rounds WHERE id = ?', id), 'PREP');
      ownEdit(db.get('SELECT * FROM rounds WHERE id = ?', id));
      removed = {
        students: db.get('SELECT COUNT(*) AS n FROM students WHERE round_id = ?', id).n,
        programs: db.get('SELECT COUNT(*) AS n FROM programs WHERE round_id = ?', id).n,
        applications: db.get('SELECT COUNT(*) AS n FROM applications WHERE round_id = ?', id).n,
      };
      db.run('UPDATE rounds SET active_run_id = NULL, lottery_seed = NULL WHERE id = ?', id);
      db.run('DELETE FROM runs WHERE round_id = ?', id);
      db.run('DELETE FROM students WHERE round_id = ?', id); // 신청·이력·제한·접속도 함께 지워진다
      db.run('DELETE FROM programs WHERE round_id = ?', id);
      audit(t.school_id, id, `teacher:${t.id}`, 'RESET', `students:${removed.students} programs:${removed.programs} applications:${removed.applications}`);
    });
    return { ok: true, removed };
  });

  // 모집 삭제: 명부·프로그램·신청·배정 결과까지 모두 지운다(되돌릴 수 없다). 누가 언제 지웠는지만 기록에 남는다.
  route('POST', '/api/teacher/rounds/:id/delete', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    db.tx(() => {
      const students = db.get('SELECT COUNT(*) AS n FROM students WHERE round_id = ?', round.id).n;
      db.run('DELETE FROM inquiries WHERE round_id = ? AND school_id = ?', round.id, t.school_id); // 문의 쪽지에도 학번·이름이 있다
      db.run('DELETE FROM rounds WHERE id = ?', round.id); // 딸린 자료는 함께 지워진다
      audit(t.school_id, round.id, `teacher:${t.id}`, 'ROUND_DELETED', `${round.status} students:${students}`); // 모집 이름·학생 정보는 남기지 않는다
    });
    return { ok: true };
  });

  // 접수 중 마감 시각 바꾸기: 접수를 멈추지 않고 연장하거나 당길 수 있다. 비우면 교사가 직접 마감할 때까지 받는다.
  route('PUT', '/api/teacher/rounds/:id/deadline', (ctx) => {
    const t = needTeacher(ctx);
    const id = roundFor(t, ctx.params.id).id;
    const deadline = parseDeadline(ctx.body.deadlineAt);
    if (deadline && deadline <= iso()) throw bad('마감 시각은 현재보다 뒤여야 합니다.');
    db.tx(() => {
      const round = db.get('SELECT * FROM rounds WHERE id = ?', id);
      needStatus(round, 'OPEN');
      if (deadline && round.open_at && round.open_at >= deadline) throw bad('마감 시각은 시작 시각보다 뒤여야 합니다.');
      db.run('UPDATE rounds SET deadline_at = ? WHERE id = ?', deadline, id);
      for (const s of siblingsOf(round, 'OPEN')) db.run('UPDATE rounds SET deadline_at = ? WHERE id = ?', deadline, s.id);
      audit(t.school_id, id, `teacher:${t.id}`, 'DEADLINE_CHANGED', deadline || '없음');
    });
    return { ok: true };
  });

  route('GET', '/api/teacher/rounds/:id/export', (ctx) => {
    const t = needTeacher(ctx);
    const round = roundFor(t, ctx.params.id);
    needStatus(round, 'REVIEW', 'PUBLISHED');
    const run = verifiedRun(round.id);
    const byClass = ctx.query.get('by') === 'class';
    const rows = db.all(
      `SELECT s.grade, s.class, s.number, s.name, p.name AS program, p.place, p.sort
       FROM results r JOIN students s ON s.id = r.student_id JOIN programs p ON p.id = r.program_id
       WHERE r.run_id = ? AND s.school_id = ?
       ORDER BY ${byClass ? 's.grade, s.class, s.number' : 'p.sort, p.id, s.grade, s.class, s.number'}`,
      run.id, t.school_id
    );
    // 지도에 필요한 명단만 내보낸다. 학생별 희망순위·추첨 정보는 넣지 않는다.
    const table = byClass
      ? [['학년', '반', '번호', '이름', '배정 프로그램', '장소/준비물'], ...rows.map((r) => [r.grade, r.class, r.number, r.name, r.program, r.place])]
      : [['배정 프로그램', '장소/준비물', '학년', '반', '번호', '이름'], ...rows.map((r) => [r.program, r.place, r.grade, r.class, r.number, r.name])];
    audit(t.school_id, round.id, `teacher:${t.id}`, 'EXPORTED', byClass ? 'class' : 'program');
    const basename = `${round.title}_${byClass ? '학급별' : '프로그램별'}_배정 명단${round.status === 'REVIEW' ? '(미확정)' : ''}`;
    // 엑셀·한글 파일은 교사 브라우저에서 만든다. 여기서는 묶음(반 또는 프로그램)별 명단만 준다.
    const doc = { title: round.title, school: t.school_name, by: byClass ? 'class' : 'program', draft: round.status === 'REVIEW', basename, rows };
    if (ctx.query.get('format') === 'json') return doc;
    // PDF 는 글꼴을 넣어 여기서 직접 만든다(인쇄 창을 거치면 기기에 따라 깨진 파일이 나온다)
    if (ctx.query.get('format') === 'pdf') return { raw: require('./roster-pdf').buildPdf(doc), type: 'application/pdf', headers: { 'Content-Disposition': `attachment; filename="roster.pdf"; filename*=UTF-8''${encodeURIComponent(basename + '.pdf')}` } };
    const filename = basename + '.csv';
    return { raw: toCsv(table), type: 'text/csv; charset=utf-8', headers: { 'Content-Disposition': `attachment; filename="roster.csv"; filename*=UTF-8''${encodeURIComponent(filename)}` } };
  });

  // ── 학생 ──
  route('GET', '/api/public/rounds/:slug', (ctx) => {
    const round = db.get('SELECT * FROM rounds WHERE slug = ?', ctx.params.slug);
    if (!round) throw new HttpError(404, 'NOT_FOUND', '모집을 찾을 수 없습니다. QR을 다시 확인해 주세요.');
    return { round: publicRound(round) }; // 명단·결과는 포함하지 않는다
  });


  // 자유학기 묶음의 학생 첫 화면: 시간대 목록. 들어와 있는 학생에게는 시간대마다 냈는지·어디에 배정됐는지도 알려 준다.
  /** 묶음 안내문: 학생이 누구인지 알면 그 학생 반(명부에 든 시간대)의 글, 모르면 모든 시간대의 글이 같을 때만 */
  function groupNotice(rounds, who) {
    if (who) {
      const r = rounds.find((x) => db.get('SELECT 1 AS x FROM students WHERE round_id = ? AND grade = ? AND class = ? AND number = ?', x.id, who.grade, who.class, who.number));
      if (r) return r.notice || '';
    }
    return rounds.every((x) => (x.notice || '') === (rounds[0].notice || '')) ? rounds[0].notice || '' : '';
  }
  route('GET', '/api/public/groups/:key', (ctx) => {
    const rounds = groupRounds(ctx.params.key);
    if (!rounds.length) throw new HttpError(404, 'NOT_FOUND', '모집을 찾을 수 없습니다. QR을 다시 확인해 주세요.');
    const s = studentOf(ctx.req);
    const inGroup = s && rounds.some((r) => r.id === s.round_id);
    return {
      title: rounds[0].group_title,
      schoolName: db.get('SELECT name FROM schools WHERE id = ?', rounds[0].school_id).name,
      contact: rounds[0].contact,
      mode: rounds[0].group_mode, solo: isSolo(rounds[0]), auth: studentAuth(rounds[0].auth_mode), codeOnly: rounds[0].auth_mode === 'SCHOOL', notice: groupNotice(rounds, inGroup ? s : portalStudent(ctx.req, rounds[0].school_id)), loginSlug: rounds[0].slug,
      schoolSlug: schoolSlug(rounds[0].school_id),
      trialClaim: !!db.get('SELECT trial_claim FROM schools WHERE id = ?', rounds[0].school_id).trial_claim, // 체험: 공통 화면에서 번호를 받아 들어온다
      student: inGroup ? { grade: s.grade, class: s.class, number: s.number, name: s.name } : null,
      slots: rounds.map((r) => {
        const out = { slug: r.slug, label: r.slot_label, status: publicStatus(r), deadlineAt: r.deadline_at, submitted: null, result: null };
        if (!inGroup) return out;
        const twin = db.get('SELECT * FROM students WHERE round_id = ? AND grade = ? AND class = ? AND number = ?', r.id, s.grade, s.class, s.number);
        if (!twin || normName(twin.name) !== normName(s.name)) return out;
        const app = db.get('SELECT kind, note FROM applications WHERE round_id = ? AND student_id = ?', r.id, twin.id);
        out.submitted = !!app && app.note !== UNSUBMITTED_NOTE;
        if (r.status === 'PUBLISHED' && r.active_run_id && !viewEnded(r)) {
          const res = db.get('SELECT p.name, p.place FROM results x JOIN programs p ON p.id = x.program_id WHERE x.run_id = ? AND x.student_id = ?', r.active_run_id, twin.id);
          if (res) out.result = { programName: res.name, place: res.place };
        }
        return out;
      }),
    };
  });

  /** 묶음에 들어와 있는 학생과, 시간대마다 그 학생에 해당하는 명부 줄 */
  function groupStudent(ctx) {
    const s = needStudent(ctx);
    const rounds = groupRounds(ctx.params.key);
    if (!rounds.some((r) => r.id === s.round_id)) throw new HttpError(401, 'LOGIN_REQUIRED', '다시 로그인해 주세요.');
    const twins = new Map();
    for (const r of rounds) {
      const twin = db.get('SELECT * FROM students WHERE round_id = ? AND grade = ? AND class = ? AND number = ?', r.id, s.grade, s.class, s.number);
      if (twin && normName(twin.name) === normName(s.name)) twins.set(r.id, twin);
    }
    return { s, rounds, twins };
  }
  /** 학생의 한 화면 신청: 시간대마다 프로그램과 남은 자리, 내가 잡은 자리, 발표 뒤에는 배정 결과 */
  function groupView(s, rounds, twins) {
    return {
      title: rounds[0].group_title, contact: rounds[0].contact,
      ranked: rounds.length === 1 && isSolo(rounds[0]) && !!rounds[0].fcfs_ranked, // 1~3지망을 적어 내는 선착순
      minPrefs: prefNeed(rounds[0]),
      consent: consentState(rounds[0], s),
      student: { grade: s.grade, class: s.class, number: s.number, name: s.name },
      slots: rounds.filter((r) => twins.has(r.id)).map((r) => {
        const twin = twins.get(r.id);
        const blocked = twin ? new Set(restrictionsOf(r.id).filter((x) => x.student_id === twin.id).map((x) => x.program_id)) : new Set();
        const counts = new Map(db.all("SELECT prefs, COUNT(*) AS n FROM applications WHERE round_id = ? AND kind = 'SUBMITTED' GROUP BY prefs", r.id).map((x) => [JSON.parse(x.prefs)[0], x.n]));
        const app = twin ? db.get('SELECT * FROM applications WHERE round_id = ? AND student_id = ?', r.id, twin.id) : null;
        const ended = viewEnded(r);
        let result = null;
        if (twin && r.status === 'PUBLISHED' && r.active_run_id && !ended) {
          const res = db.get('SELECT p.name, p.place, x.stage FROM results x JOIN programs p ON p.id = x.program_id WHERE x.run_id = ? AND x.student_id = ?', r.active_run_id, twin.id);
          if (res) result = { programName: res.name, place: res.place, picked: res.stage === '1' };
        }
        return {
          slug: r.slug, label: r.slot_label.split(' · ')[0], area: r.slot_area, status: publicStatus(r), deadlineAt: r.deadline_at, openAt: r.open_at, member: !!twin,
          programs: programsOf(r.id).filter((p) => !blocked.has(p.id)).map((p) => ({ id: p.id, name: p.name, dk: dupKeyOf(r.slot_area || r.slot_label, p), description: p.description, place: p.place, capacity: p.target, left: Math.max(0, p.target - (counts.get(p.id) || 0)) })),
          claim: app && app.kind === 'SUBMITTED' && !ended ? JSON.parse(app.prefs)[0] : null,
          byTeacher: !!app && app.kind === 'SUBMITTED' && app.entered_by !== 'student',
          result,
        };
      }),
    };
  }
  route('GET', '/api/student/group/:key', (ctx) => {
    const { s, rounds, twins } = groupStudent(ctx);
    return groupView(s, rounds, twins);
  });
  // 여러 시간대를 한 번에 낸다. 시간대마다 따로 판정해, 잡은 자리는 확정되고 찬 곳만 다시 고르게 한다.
  route('POST', '/api/student/group/:key/apply', (ctx) => {
    const { s, rounds, twins } = groupStudent(ctx);
    needConsent(rounds[0], s);
    const picks = ctx.body.picks;
    if (!Array.isArray(picks) || picks.length > 40) throw bad('신청 내용이 올바르지 않습니다.');
    if (typeof ctx.body.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,56}$/.test(ctx.body.requestId)) throw bad('요청 식별자가 올바르지 않습니다.');
    const outcomes = [];
    rounds.forEach((r, i) => {
      const pick = picks.find((p) => p && p.slug === r.slug);
      if (!pick || pick.programId === null || pick.programId === undefined) return;
      const twin = twins.get(r.id);
      if (!twin) return outcomes.push({ slug: r.slug, ok: false, code: 'NOT_MEMBER', message: '이 시간대 명단에 없습니다. 선생님께 알려 주세요.' });
      const pid = Number(pick.programId);
      const cur = db.get('SELECT * FROM applications WHERE round_id = ? AND student_id = ?', r.id, twin.id);
      if (cur && cur.kind === 'SUBMITTED' && JSON.parse(cur.prefs)[0] === pid) return outcomes.push({ slug: r.slug, ok: true, same: true });
      try {
        saveApplication({ roundId: r.id, student: twin, actor: 'student', kind: 'SUBMITTED', prefs: [pid], note: '', requestId: `${ctx.body.requestId}-${i}`, baseVersion: cur ? cur.version : 0 });
        outcomes.push({ slug: r.slug, ok: true });
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        outcomes.push({ slug: r.slug, ok: false, code: e.code, message: e.message });
      }
    });
    return { outcomes, group: groupView(s, rounds, twins) };
  });

  // 선착순 · 1~3지망: 1지망부터 차례로 자리 잡기를 시도해, 처음 성공한 곳으로 바로 신청한다. 모두 찼으면 아무것도 바꾸지 않는다.
  route('POST', '/api/student/group/:key/apply-ranked', (ctx) => {
    const { s, rounds, twins } = groupStudent(ctx);
    needConsent(rounds[0], s);
    const r = rounds.find((x) => x.slug === ctx.body.slug);
    const twin = r && twins.get(r.id);
    if (!twin) throw new HttpError(403, 'NOT_MEMBER', '이 모집의 명단에 없습니다. 선생님께 알려 주세요.');
    const prefs = ctx.body.prefs;
    if (!Array.isArray(prefs) || !prefs.length || prefs.length > 3 || prefs.some((v) => !Number.isInteger(v)) || new Set(prefs).size !== prefs.length) throw bad('1지망부터 최대 3지망까지 서로 다른 프로그램을 골라 주세요.', 'BAD_PREFS');
    if (typeof ctx.body.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,56}$/.test(ctx.body.requestId)) throw bad('요청 식별자가 올바르지 않습니다.');
    { // 필수 지망: 아직 자리가 남은 프로그램(과 지금 내 자리)이 모자라면 그만큼만
      const slot = groupView(s, rounds, twins).slots.find((x) => x.slug === r.slug);
      const need = Math.min(prefNeed(r), slot.programs.filter((p) => p.left > 0 || p.id === slot.claim).length);
      if (prefs.length < need) throw bad(`${need}지망까지 반드시 골라야 합니다.`, 'PREF_REQUIRED');
    }
    // 학생이 적어 낸 지망 순서를 남긴다(선생님 화면에서 본다). 자리를 잡은 곳은 신청 내용(prefs)에 있다
    const keepWish = () => db.run('UPDATE applications SET wish = ? WHERE round_id = ? AND student_id = ?', JSON.stringify(prefs), r.id, twin.id);
    const tried = [];
    for (let i = 0; i < prefs.length; i++) {
      const cur = db.get('SELECT * FROM applications WHERE round_id = ? AND student_id = ?', r.id, twin.id);
      if (cur && cur.kind === 'SUBMITTED' && JSON.parse(cur.prefs)[0] === prefs[i]) { keepWish(); return { ok: true, rank: i + 1, programId: prefs[i], tried, group: groupView(s, rounds, twins) }; }
      try {
        saveApplication({ roundId: r.id, student: twin, actor: 'student', kind: 'SUBMITTED', prefs: [prefs[i]], note: '', requestId: `${ctx.body.requestId}-${i}`, baseVersion: cur ? cur.version : 0 });
        keepWish();
        return { ok: true, rank: i + 1, programId: prefs[i], tried, group: groupView(s, rounds, twins) };
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        // 자리가 없어서가 아니라 다른 이유(마감 시각, 시작 전 등)면 다음 지망으로 넘어가지 않는다
        if (!String(e.code).startsWith('SEAT_')) return { ok: false, message: e.message, tried, group: groupView(s, rounds, twins) };
        tried.push({ programId: prefs[i], code: e.code });
      }
    }
    return { ok: false, tried, group: groupView(s, rounds, twins) };
  });

  /** 자유학기 묶음: 한 시간대에 들어온 학생은 같은 묶음의 다른 시간대에 다시 로그인하지 않고 들어간다 */
  function carryOver(ctx, s) {
    const slug = ctx.query.get('slug');
    if (!slug) return s;
    const here = db.get('SELECT * FROM rounds WHERE id = ?', s.round_id);
    const there = db.get('SELECT * FROM rounds WHERE slug = ?', slug);
    if (!there || there.id === here.id || !here.group_key || here.group_key !== there.group_key || here.school_id !== there.school_id) return s;
    const twin = db.get('SELECT * FROM students WHERE round_id = ? AND grade = ? AND class = ? AND number = ?', there.id, s.grade, s.class, s.number);
    if (!twin || normName(twin.name) !== normName(s.name)) return s;
    if (there.device_lock) {
      const device = cookies(ctx.req).dv;
      if (!device) return s;
      const hash = sha256('device:' + device);
      if (!twin.device_hash) db.run('UPDATE students SET device_hash = ? WHERE id = ?', hash, twin.id);
      else if (twin.device_hash !== hash) return s;
    }
    setCookie(ctx.res, 'st', newSession('student_sessions', 'student_id', twin.id, STUDENT_SESSION_MIN), STUDENT_SESSION_MIN * 60);
    return twin;
  }

  /** 누구나 체험: 명단에 없는 학번으로 들어오면 그 자리에서 명단에 더한다. 정원 합계(최대 1000명)까지만 받는다 */
  const OPEN_MAX = 1000;
  // 한 기기(IP)가 '누구나 체험'에서 만들 수 있는 가짜 학생 수를 모집마다 제한한다.
  // 연수·시연은 참가자마다 다른 기기(IP)라 한 사람당 1명꼴이면 충분하고, 이 상한이 한 공격자의 대량 생성만 막는다.
  // 한 교실 와이파이에서 여럿이 들어오는 경우를 위해 환경 변수로 올릴 수 있다.
  const OPEN_JOIN_PER_IP = Number(process.env.OPEN_JOIN_PER_IP) || 15;
  const CLASSROOM_JOIN = 500; // 교실 모드(연수·강당 시연): 한 공유기 뒤에서 이만큼까지 스스로 들어온다
  function selfJoin(round, g, c, n, rawName, ip) {
    if (codeOnly) throw bad(NAMES_LOCKED, 'NAMES_LOCKED');
    const name = String(rawName === undefined || rawName === null ? '' : rawName).normalize('NFKC').replace(/\s+/g, ' ').trim();
    if (![g, c, n].every((v) => Number.isInteger(v) && v >= 1 && v <= 999) || !name || name.length > 20) throw bad('학년·반·번호(숫자)와 이름(20자 이내)을 적어 주세요.');
    if (round.status !== 'OPEN' || notYetOpen(round)) throw new HttpError(409, 'NOT_OPEN', '지금은 새로 들어올 수 없습니다. 접수가 시작되면 다시 들어와 주세요.');
    const joinKey = `selfjoin:${round.id}:${ip}`;
    if (isLocked(joinKey, round.classroom ? CLASSROOM_JOIN : OPEN_JOIN_PER_IP)) throw new HttpError(429, 'TOO_MANY', '같은 기기에서 너무 여러 번 들어왔습니다. 잠시 후 다시 해 주세요.');
    const seats = programsOf(round.id).reduce((a, p) => a + p.target, 0);
    const count = db.get('SELECT COUNT(*) AS n FROM students WHERE round_id = ?', round.id).n;
    if (count >= Math.min(seats, OPEN_MAX)) throw new HttpError(409, 'FULL', '자리가 모두 찼습니다. 더 들어올 수 없습니다.');
    const id = db.run('INSERT INTO students (school_id, round_id, grade, class, number, name) VALUES (?,?,?,?,?,?)', round.school_id, round.id, g, c, n, name).lastInsertRowid;
    addFail(joinKey, 10 * 60000); // 들어온 횟수를 10분 동안 센다(대량 생성 차단)
    audit(round.school_id, round.id, 'student', 'SELF_JOIN', `${g}-${c}-${n} ${name}`); // 교사가 수상한 몰림을 알아볼 수 있게 기록
    return db.get('SELECT * FROM students WHERE id = ?', id);
  }

  /** 코드만으로 들어오기: 학번을 받지 않으므로 이 모집의 번호마다 코드를 대조한다(번호별 확인값은 서로 달라 한 번에 찾을 수 없다) */
  function anonLogin(round, body, req, res) {
    const ip = clientIp(req);
    const students = studentsOf(round.id);
    const all = `alogin:${round.id}`; // 이 모집 전체에서 틀린 횟수(여러 곳에서 나눠 추측하는 것을 막는다)
    const ipKey = `aip:${round.id}:${ip}`; // 이 접속한 곳에서 틀린 횟수(학교 공유기 뒤의 반 전체가 한 주소로 보인다)
    const limit = Math.max(300, 10 * students.length);
    if (isLocked(ipKey, limit) || isLocked(all, limit * 5)) throw new HttpError(429, 'LOCKED', '여러 번 틀려 잠시 잠겼습니다. 5분 뒤 다시 시도하거나 선생님께 알려 주세요.');
    const code = normCode(body.code).slice(0, 40);
    let s = null;
    for (const x of students) { // 찾은 뒤에도 끝까지 대조해 걸리는 시간이 같게 한다
      const hit = !!x.code_hash && crypto.timingSafeEqual(Buffer.from(codeHash(x.id, code), 'hex'), Buffer.from(x.code_hash, 'hex'));
      if (hit) s = x;
    }
    if (!s || code.length !== CODE_LENGTH) {
      addFail(ipKey, 5 * 60000);
      addFail(all, 5 * 60000);
      throw new HttpError(401, 'BAD_LOGIN', '신청코드가 맞지 않습니다.');
    }
    if (round.device_lock) {
      let device = cookies(req).dv;
      if (!device || !/^[A-Za-z0-9_-]{20,}$/.test(device)) {
        device = crypto.randomBytes(24).toString('base64url');
        setCookie(res, 'dv', device, 180 * 24 * 3600);
      }
      const hash = sha256('device:' + device);
      if (!s.device_hash) db.run('UPDATE students SET device_hash = ? WHERE id = ?', hash, s.id);
      else if (s.device_hash !== hash) {
        db.run('UPDATE students SET blocked_at = ? WHERE id = ?', iso(), s.id);
        throw new HttpError(403, 'DEVICE_LOCKED', '이 코드는 다른 기기에서 이미 접속했습니다. 본인이 아니라면 선생님께 바로 알려 주세요.');
      }
    }
    setCookie(res, 'st', newSession('student_sessions', 'student_id', s.id, STUDENT_SESSION_MIN), STUDENT_SESSION_MIN * 60);
    return { ok: true };
  }

  /** 첫 접속 기기 고정: 이 학번으로 처음 들어온 기기만 계속 쓸 수 있다 */
  function deviceGate(round, s, req, res) {
    if (!round.device_lock) return;
    let device = cookies(req).dv;
    if (!device || !/^[A-Za-z0-9_-]{20,}$/.test(device)) {
      device = crypto.randomBytes(24).toString('base64url');
      setCookie(res, 'dv', device, 180 * 24 * 3600);
    }
    const hash = sha256('device:' + device);
    if (!s.device_hash) db.run('UPDATE students SET device_hash = ? WHERE id = ?', hash, s.id);
    else if (s.device_hash !== hash) {
      db.run('UPDATE students SET blocked_at = ? WHERE id = ?', iso(), s.id);
      throw new HttpError(403, 'DEVICE_LOCKED', '이 코드는 다른 기기에서 이미 접속했습니다. 본인이 아니라면 선생님께 바로 알려 주세요.');
    }
  }
  /** 학교 공통 코드만으로 학생 찾기. 학번을 받지 않으므로 전교생의 확인값과 하나씩 견준다(찾은 뒤에도 끝까지 견줘 걸리는 시간이 같다).
      틀리면 이 접속한 곳과 학교 전체의 틀린 횟수를 세어, 여러 번 틀리면 5분 잠근다 */
  function schoolStudentByCode(schoolId, rawCode, req) {
    const coded = db.get('SELECT COUNT(*) AS n FROM school_students WHERE school_id = ? AND code_hash IS NOT NULL', schoolId).n;
    const ipKey = `pip:${schoolId}:${clientIp(req)}`;
    const allKey = `plogin:${schoolId}`;
    const limit = Math.max(300, 10 * coded); // 학교 공유기 뒤에서는 전교생이 한 주소로 보인다
    if (isLocked(ipKey, limit) || isLocked(allKey, limit * 5)) throw new HttpError(429, 'LOCKED', '여러 번 틀려 잠시 잠겼습니다. 5분 뒤 다시 시도하거나 선생님께 알려 주세요.');
    const code = normCode(rawCode).slice(0, 40);
    let hit = null;
    if (code.length === CODE_LENGTH) {
      const same = (x) => crypto.timingSafeEqual(Buffer.from(schoolCodeHash(x.id, code), 'hex'), Buffer.from(x.code_hash, 'hex'));
      const key = schoolCodeKey(schoolId, code);
      // 열쇠로 바로 찾는다(학생 수와 상관없이 한 번). 맞는지는 원래 해시로 다시 확인한다
      for (const x of db.all('SELECT * FROM school_students WHERE school_id = ? AND code_key = ? AND code_hash IS NOT NULL', schoolId, key)) if (same(x)) hit = x;
      if (!hit) {
        // 열쇠가 생기기 전에 나눠 준 코드: 예전처럼 하나씩 견주고, 맞으면 열쇠를 채워 다음부터는 바로 찾는다
        for (const x of db.all('SELECT * FROM school_students WHERE school_id = ? AND code_hash IS NOT NULL AND code_key IS NULL', schoolId)) if (same(x)) hit = x;
        if (hit) db.run('UPDATE school_students SET code_key = ? WHERE id = ?', key, hit.id);
      }
    }
    if (!hit || code.length !== CODE_LENGTH) {
      addFail(ipKey, 5 * 60000);
      addFail(allKey, 5 * 60000);
      throw new HttpError(401, 'BAD_LOGIN', '신청코드가 맞지 않습니다.');
    }
    return hit;
  }
  /** 공통 화면에 코드로 들어와 있는 학생(school_students 줄). 다른 학교의 접속은 쓰지 않는다 */
  function portalStudent(req, schoolId) {
    const t = cookies(req).sp;
    if (!t) return null;
    const row = db.get('SELECT ss.*, ps.expires_at FROM portal_sessions ps JOIN school_students ss ON ss.id = ps.school_student_id WHERE ps.token_hash = ?', sha256(t));
    if (!row || row.expires_at <= iso() || !row.code_hash || (schoolId && row.school_id !== schoolId)) return null;
    return row;
  }
  const openPortal = (res, ss) => setCookie(res, 'sp', newSession('portal_sessions', 'school_student_id', ss.id, STUDENT_SESSION_MIN), STUDENT_SESSION_MIN * 60);
  /** 이 학생(학교 학번)이 이 모집(자유학기 묶음이면 묶음의 시간대 가운데)의 명부에 있는 줄 */
  function memberRow(round, ss) {
    const find = (rid) => db.get('SELECT * FROM students WHERE round_id = ? AND grade = ? AND class = ? AND number = ?', rid, ss.grade, ss.class, ss.number);
    let s = find(round.id);
    if (!s && round.group_key) for (const r of groupRounds(round.group_key)) { s = find(r.id); if (s) break; }
    return s || null;
  }
  /** 모집 화면으로 들여보내기(학교 공통 코드 모집만) */
  function enterRound(round, ss, req, res) {
    const s = round.auth_mode === 'SCHOOL' && round.school_id === ss.school_id ? memberRow(round, ss) : null;
    if (!s) throw new HttpError(403, 'NOT_MEMBER', '이 신청의 대상이 아닙니다. 선생님께 알려 주세요.');
    deviceGate(db.get('SELECT * FROM rounds WHERE id = ?', s.round_id), s, req, res);
    setCookie(res, 'st', newSession('student_sessions', 'student_id', s.id, STUDENT_SESSION_MIN), STUDENT_SESSION_MIN * 60);
    return { ok: true };
  }
  // 공통 화면: 신청코드만으로 들어온다(학년·반·번호를 묻지 않는다)
  // 체험 번호 받기: 켜 둔 학교에서만, 아직 안 나간 가짜 학번 하나를 골라 코드를 만들어 준다.
  // 고르기와 표시하기를 한 거래(트랜잭션)로 묶고 claimed_at IS NULL 조건으로 다시 확인해 같은 번호가 두 번 나가지 않는다
  route('POST', '/api/student/portal/trial-claim', ({ body, req, res }) => {
    const school = db.get('SELECT * FROM schools WHERE slug = ?', String(body.slug || ''));
    if (!school || !school.trial_claim) throw new HttpError(404, 'NOT_FOUND', '지금은 체험 번호를 받을 수 없습니다.');
    // 체험 중학교(가입 없는 가상 학교)는 학교 명단 전체에서 나눠 주고, 한 곳(학교 와이파이·줌)에서 몇 명이 들어와도 막지 않는다
    const demo = !!school.demo_at;
    const ipKey = `trial:${school.id}:${clientIp(req)}`;
    if (!demo && isLocked(ipKey, TRIAL_MAX + 20)) throw new HttpError(429, 'TOO_MANY', '잠시 후 다시 시도해 주세요.');
    const got = db.tx(() => {
      const x = db.get(`SELECT * FROM school_students WHERE school_id = ? ${demo ? '' : 'AND trial = 1 '}AND claimed_at IS NULL ORDER BY ${demo && demoGroupOf(school.id) ? 'number, class' : 'grade, class, number'} LIMIT 1`, school.id); // 자유학기 체험: 앞반·뒷반이 골고루 나가게
      if (!x) return null;
      const code = genCode();
      const ok = db.run('UPDATE school_students SET claimed_at = ?, code_hash = ?, code_key = ?, code_version = code_version + 1 WHERE id = ? AND claimed_at IS NULL', iso(), schoolCodeHash(x.id, code), schoolCodeKey(school.id, code), x.id).changes === 1;
      return ok ? { x, code } : null;
    });
    if (!got) throw new HttpError(409, 'TRIAL_EMPTY', '체험 번호가 모두 나갔습니다. 선생님께 알려 주세요.');
    if (!demo) addFail(ipKey, 10 * 60000);
    openPortal(res, got.x);
    return { ok: true, code: got.code.slice(0, 4) + '-' + got.code.slice(4), grade: got.x.grade, class: got.x.class, number: got.x.number };
  });
  route('POST', '/api/student/portal/login', ({ body, req, res }) => {
    const school = db.get('SELECT * FROM schools WHERE slug = ?', String(body.slug || ''));
    if (!school) throw new HttpError(401, 'BAD_LOGIN', '신청코드가 맞지 않습니다.');
    openPortal(res, schoolStudentByCode(school.id, body.code, req));
    return { ok: true };
  });
  // 공통 화면에서 모집을 눌렀을 때: 이미 코드로 들어와 있으면 다시 묻지 않고 그 모집으로 들여보낸다
  route('POST', '/api/student/enter', ({ body, req, res }) => {
    const round = db.get('SELECT * FROM rounds WHERE slug = ?', String(body.slug || ''));
    const ss = round ? portalStudent(req, round.school_id) : null;
    if (!ss) throw new HttpError(401, 'LOGIN_REQUIRED', '다시 로그인해 주세요.');
    return enterRound(round, ss, req, res);
  });

  route('POST', '/api/student/login', ({ body, req, res }) => {
    const round = db.get('SELECT * FROM rounds WHERE slug = ?', String(body.slug || ''));
    const mode = round ? round.auth_mode : 'CODE';
    if (round && mode === 'ANON') return anonLogin(round, body, req, res);
    if (round && mode === 'SCHOOL' && !Number(body.grade) && !Number(body.class) && !Number(body.number)) {
      // 학번 없이 코드만: 모집 화면으로 바로 온 학생. 공통 화면에도 들어온 것으로 해 둔다
      const ss = schoolStudentByCode(round.school_id, body.code, req);
      const out = enterRound(round, ss, req, res);
      openPortal(res, ss);
      return out;
    }
    const generic = new HttpError(401, 'BAD_LOGIN', mode === 'CODE' || mode === 'SCHOOL' ? '학년·반·번호 또는 신청코드가 맞지 않습니다.' : mode === 'PIN' ? '학년·반·번호, 이름 또는 입장 번호가 맞지 않습니다.' : '학년·반·번호 또는 이름이 맞지 않습니다.');
    if (!round) throw generic;
    const g = Number(body.grade), c = Number(body.class), n = Number(body.number);
    const all = `slogin:${round.id}:${g}-${c}-${n}`; // 이 학번으로 틀린 횟수(어디서든)
    const key = all + ':' + clientIp(req); // 이 학번으로, 이 접속한 곳에서 틀린 횟수
    // 같은 주소에서 틀린 횟수는 모집마다 센다. 학교 공유기 뒤에서는 반 전체가 한 주소로 보이므로, 명단이 클수록 넉넉하게(학생 1명당 10번).
    const ipKey = `sip:${round.id}:${clientIp(req)}`;
    const ipLimit = Math.max(300, 10 * db.get('SELECT COUNT(*) AS n FROM students WHERE round_id = ?', round.id).n);
    if (isLocked(key, STUDENT_TRIES) || isLocked(all, 30)) throw new HttpError(429, 'LOCKED', '여러 번 틀려 잠시 잠겼습니다. 5분 뒤 다시 시도하거나 선생님께 알려 주세요.');
    if (isLocked(ipKey, ipLimit)) throw new HttpError(429, 'TOO_MANY', '잠시 후 다시 시도해 주세요.');
    const find = (rid) => db.get('SELECT * FROM students WHERE round_id = ? AND grade = ? AND class = ? AND number = ?', rid, g, c, n);
    let s = [g, c, n].every(Number.isInteger) ? find(round.id) : null;
    // 자유학기 묶음은 반(A·B)마다 시간대가 달라, 묶음의 다른 시간대 명단에서도 찾는다
    if (!s && [g, c, n].every(Number.isInteger) && isFcfs(round)) for (const r of siblingsOf(round)) { s = find(r.id); if (s) break; }
    if (!s && mode === 'OPEN') s = selfJoin(round, g, c, n, body.name, clientIp(req));
    let ok;
    if (mode === 'SCHOOL') {
      // 학교 공통 코드: 학번이 이 모집의 대상이고, 학교에 등록된 그 학번의 코드와 맞아야 한다
      const ss = s ? schoolStudent(round.school_id, s.grade, s.class, s.number) : null;
      const given = Buffer.from(schoolCodeHash(ss ? ss.id : 0, normCode(body.code).slice(0, 40)), 'hex');
      ok = !!ss && !!ss.code_hash && crypto.timingSafeEqual(given, Buffer.from(ss.code_hash, 'hex'));
    } else if (mode === 'CODE') {
      const given = Buffer.from(codeHash(s ? s.id : 0, normCode(body.code)), 'hex');
      ok = !!s && !!s.code_hash && crypto.timingSafeEqual(given, Buffer.from(s.code_hash, 'hex'));
    } else {
      // 이름은 띄어쓰기·전각 차이를 무시하고 대조한다
      const norm = (v) => String(v || '').normalize('NFKC').replace(/\s/g, '').toLowerCase();
      ok = !!s && norm(body.name) !== '' && norm(body.name) === norm(s.name);
      if (mode === 'PIN') ok = ok && !!round.entry_pin && String(body.pin || '').trim() === round.entry_pin;
    }
    if (!ok) {
      addFail(key, 5 * 60000);
      addFail(all, 5 * 60000);
      addFail(ipKey, 10 * 60000);
      if (mode === 'OPEN' && s) throw new HttpError(401, 'TAKEN', '이미 다른 이름으로 들어온 번호입니다. 다른 번호를 골라 주세요.');
      throw generic;
    }
    fails.delete(key);
    if (round.device_lock) {
      // 첫 접속 기기 고정: 이 학번으로 처음 들어온 기기만 계속 쓸 수 있다. 다른 기기는 막고 교사 화면에 표시한다.
      let device = cookies(req).dv;
      if (!device || !/^[A-Za-z0-9_-]{20,}$/.test(device)) {
        device = crypto.randomBytes(24).toString('base64url');
        setCookie(res, 'dv', device, 180 * 24 * 3600);
      }
      const hash = sha256('device:' + device);
      if (!s.device_hash) db.run('UPDATE students SET device_hash = ? WHERE id = ?', hash, s.id);
      else if (s.device_hash !== hash) {
        db.run('UPDATE students SET blocked_at = ? WHERE id = ?', iso(), s.id);
        throw new HttpError(403, 'DEVICE_LOCKED', '이 학번은 다른 기기에서 이미 접속했습니다. 본인이 아니라면 선생님께 바로 알려 주세요.');
      }
    }
    setCookie(res, 'st', newSession('student_sessions', 'student_id', s.id, STUDENT_SESSION_MIN), STUDENT_SESSION_MIN * 60);
    return { ok: true };
  });

  route('POST', '/api/student/logout', ({ req, res }) => {
    const t = cookies(req).st;
    if (t) db.run('DELETE FROM student_sessions WHERE token_hash = ?', sha256(t));
    setCookie(res, 'st', '', 0);
    const p = cookies(req).sp; // 공통 화면 접속도 함께 끊는다(같이 쓰는 기기)
    if (p) db.run('DELETE FROM portal_sessions WHERE token_hash = ?', sha256(p));
    setCookie(res, 'sp', '', 0);
    return { ok: true };
  });

  const needStudent = (ctx) => {
    const s = studentOf(ctx.req);
    if (!s) throw new HttpError(401, 'LOGIN_REQUIRED', '다시 로그인해 주세요.');
    return s;
  };

  // 본인 것만 돌려준다. 학생 ID 는 세션에서만 정해지고 요청 값으로 바꿀 수 없다.
  route('GET', '/api/student/me', (ctx) => {
    const s = carryOver(ctx, needStudent(ctx));
    const round = db.get('SELECT * FROM rounds WHERE id = ?', s.round_id);
    const blocked = blockedFor(round, s.id);
    const all = programsOf(round.id);
    const taken = new Set(avoidPairs(round).filter(([sid]) => sid === s.id).map(([, pid]) => pid)); // 이미 배정받아 빠진 프로그램
    const programs = all.filter((p) => !blocked.has(p.id)).map((p) => ({ id: p.id, name: p.name, description: p.description, place: p.place }));
    const app = db.get('SELECT * FROM applications WHERE round_id = ? AND student_id = ?', round.id, s.id);
    let result = null;
    const ended = viewEnded(round); // 열람 기간이 끝나면 학생에게는 신청·결과를 더 보여 주지 않는다(교사 화면은 그대로)
    if (round.status === 'PUBLISHED' && round.active_run_id && !ended) {
      const r = db.get('SELECT * FROM results WHERE run_id = ? AND student_id = ?', round.active_run_id, s.id);
      if (r) {
        const names = new Map(all.map((p) => [p.id, p]));
        // 학생에게는 배정된 곳만 알려 준다. 몇 지망이었는지·남은 자리였는지는 교사 화면에서만 본다.
        result = { programName: names.get(r.program_id).name, place: names.get(r.program_id).place };
      }
    }
    return {
      round: publicRound(round),
      consent: consentState(round, s),
      student: { grade: s.grade, class: s.class, number: s.number, name: s.name },
      programs,
      maxPrefs: Math.min(prefLimit(round), programs.length),
      minPrefs: Math.min(prefNeed(round), programs.length),
      taken: all.filter((p) => taken.has(p.id)).map((p) => p.name),
      group: round.group_key ? { key: round.group_key, title: round.group_title, label: round.slot_label } : null,
      application: ended ? null : applicationView(app) || null,
      result,
    };
  });

  route('POST', '/api/student/application', (ctx) => {
    const s = needStudent(ctx);
    needConsent(db.get('SELECT * FROM rounds WHERE id = ?', s.round_id), s);
    return saveApplication({ roundId: s.round_id, student: s, actor: 'student', kind: 'SUBMITTED', prefs: ctx.body.prefs, note: '', requestId: ctx.body.requestId, baseVersion: ctx.body.baseVersion });
  });

  // ───────── 체험해 보기 ─────────
  // 가입 없이 가상 학교 하나를 만들어 교사·학생 화면을 둘러본다. 가상 자료만 들어 있고 몇 시간 뒤 통째로 지운다.
  /** 학교 하나를 통째로 지운다(체험 학교 전용): school_id · teacher_id 가 달린 모든 표에서 */
  function deleteSchool(id) {
    const tables = db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((x) => x.name);
    const has = (t, col) => db.all(`PRAGMA table_info(${t})`).some((c) => c.name === col);
    db.tx(() => {
      db.raw.exec('PRAGMA defer_foreign_keys = ON');
      for (const t of tables) if (has(t, 'teacher_id')) db.run(`DELETE FROM ${t} WHERE teacher_id IN (SELECT id FROM teachers WHERE school_id = ?)`, id);
      db.run('DELETE FROM rounds WHERE school_id = ?', id); // 명부·프로그램·신청·결과가 따라 지워진다
      db.run('DELETE FROM school_students WHERE school_id = ?', id);
      for (const t of tables) if (t !== 'schools' && has(t, 'school_id')) db.run(`DELETE FROM ${t} WHERE school_id = ?`, id);
      db.run('DELETE FROM schools WHERE id = ? AND demo_at IS NOT NULL', id);
    });
  }
  function purgeDemos() {
    const old = new Date(now().getTime() - DEMO_HOURS * 3600000).toISOString();
    for (const x of db.all('SELECT id FROM schools WHERE demo_at IS NOT NULL AND demo_at <= ?', old)) deleteSchool(x.id);
  }
  const isDemo = (schoolId) => !!db.get('SELECT demo_at FROM schools WHERE id = ?', schoolId).demo_at;
  /** 이 서버의 다른 길을 교사 자격으로 안에서 부른다(체험 자료를 화면과 똑같은 길로 넣는다) */
  async function inner(cookie, method, path, body) {
    const req = { method, headers: { cookie, host: 'demo' }, socket: { remoteAddress: 'demo' } };
    const h = {};
    const res = { getHeader: (k) => h[k], setHeader: (k, v) => { h[k] = v; } };
    for (const r of routes) {
      if (r.method !== method) continue;
      const m = path.match(r.re);
      if (m) return r.handler({ req, res, params: Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]])), body: body || {}, query: new URLSearchParams() });
    }
    throw new Error('체험: 길 없음 ' + path);
  }
  const DEMO_CLUBS = [['축구부', '운동장', 16], ['농구부', '체육관', 14], ['배드민턴부', '강당', 14], ['밴드부', '음악실', 10], ['댄스부', '무용실', 12],
    ['미술부', '미술실', 12], ['코딩부', '컴퓨터실', 14], ['보드게임부', '2-3 교실', 14], ['요리부', '가사실', 12], ['독서토론부', '도서관', 12]];
  // 연수 시연(줌 400명): 6학년 체험 번호 500명이 받아 가 선착순으로 신청한다
  const DEMO_PERKS = [['생기부 AI 빙의 프리패스', '내 자리 컴퓨터', 3], ['교장선생님 투명인간 모드', '교무실 사각지대', 5], ['4시 30분 00초 순간이동권', '학교 정문', 5],
    ["공문서 기안 '반려 없음' 부적", '탕비실', 7], ['월요일 1교시 자체 휴강 소망권', '교사 휴게실', 10], ['열정 만렙 교무실 지킴이', '교무실 본진', 470]];
  const DEMO_SPORTS = [['풋살', '운동장', 25], ['피구', '체육관', 25], ['줄넘기', '강당', 25], ['탁구', '탁구실', 25], ['플라잉디스크', '운동장', 25]];
  // ── 자유학기 체험: 1학년 8반 × 24명, 앞반(1~4반)·뒷반(5~8반), 1기·2기 여섯 시간. 접수가 열려 있고 가상 학생 일부가 이미 신청해 있다
  const DEMO_TOPIC1 = [['보드게임 수학', '게임으로 배우는 수학'], ['영화로 보는 세계', '영화 속 나라와 문화'], ['생활 속 과학', '집에서 해 보는 실험'], ['캘리그라피', '손글씨 작품 만들기'], ['뉴스포츠', '새로운 체육 종목']];
  const DEMO_TOPIC2 = [['코딩 놀이터', '블록 코딩 작품'], ['우쿨렐레', '쉬운 곡 연주'], ['그림책 만들기', '나만의 책 한 권'], ['탁구', '기본 자세와 경기'], ['독서 토론', '짧은 글 읽고 말하기']];
  const DEMO_CAREER = [['직업 탐험대', '직업인 만나기'], ['창업 교실', '가게 열어 보기'], ['미래 설계', '10년 뒤 나'], ['목공', '작은 소품 만들기'], ['요리와 진로', '음식과 직업']];
  const DEMO_CROWD = 24; // 한 번에 신청하는 가상 학생 수
  const DEMO_GUESTS = 4; // 반마다 앞 번호 네 명(모두 32명)은 손님 몫, 나머지 160명은 가상 학생
  const DEMO_CASES = ['버전 1 · 자리가 넉넉할 때', '버전 2 · 신청 마감 안내'];
  /** 자유학기 체험 학교이면 버전 1 묶음의 주소 값 */
  const demoGroupOf = (schoolId) => (db.get('SELECT key FROM groups WHERE school_id = ? ORDER BY title LIMIT 1', schoolId) || {}).key || null;
  /** 가상 학생의 신청을 기록한다: [학생 키, 시간대, 프로그램] */
  function demoApply(t, added, idOf) {
    const at = iso();
    for (const [k, rid, pid] of added) {
      const sid = idOf.get(`${rid}|${k}`);
      const ins = db.run('INSERT INTO application_versions (school_id, round_id, student_id, version, kind, prefs, note, accepted_at, entered_by, request_id, receipt, payload_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        t.school_id, rid, sid, 1, 'SUBMITTED', JSON.stringify([pid]), '', at, 'student', 'demo-' + crypto.randomBytes(9).toString('hex'), '', '');
      const receipt = `${at.slice(2, 10).replace(/-/g, '')}-${String(ins.lastInsertRowid).padStart(6, '0')}`;
      db.run('UPDATE application_versions SET receipt = ? WHERE id = ?', receipt, ins.lastInsertRowid);
      db.run('INSERT INTO applications (school_id, round_id, student_id, kind, prefs, version, accepted_at, entered_by, note, receipt) VALUES (?,?,?,?,?,?,?,?,?,?)',
        t.school_id, rid, sid, 'SUBMITTED', JSON.stringify([pid]), 1, at, 'student', '', receipt);
    }
  }
  /** 가상 학생 몇 명이 여섯 시간을 한 번에 신청한다. 남은 학생 모두가 겹치지 않게 들어갈 수 있을 때만 넣는다. 반환: 신청한 학생 수 */
  function demoCrowd(t, key, count) {
    return db.tx(() => {
      const rounds = groupRounds(key, t);
      if (!rounds.length || rounds.some((r) => publicStatus(r) !== 'open')) throw new HttpError(409, 'WRONG_STATUS', '접수 중일 때만 가상 학생이 신청합니다.');
      const { input, idOf } = groupInput(rounds[0]);
      const busy = new Set(input.claims.map(([s]) => s));
      const free = db.all('SELECT id, grade, class, number FROM school_students WHERE school_id = ? AND number > ? ORDER BY number DESC, class', t.school_id, DEMO_GUESTS).filter((x) => !busy.has(skey(x)));
      const base = fcfs.shortage(input);
      for (let n = Math.min(count, free.length); n > 0; n = Math.floor(n / 2)) {
        for (let attempt = 0; attempt < 4; attempt++) {
          const left = new Map(input.programs.map((p) => [p.id, p.capacity]));
          for (const [, , p] of input.claims) left.set(p, left.get(p) - 1);
          const added = [];
          for (const st of free.slice(0, n)) {
            const k = skey(st), mine = new Set();
            for (const slot of input.slots) {
              if (!slot.students.includes(k)) continue;
              const list = input.programs.filter((p) => p.slot === slot.id);
              const can = list.map((p, i) => ({ p, w: 1 + ((i * 3) % 5) })).filter((x) => left.get(x.p.id) > 0 && !mine.has(x.p.key)); // 인기가 조금씩 다르게
              if (!can.length) continue;
              let x = crypto.randomInt(can.reduce((a, c) => a + c.w, 0)), pick = can[0].p;
              for (const c of can) { if (x < c.w) { pick = c.p; break; } x -= c.w; }
              mine.add(pick.key); left.set(pick.id, left.get(pick.id) - 1); added.push([k, slot.id, pick.id]);
            }
          }
          if (fcfs.shortage({ ...input, claims: [...input.claims, ...added] }) > base) continue;
          demoApply(t, added, idOf);
          return n;
        }
      }
      return 0;
    });
  }
  async function demoFreeSemester(ck, t, year) {
    const students = [];
    for (let c = 1; c <= 8; c++) for (let n = 1; n <= 24; n++) students.push({ grade: 1, class: c, number: n });
    await inner(ck, 'PUT', '/api/teacher/school/numbers', { students });
    await inner(ck, 'POST', '/api/teacher/school/codes', { mode: 'missing' });
    db.run('UPDATE schools SET trial_claim = 1 WHERE id = ?', t.school_id);
    db.run('UPDATE school_students SET claimed_at = ? WHERE school_id = ? AND number > ?', iso(), t.school_id, DEMO_GUESTS); // 가상 학생 번호는 손님에게 나가지 않게
    const tight = await demoBundle(ck, t, year, DEMO_CASES[1], 20); // 나중에 만든 것이 목록 위에 온다
    demoTight(t, tight);
    const key = await demoBundle(ck, t, year, DEMO_CASES[0], 22);
    demoCrowd(t, key, DEMO_CROWD * 2);
    return key;
  }
  /** 1기·2기 여섯 시간짜리 묶음을 만들어 접수를 연다. 1기·2기는 이름을 다르게 두고 서로 중복 불가로 묶는다 */
  async function demoBundle(ck, t, year, title, capacity) {
    const { key } = await inner(ck, 'POST', '/api/teacher/groups', { title, year, terms: 2, grade: 1 });
    const make = (names, time, cohort, floor) => [1, 2].flatMap((term) => names.map(([name, description], i) => ({ term, name: `${name} ${term}기`, time, cohort, capacity, place: `${floor}층 ${i + 1}실`, description, clash: [`${name} ${3 - term}기`] })));
    await inner(ck, 'PUT', `/api/teacher/groups/${key}/setup`, { cohorts: [{ name: 'A', classes: [1, 2, 3, 4] }, { name: 'B', classes: [5, 6, 7, 8] }], programs: {
      주제선택: [...make(DEMO_TOPIC1, '월2,3', 'A', 1), ...make(DEMO_TOPIC2, '수5,6', 'A', 2), ...make(DEMO_TOPIC1, '월5,6', 'B', 1), ...make(DEMO_TOPIC2, '수2,3', 'B', 2)],
      진로탐색: [...make(DEMO_CAREER, '수2,3', 'A', 3), ...make(DEMO_CAREER, '월2,3', 'B', 3)] } });
    for (const r of groupRounds(key, t)) await inner(ck, 'POST', `/api/teacher/rounds/${r.id}/open`, {});
    return key;
  }
  /**
   * 버전 2: 가상 학생이 모두 신청해, 한 시간(월요일 주제선택)에는 1기도 2기도 같은 프로그램만 자리가 남아 있다.
   * 둘은 중복 불가라 손님은 누구나 한쪽만 신청할 수 있다 → 고른 다섯 칸만 신청되고, 남은 칸은 교사가 정원을 늘려 넣는다.
   */
  function demoTight(t, key) {
    db.tx(() => {
      const rounds = groupRounds(key, t), { input, idOf } = groupInput(rounds[0]), added = [];
      for (const r of rounds) {
        const list = input.programs.filter((p) => p.slot === r.id), second = r.slot_term === 2;
        const hot = r.slot_area === '주제선택' && /\|월/.test(r.slot_key); // 이 시간은 마지막 프로그램만 비워 둔다(20명 × 4개 = 가상 학생 80명)
        const m = hot ? list.length - 1 : list.length;
        input.slots.find((x) => x.id === r.id).students.filter((x) => Number(x.split('-')[2]) > DEMO_GUESTS)
          .forEach((x, i) => added.push([x, r.id, list[(i + (second ? 1 + (Math.floor(i / m) % (m - 1)) : 0)) % m].id])); // 2기는 1기와 겹치지 않게 민다
      }
      demoApply(t, added, idOf);
    });
  }
  // 체험 선생님이 누르면 가상 학생들이 더 신청한다(남은 자리가 줄어드는 것을 함께 본다). 체험 학교에서만 된다
  route('POST', '/api/demo/crowd', (ctx) => {
    const t = needTeacher(ctx);
    const key = isDemo(t.school_id) ? demoGroupOf(t.school_id) : null;
    if (!key) throw new HttpError(404, 'NOT_FOUND', '찾을 수 없습니다.');
    return { count: demoCrowd(t, key, DEMO_CROWD) };
  });
  route('POST', '/api/demo/start', async ({ req, res, body }) => {
    if (!demoOn) throw new HttpError(404, 'NOT_FOUND', '찾을 수 없습니다.');
    const free = !!body && body.kind === 'free'; // 자유학기 체험(자유학기를 켠 사이트에서만)
    if (free && !freeSemester) throw new HttpError(403, 'FREE_SEMESTER_OFF', '이 사이트에서는 자유학기 묶음을 쓰지 않습니다.');
    const ipKey = 'demo:' + clientIp(req);
    if (isLocked(ipKey, DEMO_PER_IP)) throw new HttpError(429, 'TOO_MANY', '체험을 너무 여러 번 만들었습니다. 잠시 후 다시 해 주세요.');
    addFail(ipKey, 60 * 60000);
    purgeDemos();
    // 체험 학교가 너무 많으면 오래된 것부터 지운다
    const live = db.all('SELECT id FROM schools WHERE demo_at IS NOT NULL ORDER BY demo_at');
    for (const x of live.slice(0, Math.max(0, live.length - DEMO_MAX + 1))) deleteSchool(x.id);
    const schoolId = db.run('INSERT INTO schools (name, created_at, demo_at) VALUES (?,?,?)', '체험 중학교', iso(), iso()).lastInsertRowid;
    // 체험 선생님: 비밀번호로는 들어올 수 없다(이 접속으로만 쓴다)
    const tid = db.run("INSERT INTO teachers (school_id, login_id, name, pw_salt, pw_hash, created_at, role) VALUES (?,?,?,?,?,?,'ADMIN')",
      schoolId, 'demo-' + crypto.randomBytes(9).toString('hex'), '체험 선생님', crypto.randomBytes(16).toString('hex'), crypto.randomBytes(64).toString('hex'), iso()).lastInsertRowid;
    const token = newSession('teacher_sessions', 'teacher_id', tid, DEMO_HOURS * 60);
    const ck = 'tt=' + token;
    let group = null;
    try {
      if (free) group = await demoFreeSemester(ck, db.get('SELECT * FROM teachers WHERE id = ?', tid), now().getFullYear());
      else {
      // 1학년 20반 × 25명 = 500명, 모두 코드 발급. 모집 셋은 모두 「준비」: 연수 중 강사가 하나씩 「접수 시작」을 누른다
      const students = [];
      for (let c = 1; c <= 20; c++) for (let n = 1; n <= 25; n++) students.push({ grade: 1, class: c, number: n });
      await inner(ck, 'PUT', '/api/teacher/school/numbers', { students });
      await inner(ck, 'POST', '/api/teacher/school/codes', { mode: 'missing' }); // 코드는 버린다(학생 공통 QR로 들어오면 번호를 받아 새 코드가 생긴다)
      db.run('UPDATE schools SET trial_claim = 1 WHERE id = ?', schoolId); // 학생 공통 QR: 번호 자동 발급 · 바로 입장
      const year = now().getFullYear();
      const programs = (list) => list.map(([name, place, target]) => ({ name, description: '', place, target, maxCapacity: null }));
      // 정원 합이 학생 수(500명)와 꼭 같도록 비율대로 늘린다: 내림한 뒤 남는 자리는 소수점이 큰 순서로 1명씩(체험 화면에서 「정원 합계 ≠ 학생 수」 주의가 뜨지 않게)
      const fit = (list) => {
        const sum = list.reduce((x, p) => x + p[2], 0), raw = list.map((p) => (p[2] * students.length) / sum);
        const t = raw.map(Math.floor); let left = students.length - t.reduce((a, b) => a + b, 0);
        for (const i of raw.map((r, i) => i).sort((a, b) => (raw[b] - t[b]) - (raw[a] - t[a]) || a - b)) { if (left <= 0) break; t[i]++; left--; }
        return list.map(([n, p], i) => [n, p, t[i]]);
      };
      const make = async (title, mode, list, extra) => {
        const id = (await inner(ck, 'POST', '/api/teacher/rounds', { title, year, grade: 1 })).id;
        await inner(ck, 'PUT', `/api/teacher/rounds/${id}/mode`, { mode });
        if (extra) await extra(id);
        await inner(ck, 'PUT', `/api/teacher/rounds/${id}/school-students`, { students });
        await inner(ck, 'PUT', `/api/teacher/rounds/${id}/programs`, { programs: programs(list) });
        return id;
      };
      // 목록 위에서부터 ① ② ③ 으로 보이게 거꾸로 만든다
      await make('동아리 신청', 'LOTTERY', fit(DEMO_CLUBS)); // ③ 1~3지망 · 추첨
      await make('스포츠클럽', 'LOTTERY', fit(DEMO_SPORTS), (id) => inner(ck, 'PUT', `/api/teacher/rounds/${id}/max-prefs`, { count: 1 })); // ② 1지망만 · 단일 추첨
      await make('교무실 특권 뽑기', 'FCFS', DEMO_PERKS); // ① 선착순 · 500자리
      }
    } catch (e) {
      console.error('[demo]', e && e.message);
      deleteSchool(schoolId);
      throw e;
    }
    audit(schoolId, null, `teacher:${tid}`, 'DEMO_CREATED');
    setCookie(res, 'tt', token, DEMO_HOURS * 3600);
    return { ok: true, group };
  });
  // 체험 학교의 학생 한 명으로 학생 화면에 들어간다(코드 없이). 체험 학교에서만 된다
  route('POST', '/api/demo/student', (ctx) => {
    const t = needTeacher(ctx);
    if (!isDemo(t.school_id)) throw new HttpError(404, 'NOT_FOUND', '찾을 수 없습니다.');
    // 아직 신청하지 않은 학생을 먼저 고른다(신청부터 해 볼 수 있게)
    const all = db.all('SELECT * FROM school_students WHERE school_id = ? AND code_hash IS NOT NULL ORDER BY grade, class, number', t.school_id);
    const done = new Set(db.all("SELECT st.grade, st.class, st.number FROM applications a JOIN students st ON st.id = a.student_id WHERE a.school_id = ?", t.school_id).map((x) => `${x.grade}-${x.class}-${x.number}`));
    const fresh = all.filter((x) => !done.has(`${x.grade}-${x.class}-${x.number}`));
    const list = fresh.length ? fresh : all;
    if (!list.length) throw bad('체험할 학생이 없습니다. 학교 설정에서 코드를 발급해 주세요.');
    // 학번을 정해 주면 바로 그 학생으로 들어간다(선생님 화면에서 본 학생의 결과를 그대로 확인할 수 있게). 없으면 아직 안 낸 학생 가운데 하나
    const want = ctx.body && ctx.body.grade != null ? { grade: Number(ctx.body.grade), class: Number(ctx.body.class), number: Number(ctx.body.number) } : null;
    const ss = want ? all.find((x) => x.grade === want.grade && x.class === want.class && x.number === want.number) : list[crypto.randomInt(list.length)];
    if (!ss) throw bad('그 학번의 학생이 없습니다. 학년·반·번호를 다시 골라 주세요.');
    const old = cookies(ctx.req).st; // 앞서 체험하던 학생의 접속은 끊는다
    if (old) db.run('DELETE FROM student_sessions WHERE token_hash = ?', sha256(old));
    setCookie(ctx.res, 'st', '', 0);
    openPortal(ctx.res, ss);
    return { url: '/s/' + schoolSlug(t.school_id), student: { grade: ss.grade, class: ss.class, number: ss.number },
      students: all.map((x) => [x.grade, x.class, x.number]) };
  });

  // ───────── HTTP 처리 ─────────
  const SECURITY_HEADERS = {
    'Cache-Control': 'no-store', // 공용 기기에 개인 신청·결과가 캐시로 남지 않게 한다
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()', // 쓰지 않는 기기 기능은 꺼 둔다
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    ...(secureCookie ? { 'Strict-Transport-Security': 'max-age=15552000' } : {}), // HTTPS 로 열었으면 다음부터도 HTTPS 로만
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  };

  function sendJson(res, status, obj) {
    res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  }
  // 화면 파일(HTML·JS·CSS·글꼴)은 메모리에 한 번 읽어 두고(압축본도 함께) 그대로 내준다.
  // 수백 명이 QR 을 같은 순간에 찍어도 매번 디스크를 읽고 압축하지 않게 하는 것. 파일이 바뀌면(수정 시각) 다시 읽는다.
  const fileCache = new Map();
  const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg']);
  function loadFile(full, cb) {
    fs.stat(full, (err, st) => {
      if (err || !st.isFile()) return cb(err || new Error('not a file'));
      const hit = fileCache.get(full);
      if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return cb(null, hit);
      fs.readFile(full, (err2, data) => {
        if (err2) return cb(err2);
        const entry = { mtime: st.mtimeMs, size: st.size, data, etag: '"' + crypto.createHash('sha1').update(data).digest('base64url') + '"',
          gz: COMPRESSIBLE.has(path.extname(full)) && data.length > 1024 ? zlib.gzipSync(data, { level: 9 }) : null };
        fileCache.set(full, entry);
        cb(null, entry);
      });
    });
  }
  function sendFile(res, file, dir = PUBLIC_DIR, extra = {}) {
    loadFile(path.join(dir, file), (err, f) => {
      if (err) return sendJson(res, 404, { error: { code: 'NOT_FOUND', message: '찾을 수 없습니다.' } });
      const req = res.req;
      // 화면 틀(JS·CSS·글꼴)은 개인정보가 없으니 다시 확인 후 캐시를 쓰게 한다(바뀌지 않았으면 304 로 본문 없이)
      const shared = /\.(js|css|svg|woff2)$/.test(file);
      const headers = { ...SECURITY_HEADERS, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', ...(shared ? { 'Cache-Control': 'no-cache', ETag: f.etag } : {}), ...extra };
      if (shared && req && req.headers['if-none-match'] === f.etag) { res.writeHead(304, headers); return res.end(); }
      const gzip = f.gz && req && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
      if (f.gz) headers.Vary = 'Accept-Encoding';
      if (gzip) headers['Content-Encoding'] = 'gzip';
      res.writeHead(200, headers);
      res.end(gzip ? f.gz : f.data);
    });
  }
  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          reject(new HttpError(413, 'TOO_LARGE', '보낸 내용이 너무 큽니다.'));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  async function handle(req, res) {
    try {
      const url = new URL(req.url, 'http://x');
      const p = url.pathname;
      if (req.method === 'GET' && !p.startsWith('/api/')) {
        if (p === '/') { // 주소만 치고 들어오면 교사 화면으로. 학생은 QR 로 바로 신청 화면에 들어온다
          res.writeHead(302, { ...SECURITY_HEADERS, Location: '/teacher' });
          return res.end();
        }
        if (p === '/freesem/enter') {
          // 맞든 틀리든 곧바로 교사 화면으로 넘긴다(주소창에 입장권이 남지 않는다). 틀리면 로그인 화면이 그대로 보인다
          const id = freesemEnter(url.searchParams.get('t'), clientIp(req));
          if (id) setCookie(res, 'tt', newSession('teacher_sessions', 'teacher_id', id, TEACHER_SESSION_MIN), TEACHER_SESSION_MIN * 60);
          res.writeHead(302, { ...SECURITY_HEADERS, Location: '/teacher' });
          return res.end();
        }
        if (p === '/teacher') return sendFile(res, 'teacher.html');
        if (/^\/privacy\/[A-Za-z0-9_-]+$/.test(p)) return sendFile(res, 'privacy.html');
        if (/^\/r\/[A-Za-z0-9_-]+$/.test(p)) return sendFile(res, 'student.html');
        if (/^\/g\/[A-Za-z0-9_-]+$/.test(p)) return sendFile(res, 'group.html');
        if (/^\/try\/[A-Za-z0-9_-]+\/\d$/.test(p)) return sendFile(res, 'group.html'); // 신입생 연습(서버에 저장하지 않는다)
        if (/^\/c\/[A-Za-z0-9_-]+\/\d{1,2}-\d{1,2}\/[A-Za-z0-9_-]+$/.test(p)) return sendFile(res, 'class.html');
        if (/^\/s\/[A-Za-z0-9_-]+$/.test(p)) return sendFile(res, 'portal.html', PUBLIC_DIR, { 'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': SECURITY_HEADERS['Content-Security-Policy'].replace("frame-ancestors 'none'", "frame-ancestors 'self'") });
        // 교사 화면의 학생 화면 미리보기: 자료는 교사 화면이 넣어 준다(서버에 저장하지 않는다). 같은 사이트의 틀 안에서만 열린다.
        if (p === '/preview/student' || p === '/preview/group') {
          return sendFile(res, p === '/preview/group' ? 'group.html' : 'student.html', PUBLIC_DIR, { 'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': SECURITY_HEADERS['Content-Security-Policy'].replace("frame-ancestors 'none'", "frame-ancestors 'self'") });
        }
        const m = p.match(/^\/static\/([a-z0-9-]+\.(?:js|css|svg))$/);
        if (m) return sendFile(res, m[1]);
        // 사용설명서(PDF): 로그인 없이 누구나 내려받는다. 개인정보가 없는 안내 문서(원본: docs/사용설명서)
        if (p === '/guide.pdf') return sendFile(res, 'guide.pdf', PUBLIC_DIR, { 'Content-Type': 'application/pdf', 'Content-Disposition': "attachment; filename=\"jjimkong-guide.pdf\"; filename*=UTF-8''" + encodeURIComponent('찜콩_사용설명서.pdf'), 'Cache-Control': 'no-cache' });
        if (p === '/fonts/pretendard.css') return sendFile(res, 'pretendardvariable-dynamic-subset.css', FONT_DIR, FONT_CACHE);
        if (p === '/fonts/dongle-700.woff2') return sendFile(res, 'dongle-korean-700-normal.woff2', LOGO_FONT_DIR, FONT_CACHE);
        const f = p.match(/^\/fonts\/woff2-dynamic-subset\/(PretendardVariable\.subset\.\d{1,3}\.woff2)$/);
        if (f) return sendFile(res, path.join('woff2-dynamic-subset', f[1]), FONT_DIR, FONT_CACHE);
        throw new HttpError(404, 'NOT_FOUND', '찾을 수 없습니다.');
      }
      let match = null;
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = p.match(r.re);
        if (m) {
          let params;
          try { params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])); } catch { throw bad('주소가 올바르지 않습니다.'); }
          match = { r, params };
          break;
        }
      }
      if (!match) throw new HttpError(404, 'NOT_FOUND', '찾을 수 없습니다.');
      let body = {};
      if (req.method !== 'GET') {
        // 다른 사이트에서 보낸 요청 차단(SameSite 쿠키에 더한 방어)
        const origin = req.headers.origin;
        let originHost = null;
        try { originHost = origin ? new URL(origin).host : null; } catch { originHost = ''; }
        if (origin && originHost !== req.headers.host) throw new HttpError(403, 'BAD_ORIGIN', '허용되지 않은 요청입니다.');
        if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'JSON_ONLY', 'JSON 요청만 받습니다.');
        const raw = await readBody(req);
        try {
          // toString·valueOf 를 덮어쓴 객체는 String() 에서 터지므로(500) 그 키는 버린다
          body = raw ? JSON.parse(raw, (k, v) => (k === 'toString' || k === 'valueOf' ? undefined : v)) : {};
        } catch {
          throw bad('요청 형식이 올바르지 않습니다.');
        }
        if (body === null || typeof body !== 'object' || Array.isArray(body)) throw bad('요청 형식이 올바르지 않습니다.');
      }
      const out = await match.r.handler({ req, res, params: match.params, body, query: url.searchParams });
      if (out && out.raw !== undefined) {
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': out.type, ...(out.headers || {}) });
        return res.end(out.raw);
      }
      sendJson(res, 200, out);
    } catch (e) {
      if (e instanceof HttpError) return sendJson(res, e.status, { error: { code: e.code, message: e.message, ...(e.extra || {}) } });
      console.error('[server error]', e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e);
      // 일반 화면에는 스택 추적이나 내부 값을 보여 주지 않는다.
      sendJson(res, 500, { error: { code: 'INTERNAL', message: '처리 중 문제가 생겼습니다. 저장 여부를 다시 확인해 주세요.' } });
    }
  }

  const server = opts.tls ? https.createServer(opts.tls, handle) : http.createServer(handle);
  return { server, db, purgeOld, close: () => new Promise((r) => server.close(() => { db.close(); r(); })) };
}

module.exports = { createApp };
