'use strict';
/**
 * 교사 비밀번호 초기화(찜콩을 설치한 컴퓨터에서만):  npm run reset-password -- <아이디>
 * 아이디를 모르면 아이디 없이 실행해 계정 목록을 본다:  npm run reset-password
 * 자세한 순서는 README 의 "관리자: 비밀번호 초기화".
 * 복구 코드도 잃어버린 교사를 위해, 서버 컴퓨터에 접근할 수 있는 관리자가 임시 비밀번호를 만든다.
 * 그 교사가 열어 둔 화면은 모두 로그아웃되고, 임시 비밀번호로 들어가 복구 코드를 새로 받아야 한다.
 */
const path = require('node:path');
const crypto = require('node:crypto');
const { openDb } = require('../src/db');

const loginId = process.argv[2];
const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const db = openDb(path.join(dataDir, 'app.db'));
if (!loginId) {
  const rows = db.all('SELECT t.login_id, t.name, s.name AS school FROM teachers t JOIN schools s ON s.id = t.school_id ORDER BY s.name, t.name');
  console.log(rows.length ? '교사 계정 (아이디 · 이름 · 학교)' : '교사 계정이 없습니다.');
  for (const r of rows) console.log(`  ${r.login_id} · ${r.name} · ${r.school}`);
  console.log('\n초기화하려면:  npm run reset-password -- <아이디>');
  db.close();
  process.exit(0);
}
const t = db.get('SELECT * FROM teachers WHERE login_id = ?', loginId);
if (!t) { console.error('그런 아이디가 없습니다: ' + loginId); process.exit(1); }
const ABC = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
const temp = Array.from({ length: 14 }, () => ABC[crypto.randomInt(ABC.length)]).join('');
const salt = crypto.randomBytes(16).toString('hex');
db.tx(() => {
  db.run('UPDATE teachers SET pw_salt = ?, pw_hash = ?, recovery_salt = NULL, recovery_hash = NULL WHERE id = ?', salt, crypto.scryptSync(temp, salt, 64).toString('hex'), t.id);
  db.run('DELETE FROM teacher_sessions WHERE teacher_id = ?', t.id);
  db.run('INSERT INTO audit_log (school_id, round_id, actor, action, detail, at) VALUES (?,?,?,?,?,?)', t.school_id, null, 'admin', 'PASSWORD_RESET', 'teacher:' + t.id, new Date().toISOString());
});
db.close();
console.log('임시 비밀번호: ' + temp);
console.log('이 비밀번호는 선생님께 직접 건네 주세요(메신저·메일에 남기지 않기).');
console.log('선생님은 로그인한 뒤 "개인정보" 창에서 비밀번호를 바꾸고, 모집 목록 위 안내에서 복구 코드를 새로 받습니다.');
