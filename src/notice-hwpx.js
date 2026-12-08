'use strict';
/**
 * 가정통신문 한글 파일(.hwpx). 한컴오피스 한글에서 열어 문구를 고쳐 쓸 수 있다.
 *  - consent: 개인정보 수집·이용 동의 안내 + 자르는 선 아래 회신서
 *  - apply:   학교 공통 QR(그림) + 신청하는 법 + 신청 일정 표
 * 내용은 PDF(sheets-pdf.js)와 같다. zip 은 엑셀 양식과 같은 무압축 묶음(workbook-form.js)을 쓴다.
 */
const QRCode = require('qrcode');
const { esc, W, writer, secPr, pack } = require('../public/hwpx-form');

/** n: buildNotice 와 같은 값(kind, school, no, dept, tel, date, title, privacy, privacyUrl, qrUrl, schedule) → .hwpx (Uint8Array) */
async function buildNoticeHwpx(n) {
  const w = writer();
  const school = n.school || '학교 이름';
  const out = [];
  // 머리: 호수 · 가 정 통 신 · 담당부서 (서울시교육청 가정통신 양식을 본뜸)
  out.push(`<hp:p id="0" paraPrIDRef="1" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${secPr()}<hp:run charPrIDRef="0"><hp:t></hp:t></hp:run></hp:p>`);
  out.push(w.table([[
    { paras: [[n.no ? `제${n.no}호` : '제     호', 2, 1]] },
    { paras: [['가 정 통 신', 4, 1], [`(${school})`, 5, 1]] },
    { paras: [['담당부서', 2, 1], [n.dept || ' ', 0, 1], [n.tel ? `전화 ${n.tel}` : ' ', 0, 1]] },
  ]], [9000, W - 9000 - 12500, 12500], { rowH: 6800, border: 4 }));
  const title = n.title || (n.kind === 'consent' ? '프로그램 신청을 위한 개인정보 수집·이용 동의 안내' : '동아리·스포츠클럽·자유학기 프로그램 신청 안내');
  out.push(w.p(`『${title}』`, 1, 1));
  out.push(w.p('학부모님, 안녕하십니까?', 0, 2));
  if (n.kind === 'consent') {
    const ret = (n.privacy && n.privacy.retention) || '해당 학년도가 끝날 때';
    const alt = (n.privacy && n.privacy.alternative) || '종이 신청서';
    out.push(w.p('본교는 동아리·스포츠클럽·자유학기 등 학교 교육과정 프로그램의 신청과 배정을 학생이 휴대전화로 직접 할 수 있도록 신청 서비스 "찜콩"을 사용하고자 합니다. 「개인정보 보호법」 제15조 및 제22조의2에 따라 아래와 같이 개인정보 수집·이용에 대한 동의를 받고자 하오니, 내용을 읽으신 뒤 동의 여부를 표시하여 담임 선생님께 내 주시기 바랍니다.', 0, 2));
    const rows = [
      ['수집·이용 목적', '프로그램 신청 접수와 본인 확인, 정원에 따른 배정, 배정 결과 안내, 신청 관련 문의 응대'],
      ['수집하는 항목', '학년, 반, 번호, 이름, 신청한 프로그램, 배정 결과 (주민등록번호·연락처·주소·사진은 수집하지 않습니다)'],
      ['보유·이용 기간', `${ret}까지 보유한 뒤 지체 없이 삭제합니다.`],
      ['제3자 제공·위탁', '외부에 제공하거나 처리를 맡기지 않습니다.'],
      ['동의를 거부할 권리', `동의하지 않을 수 있으며, 이 경우 ${alt}로 같은 기간에 신청할 수 있고 배정에서 불이익은 없습니다.`],
    ];
    out.push(w.table(rows.map(([k, v]) => [{ text: k, bold: true, center: true, fill: true }, { text: v }]), [11000, W - 11000], { rowH: 2600 }));
    const off = n.privacy && n.privacy.officer ? ` 개인정보 보호책임자: ${n.privacy.officer}.` : '';
    out.push(w.p(`학생과 학부모님은 언제든지 개인정보의 열람·정정·삭제·처리정지를 요구하거나 동의를 철회할 수 있습니다.${off}${n.privacyUrl ? ` 처리방침: ${n.privacyUrl}` : ''}`, 3, 2));
    out.push(w.p(n.date || '      년      월      일', 0, 1));
    out.push(w.p(`${school}장`, 1, 1));
    out.push(w.p('- - - - - - - - - - - - - - - - - - - - - -  자르는 선  - - - - - - - - - - - - - - - - - - - - - -', 3, 1));
    out.push(w.p('개인정보 수집·이용 동의서', 1, 1));
    out.push(w.table([
      [{ text: '학생', bold: true, center: true, fill: true }, { text: '      학년      반      번   이름:' }],
      [{ text: '수집·이용', bold: true, center: true, fill: true }, { text: '□ 동의합니다          □ 동의하지 않습니다' }],
    ], [11000, W - 11000], { rowH: 2300 }));
    out.push(w.p('※ 만 14세 미만 학생은 법정대리인(보호자)의 동의가 필요합니다.', 3, 0));
    out.push(w.p('      년      월      일', 0, 1));
    out.push(w.p('학생:                    (서명)        보호자:                    (서명)', 0, 1));
    out.push(w.p(`${school}장 귀하`, 2, 1));
  } else {
    out.push(w.p('새 학기를 맞아 동아리·스포츠클럽·자유학기 등 프로그램 신청을 학생이 휴대전화로 직접 하게 되었습니다. 아래 QR 코드 하나로 정해진 날짜와 시간에 그날 열린 신청을 할 수 있습니다. 가정에서도 자녀가 시간에 맞춰 신청할 수 있도록 안내해 주시기 바랍니다.', 0, 2));
    // QR(왼쪽 칸) + 신청하는 법(오른쪽 칸)
    const QR = 11339; // 40mm
    const steps = ['1. QR을 찍고, 오늘 열린 신청을 누릅니다.', (n.codeOnly ? '2. 선생님께 받은 신청코드만 넣고 시작합니다.' : '2. 학년·반·번호와 이름(또는 받은 신청코드)을 넣고 시작합니다.'), '3. 프로그램을 고르고 제출합니다. 마감 전에는 다시 고칠 수 있습니다.', '4. 결과가 나오면 같은 QR로 들어가 배정 결과를 확인합니다.'];
    out.push(w.table([[
      { paras: [['__QR__', 0, 1], ['휴대전화 카메라로 찍으세요', 3, 1]] },
      { top: true, paras: [['신청하는 법', 2, 0], ...steps.map((t) => [t, 0, 0]), [n.qrUrl, 3, 0]] },
    ]], [QR + 2000, W - QR - 2000], { rowH: QR + 2600 }).replace(/<hp:p id="0" paraPrIDRef="1" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>__QR__<\/hp:t><\/hp:run><\/hp:p>/, w.pic('image1', QR, 330)));
    out.push(w.p('신청 일정', 2, 0));
    const list = n.schedule.length ? n.schedule : [{ title: '선생님이 따로 안내합니다', target: '', when: '' }];
    out.push(w.table([
      [{ text: '신청', bold: true, fill: true }, { text: '대상', bold: true, fill: true }, { text: '신청 날짜·시간', bold: true, fill: true }],
      ...list.slice(0, 12).map((x) => [{ text: x.title }, { text: x.target }, { text: x.when }]),
    ], [Math.round(W * 0.42), Math.round(W * 0.18), W - Math.round(W * 0.42) - Math.round(W * 0.18)]));
    out.push(w.p((n.codeOnly ? '※ 개인정보는 학년·반·번호(학번)만 쓰고 이름은 받지 않으며,' : '※ 개인정보는 학년·반·번호·이름만 쓰며,') + ' 신청과 배정에만 사용합니다. 궁금한 점은 신청 화면 아래 "선생님께 문의"로 물어보거나 담당 부서로 연락해 주세요.', 3, 2));
    out.push(w.p(n.date || '      년      월      일', 0, 1));
    out.push(w.p(`${school}장`, 1, 1));
  }
  const qrPng = n.kind === 'apply' ? new Uint8Array(await QRCode.toBuffer(n.qrUrl || ' ', { type: 'png', margin: 2, width: 330, errorCorrectionLevel: 'M' })) : null;
  return pack(out.join(''), n.kind === 'consent' ? '개인정보 수집·이용 동의서' : '신청 안내', qrPng ? [['image1', qrPng]] : []);
}

module.exports = { buildNoticeHwpx };
