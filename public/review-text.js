/* 배정 검토·접수 시작 화면의 문구 계산(화면 표시 전용).
   배정 알고리즘과 서버 검증 결과는 바꾸지 않고, 이미 받은 자료로 "무엇이 일어났는지"를 사실대로 읽어 준다.
   브라우저(교사 화면)와 Node(테스트) 양쪽에서 같은 코드를 쓴다. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ReviewText = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  /** 서버 검증 항목의 화면 이름: 「규칙을 어긴 곳이 없다」는 뜻이 드러나게(공정함·만족도를 뜻하지 않는다) */
  const RULE_LABELS = {
    ALL_ASSIGNED_ONCE: '빠짐·중복 없음',
    TARGETS_MET: '배정 인원대로',
    WITHIN_CAPACITY: '정원 넘지 않음',
    RESTRICTIONS_RESPECTED: '참여 제한 지킴',
    STAGE_CONSISTENT: '지망 기록과 일치',
    NO_OVERLAP: '같은 영역 겹침 없음',
  };
  const ruleLabel = (c) => RULE_LABELS[c.name] || c.label;

  const UNSUBMITTED_PREFIX = '미제출'; // 서버가 미제출 학생을 배정에 넣을 때 신청 기록에 남기는 표시의 첫머리

  /**
   * 배정 결과 요약. students: 교사 화면의 학생 목록({ app, result })
   * - unsubmitted: 신청하지 않아 남은 자리에 무작위로 들어간 학생
   * - noPref: 학생이 직접 「희망 없음」을 낸 학생
   * - applied: 지망을 낸 학생(반영률의 분모)
   */
  function allocationStats(students, { fcfs = false, maxPrefs = 3 } = {}) {
    let unsubmitted = 0, noPref = 0, applied = 0, first = 0, within = 0, placed = 0;
    const top = Math.max(1, Math.min(3, Number(maxPrefs) || 3));
    for (const s of students || []) {
      if (s.result) placed++;
      const a = s.app;
      if (!a || String(a.note || '').startsWith(UNSUBMITTED_PREFIX)) { unsubmitted++; continue; }
      if (a.kind !== 'SUBMITTED') { noPref++; continue; }
      applied++;
      const st = s.result && s.result.stage;
      if (st === '1') first++;
      if (st && st !== 'R' && Number(st) <= top) within++;
    }
    const pct = (k) => (applied ? Math.round((k / applied) * 100) : null);
    return { total: (students || []).length, placed, unsubmitted, noPref, applied, first, within, top, fcfs: !!fcfs, firstRate: pct(first), withinRate: pct(within) };
  }

  /** 요약 한 줄에 붙는 상태: 규칙 위반 > 미신청 주의 > 확인 필요 없음 */
  function reviewState(stats, badCount) {
    if (badCount > 0) return { level: 'bad', text: `확인 필요 ${badCount}건` };
    if (stats.unsubmitted > 0) return { level: 'warn', text: `주의 · 미신청 ${stats.unsubmitted}명` };
    return { level: 'ok', text: '확인 필요 없음' };
  }

  /** 반영률 줄: 「신청 N명 · 미신청 N명 · 1지망 반영 N% · 3지망 이내 N%」 */
  function statsLine(stats) {
    const rate = (r, k) => (r === null ? '—' : `${r}% (${k}명)`);
    const parts = [`신청 ${stats.applied}명`];
    if (stats.noPref) parts.push(`희망 없음 ${stats.noPref}명`);
    parts.push(`미신청 ${stats.unsubmitted}명`);
    if (stats.fcfs) parts.push(`자리 잡음 ${rate(stats.firstRate, stats.first)}`);
    else {
      parts.push(`1지망 반영 ${rate(stats.firstRate, stats.first)}`);
      if (stats.top > 1) parts.push(`${stats.top}지망 이내 ${rate(stats.withinRate, stats.within)}`);
    }
    return parts.join(' · ');
  }

  /** 미신청이 있을 때의 주의 문장 */
  const unsubmittedNote = (stats) => (stats.unsubmitted > 0 ? `미신청 ${stats.unsubmitted}명은 남은 자리에 무작위 배정됐어요` : '');

  /** 규칙 확인 제목: 4개 항목이 「규칙 위반이 없다」는 뜻임을 드러낸다 */
  const rulesTitle = (checks) => {
    const bad = (checks || []).filter((c) => !c.ok).length;
    return bad ? `규칙 확인 · 위반 ${bad}건` : '규칙 확인 · 위반 없음';
  };

  /**
   * 정원 합계 ≠ 학생 수일 때, 서버가 학생 수에 맞춘 배정 인원(fit)과 적어 둔 정원을 비교해 바뀌는 프로그램을 고른다.
   * programs: [{ id, name, target }], fit: [{ id, target }] (서버 fitTargets 결과, 맞출 수 없으면 null)
   */
  function fitChanges(programs, fit) {
    if (!Array.isArray(fit)) return [];
    const of = new Map(fit.map((f) => [f.id, f.target]));
    return (programs || []).filter((p) => of.has(p.id) && of.get(p.id) !== p.target).map((p) => ({ name: p.name, from: p.target, to: of.get(p.id) }));
  }

  /** 접수 시작 전 주의 창 문구(실제 동작대로). 첫 줄은 창 제목 */
  function fitWarning(sum, n, changes) {
    const lines = [`정원 합계(${sum}명)와 학생 수(${n}명)가 다릅니다`];
    if (sum > n) lines.push(`자리가 ${sum - n}명분 남습니다. 이대로 시작하면 정원이 큰 프로그램부터 자리를 줄여 학생 수에 맞춥니다.`);
    else lines.push(`${n - sum}명분이 모자랍니다. 이대로 시작하면 「최대 정원」을 적은 프로그램 가운데 인원이 적은 곳부터 늘려 학생 수에 맞춥니다.`);
    if (changes && changes.length) {
      const shown = changes.slice(0, 6).map((c) => `· ${c.name} ${c.from}명 → ${c.to}명`);
      lines.push(`${sum > n ? '줄어드는' : '늘어나는'} 프로그램`, ...shown);
      if (changes.length > 6) lines.push(`· 그 밖에 ${changes.length - 6}개`);
    }
    lines.push('정원을 학생 수와 같게 고치면 적어 둔 그대로 배정합니다.');
    return lines.join('\n');
  }

  /** 「준비 확인」의 정원 줄: 같으면 ok, 다르면 주의(남음) 또는 모자람 */
  function readyFitLine(sum, n, fcfs) {
    if (fcfs) return sum >= n ? { level: 'ok', text: `정원 합계 ${sum} ≥ 학생 ${n}` } : { level: 'no', text: `정원 합계 ${sum} < 학생 ${n}` };
    if (sum === n) return { level: 'ok', text: `정원 합계 ${sum} = 학생 ${n}` };
    if (sum > n) return { level: 'warn', text: `정원 합계 ${sum} ≠ 학생 ${n} · ${sum - n}자리 줄여 배정` };
    return { level: 'warn', text: `정원 합계 ${sum} ≠ 학생 ${n} · ${n - sum}명 모자람` };
  }

  return { RULE_LABELS, ruleLabel, allocationStats, reviewState, statsLine, unsubmittedNote, rulesTitle, fitChanges, fitWarning, readyFitLine };
});
