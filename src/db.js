'use strict';
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS schools (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS teachers (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  login_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  pw_salt TEXT NOT NULL,
  pw_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS teacher_sessions (
  token_hash TEXT PRIMARY KEY,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id),
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rounds (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  slug TEXT NOT NULL UNIQUE,
  year INTEGER NOT NULL,
  title TEXT NOT NULL,
  contact TEXT NOT NULL DEFAULT '',
  deadline_at TEXT,
  allow_no_pref INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PREP' CHECK (status IN ('PREP','OPEN','CLOSED','REVIEW','PUBLISHED')),
  lottery_seed TEXT,
  active_run_id INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS students (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL,
  round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  grade INTEGER NOT NULL,
  class INTEGER NOT NULL,
  number INTEGER NOT NULL,
  name TEXT NOT NULL,
  code_hash TEXT,
  code_version INTEGER NOT NULL DEFAULT 0,
  UNIQUE (round_id, grade, class, number)
);
CREATE TABLE IF NOT EXISTS student_sessions (
  token_hash TEXT PRIMARY KEY,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS programs (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL,
  round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  place TEXT NOT NULL DEFAULT '',
  target INTEGER NOT NULL CHECK (target >= 1),
  max_capacity INTEGER,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS restrictions (
  round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  program_id INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  PRIMARY KEY (round_id, student_id, program_id)
);
-- 학생 1명 × 모집 1개에 유효 신청 1건 (DB 에서도 강제)
CREATE TABLE IF NOT EXISTS applications (
  school_id INTEGER NOT NULL,
  round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('SUBMITTED','NO_PREFERENCE_CONFIRMED')),
  prefs TEXT NOT NULL,
  version INTEGER NOT NULL,
  accepted_at TEXT NOT NULL,
  entered_by TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  receipt TEXT NOT NULL,
  PRIMARY KEY (school_id, round_id, student_id)
);
-- 제출 이력(덮어쓰지 않음) + 요청 식별자(멱등 처리)
CREATE TABLE IF NOT EXISTS application_versions (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL,
  round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  prefs TEXT NOT NULL,
  accepted_at TEXT NOT NULL,
  entered_by TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  receipt TEXT NOT NULL,
  request_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  UNIQUE (round_id, student_id, request_id),
  UNIQUE (round_id, student_id, version)
);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL,
  round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  algorithm TEXT NOT NULL,
  seed TEXT NOT NULL,
  snapshot_hash TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  verification TEXT NOT NULL,
  created_by INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  published_at TEXT
);
-- 모집마다 검증된 배정 실행은 하나만 (중복 실행·재추첨 차단)
CREATE UNIQUE INDEX IF NOT EXISTS runs_one_per_round ON runs(round_id) WHERE status = 'VERIFIED';
CREATE TABLE IF NOT EXISTS results (
  run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL,
  program_id INTEGER NOT NULL,
  stage TEXT NOT NULL,
  trail TEXT NOT NULL,
  PRIMARY KEY (run_id, student_id)
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  school_id INTEGER,
  round_id INTEGER,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS students_round ON students(round_id);
CREATE INDEX IF NOT EXISTS programs_round ON programs(round_id);
`;

function openDb(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  // 이미 만들어진 DB 에 뒤늦게 생긴 칸을 더한다(기존 데이터 보존).
  const addColumn = (table, column, definition) => {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };
  addColumn('rounds', 'auth_mode', "TEXT NOT NULL DEFAULT 'CODE'"); // CODE 개인 신청코드 · NAME 학번+이름 · PIN 학번+이름+입장 번호
  addColumn('rounds', 'device_lock', 'INTEGER NOT NULL DEFAULT 0'); // 첫 접속 기기 고정
  addColumn('rounds', 'entry_pin', 'TEXT'); // 모집 공통 입장 번호(교사가 칠판에 적는 값이라 그대로 보관)
  addColumn('rounds', 'open_at', 'TEXT'); // 접수 시작 예약 시각(없으면 '접수 시작'을 누른 즉시)
  addColumn('rounds', 'view_until', 'TEXT'); // 학생이 결과를 볼 수 있는 마지막 시각(없으면 기한 없음)
  addColumn('rounds', 'notice', "TEXT NOT NULL DEFAULT ''"); // 학생이 입장하기 전에 보는 안내문
  addColumn('rounds', 'avoid', "TEXT NOT NULL DEFAULT '[]'"); // 겹치지 않게 할 모집 번호들(그 모집에서 배정받은 같은 이름의 프로그램은 빠진다)
  addColumn('rounds', 'group_key', 'TEXT'); // 자유학기 묶음(시간대마다 모집 하나)
  addColumn('rounds', 'group_title', "TEXT NOT NULL DEFAULT ''");
  addColumn('rounds', 'group_sort', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('rounds', 'slot_label', "TEXT NOT NULL DEFAULT ''"); // 예: 1기 주제선택 A
  addColumn('rounds', 'slot_area', "TEXT NOT NULL DEFAULT ''"); // 주제선택 · 진로탐색(같은 영역끼리 겹치지 않게)
  addColumn('rounds', 'group_mode', "TEXT NOT NULL DEFAULT ''"); // FCFS: 선착순으로 자리를 잡고, 못 잡은 시간대는 마감 뒤 무작위
  // 선착순으로 바꾸기 전에 만든 자유학기 묶음: 아직 준비 단계이고 받은 신청이 없으면 선착순 묶음으로 옮긴다(접수를 시작한 묶음은 그대로 둔다)
  for (const g of db.prepare("SELECT group_key FROM rounds WHERE group_key IS NOT NULL AND group_mode = '' GROUP BY group_key HAVING SUM(status != 'PREP') = 0").all()) {
    if (db.prepare('SELECT COUNT(*) AS n FROM applications WHERE round_id IN (SELECT id FROM rounds WHERE group_key = ?)').get(g.group_key).n) continue;
    db.prepare("UPDATE rounds SET group_mode = 'FCFS', avoid = '[]', slot_area = CASE WHEN slot_label LIKE '%진로탐색%' THEN '진로탐색' ELSE '주제선택' END WHERE group_key = ?").run(g.group_key);
  }
  // 자유학기 묶음: 반 나누기·명부·수업 표·설정을 한곳에 두고, 여기서 시간대(모집)를 자동으로 만든다
  db.exec("CREATE TABLE IF NOT EXISTS groups (key TEXT PRIMARY KEY, school_id INTEGER NOT NULL, title TEXT NOT NULL, year INTEGER NOT NULL, terms INTEGER NOT NULL DEFAULT 2, config TEXT NOT NULL DEFAULT '{}', roster TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL)");
  // 학생이 남긴 문의. 모집이나 학생이 지워져도 남도록 학번·이름·모집 이름을 글자로 함께 적어 둔다
  db.exec('CREATE TABLE IF NOT EXISTS inquiries (id INTEGER PRIMARY KEY, school_id INTEGER NOT NULL, round_id INTEGER, round_title TEXT NOT NULL, who TEXT NOT NULL, student_key TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL, read_at TEXT)');
  addColumn('rounds', 'slot_key', 'TEXT'); // 기|영역|반|요일교시
  addColumn('rounds', 'grade', 'INTEGER NOT NULL DEFAULT 0'); // 대상 학년(0 = 전교생)
  addColumn('groups', 'grade', 'INTEGER NOT NULL DEFAULT 0');
  // 학교 공통 명단: 학기 초에 한 번 넣고, 모집마다 대상 학생만 골라 쓴다
  db.exec('CREATE TABLE IF NOT EXISTS school_students (id INTEGER PRIMARY KEY, school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE, grade INTEGER NOT NULL, class INTEGER NOT NULL, number INTEGER NOT NULL, name TEXT NOT NULL, UNIQUE (school_id, grade, class, number))');
  // 미리 배정: 담당 교사가 정해 둔 학생은 그 프로그램에만 들어간다(다른 프로그램은 고를 수 없게 막아 배정 계산이 지키게 한다)
  db.exec('CREATE TABLE IF NOT EXISTS preassign (round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE, student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE, program_id INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE, PRIMARY KEY (round_id, student_id))');
  // 개인정보 수집·이용 동의 기록(학교 단위, 학번 기준). kind: SELF 학생 본인 온라인 동의 · PAPER 보호자 종이 동의서를 교사가 확인
  db.exec("CREATE TABLE IF NOT EXISTS consents (school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE, grade INTEGER NOT NULL, class INTEGER NOT NULL, number INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('SELF','PAPER')), agreed INTEGER NOT NULL, at TEXT NOT NULL, by TEXT NOT NULL, PRIMARY KEY (school_id, grade, class, number))");
  // 학교 공통 화면에 신청코드만으로 들어온 학생의 접속(모집 목록·결과를 보고, 모집마다 다시 로그인하지 않게 한다)
  db.exec('CREATE TABLE IF NOT EXISTS portal_sessions (token_hash TEXT PRIMARY KEY, school_student_id INTEGER NOT NULL REFERENCES school_students(id) ON DELETE CASCADE, expires_at TEXT NOT NULL)');
  // 자유학기 운영지원시스템 연동: 학교마다 주소와 연동 키(암호화해 보관), 묶음마다 마지막 전송 결과
  db.exec('CREATE TABLE IF NOT EXISTS freesem_links (school_id INTEGER PRIMARY KEY REFERENCES schools(id) ON DELETE CASCADE, url TEXT NOT NULL, key_enc TEXT NOT NULL, updated_at TEXT NOT NULL)');
  db.exec("CREATE TABLE IF NOT EXISTS freesem_sends (group_key TEXT PRIMARY KEY, school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE, at TEXT NOT NULL, ok INTEGER NOT NULL, text TEXT NOT NULL, failed TEXT NOT NULL DEFAULT '[]', auto INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL DEFAULT 0)");
  // 자유학기 사이트에서 넘어오기: 한 번 쓴 입장권 번호(만료 때까지만 기억), 그렇게 들어온 선생님의 자유학기 사이트 번호
  db.exec('CREATE TABLE IF NOT EXISTS freesem_tickets (n TEXT PRIMARY KEY, exp INTEGER NOT NULL)');
  addColumn('teachers', 'fs_sid', 'INTEGER'); // 값이 있으면 자유학기 사이트로만 들어오는 계정(비밀번호 로그인 없음)
  addColumn('schools', 'demo_at', 'TEXT'); // 체험 학교를 만든 때(가상 자료만 든 학교. 몇 시간 뒤 통째로 지운다)
  addColumn('schools', 'consent_on', 'INTEGER NOT NULL DEFAULT 0'); // 학생이 처음 들어올 때 동의 확인
  addColumn('schools', 'self_grade', 'INTEGER NOT NULL DEFAULT 3'); // 이 학년 이상은 학생 본인 온라인 동의(만 14세 이상), 그 아래는 보호자 종이 동의(0 이면 모두 종이)
  addColumn('schools', 'record_names', 'INTEGER NOT NULL DEFAULT 1'); // 생활기록부 기재요령: 프로그램 이름의 영문 검사(학업성적관리위원회 심의를 거쳤으면 끌 수 있다)
  addColumn('schools', 'privacy', "TEXT NOT NULL DEFAULT '{}'"); // 개인정보 처리방침에 넣을 학교별 내용(보호책임자·보유 기간 등)
  addColumn('school_students', 'trial', 'INTEGER NOT NULL DEFAULT 0'); // 연수·체험용 가짜 학번(6학년). 실제 학생이 아니다
  addColumn('school_students', 'claimed_at', 'TEXT'); // 체험 번호를 학생 화면에서 받아 간 때(한 번만 나간다)
  addColumn('schools', 'trial_claim', 'INTEGER NOT NULL DEFAULT 0'); // 학생 화면에 「내 체험 번호 바로 받기」를 보인다
  addColumn('rounds', 'classroom', 'INTEGER NOT NULL DEFAULT 0'); // 교실 모드: 같은 와이파이에서 스스로 들어오는 학생 상한 15 → 500
  addColumn('schools', 'slug', 'TEXT'); // 학교 공통 학생 주소(/s/…): 접수 중·결과 발표 모집을 한곳에서 고른다
  addColumn('rounds', 'fcfs_ranked', 'INTEGER NOT NULL DEFAULT 0'); // 선착순 · 1~3지망: 적어 내는 순간 자리가 있는 지망으로 바로 신청
  addColumn('rounds', 'slot_term', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('programs', 'dup_key', "TEXT NOT NULL DEFAULT ''"); // 중복 불가 묶음: 같은 말을 적은 프로그램끼리는 한 학생이 함께 듣지 못한다
  addColumn('rounds', 'slot_col', "TEXT NOT NULL DEFAULT ''"); // 전체 배정표의 칸 이름(예: 1기 주제선택 1)
  // 예전 방식으로 만들어 두고 아직 아무것도 넣지 않은 묶음은 새 방식의 빈 묶음으로 옮긴다
  for (const g of db.prepare("SELECT group_key, MIN(school_id) AS school_id, MIN(group_title) AS title, MIN(year) AS year FROM rounds WHERE group_mode = 'FCFS' AND group_key NOT LIKE 'solo-%' AND group_key NOT IN (SELECT key FROM groups) GROUP BY group_key HAVING SUM(status != 'PREP') = 0").all()) {
    const inside = '(SELECT id FROM rounds WHERE group_key = ?)';
    const busy = db.prepare(`SELECT (SELECT COUNT(*) FROM students WHERE round_id IN ${inside}) + (SELECT COUNT(*) FROM programs WHERE round_id IN ${inside}) AS n`).get(g.group_key, g.group_key).n;
    if (busy) continue;
    const labels = db.prepare('SELECT slot_label FROM rounds WHERE group_key = ?').all(g.group_key).map((r) => parseInt(r.slot_label, 10) || 1);
    db.prepare("INSERT INTO groups (key, school_id, title, year, terms, created_at) VALUES (?,?,?,?,?,?)").run(g.group_key, g.school_id, g.title, g.year, Math.max(1, ...labels), new Date().toISOString());
    db.prepare('DELETE FROM rounds WHERE group_key = ?').run(g.group_key);
  }
  addColumn('students', 'device_hash', 'TEXT'); // 처음 접속한 기기
  addColumn('teachers', 'recovery_salt', 'TEXT'); // 비밀번호 복구 코드(원문은 저장하지 않는다)
  addColumn('teachers', 'recovery_hash', 'TEXT');
  addColumn('students', 'blocked_at', 'TEXT'); // 다른 기기에서 접속하려다 막힌 마지막 시각
  // 여러 선생님: 학교를 만든 선생님은 관리자(ADMIN), 초대 코드로 들어온 선생님은 MEMBER. 선생님은 자기 모집만 본다
  addColumn('teachers', 'role', "TEXT NOT NULL DEFAULT 'ADMIN'");
  addColumn('rounds', 'owner_id', 'INTEGER');
  addColumn('teachers', 'dept', "TEXT NOT NULL DEFAULT ''"); // 부서(관리자가 정한다). 같은 부서 선생님은 서로의 모집을 함께 보고 관리한다
  addColumn('groups', 'owner_id', 'INTEGER');
  addColumn('inquiries', 'teacher_id', 'INTEGER'); // 미리보기에서 보낸 시험 문의의 주인
  addColumn('schools', 'invite_hash', 'TEXT'); // 학교 초대 코드(원문은 저장하지 않는다)
  addColumn('schools', 'invite_at', 'TEXT');
  addColumn('school_students', 'code_hash', 'TEXT'); // 학교 공통 학생 코드(원문은 저장하지 않는다). 모집이 달라도 같은 코드를 쓴다
  addColumn('school_students', 'code_version', 'INTEGER NOT NULL DEFAULT 0');
  // 코드로 바로 찾는 열쇠(서버 비밀값으로 만든 HMAC, 원문 아님). 없으면 학교 학생 전체와 하나씩 견줘야 해서 동시 입장이 느려진다
  addColumn('school_students', 'code_key', 'TEXT');
  addColumn('school_students', 'code_sealed', 'TEXT'); // 학교 공통 코드의 암호문(AES-256-GCM, 서버 비밀값으로 만든 열쇠). 관리자가 학번별로 다시 열람할 때만 푼다
  db.exec('CREATE INDEX IF NOT EXISTS school_students_code_key ON school_students(school_id, code_key)');
  addColumn('rounds', 'max_prefs', 'INTEGER'); // 1 = 1지망만(단일 추첨) · 비어 있으면 1~3지망
  addColumn('rounds', 'min_prefs', 'INTEGER'); // 꼭 골라야 하는 지망 수(2 = 2지망까지 필수, 3 = 3지망까지 필수) · 비어 있으면 1지망만 필수
  addColumn('applications', 'wish', "TEXT NOT NULL DEFAULT ''"); // 선착순 · 1~3지망: 학생이 적어 낸 지망 순서(자리를 잡은 곳은 prefs)
  addColumn('rounds', 'auto_delete_days', 'INTEGER'); // 자동 삭제 날수(7·14·30·60·90·180). 비어 있으면 서버 기본
  addColumn('rounds', 'auto_delete', 'INTEGER'); // 결과 발표 뒤 자동 삭제: 1 켬 · 0 끔 · 비어 있으면 서버 기본값(AUTO_DELETE_DAYS 가 있으면 켬)
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS schools_invite ON schools(invite_hash) WHERE invite_hash IS NOT NULL');
  // 학교 학생 주소(/s/…)는 학교마다 하나뿐. 예전 자료에 겹침이 있으면 서버는 그대로 켜고 알리기만 한다
  try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS schools_slug ON schools(slug) WHERE slug IS NOT NULL'); } catch (e) { console.error('[주의] 학교 학생 주소가 겹치는 학교가 있습니다:', e.message); }
  // 주인이 없는 예전 모집·묶음은 그 학교를 처음 만든 선생님 것으로 둔다
  db.exec('UPDATE rounds SET owner_id = (SELECT MIN(id) FROM teachers WHERE teachers.school_id = rounds.school_id) WHERE owner_id IS NULL');
  db.exec('UPDATE groups SET owner_id = (SELECT MIN(id) FROM teachers WHERE teachers.school_id = groups.school_id) WHERE owner_id IS NULL');
  const cache = new Map();
  const stmt = (sql) => {
    let s = cache.get(sql);
    if (!s) {
      s = db.prepare(sql);
      cache.set(sql, s);
    }
    return s;
  };
  let inTx = false;
  return {
    raw: db,
    get: (sql, ...p) => stmt(sql).get(...p),
    all: (sql, ...p) => stmt(sql).all(...p),
    run: (sql, ...p) => stmt(sql).run(...p),
    /** 동기 트랜잭션. 예외가 나면 전부 되돌린다. */
    tx(fn) {
      if (inTx) return fn(); // 이미 트랜잭션 안이면 바깥 것에 묻어간다(예외가 나면 바깥이 전부 되돌린다)
      db.exec('BEGIN IMMEDIATE');
      inTx = true;
      try {
        const r = fn();
        db.exec('COMMIT');
        return r;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      } finally { inTx = false; }
    },
    close: () => db.close(),
  };
}

module.exports = { openDb };
