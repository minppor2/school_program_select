'use strict';
/**
 * 가정통신문 한글 파일(.hwpx). 한컴오피스 한글에서 열어 문구를 고쳐 쓸 수 있다.
 *  - consent: 개인정보 수집·이용 동의 안내 + 자르는 선 아래 회신서
 *  - apply:   학교 공통 QR(그림) + 신청하는 법 + 신청 일정 표
 * 내용은 PDF(sheets-pdf.js)와 같다. zip 은 엑셀 양식과 같은 무압축 묶음(workbook-form.js)을 쓴다.
 */
const QRCode = require('qrcode');
const WorkbookForm = require('../public/workbook-form');

const NS = 'xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hhs="http://www.hancom.co.kr/hwpml/2011/history" xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf/" xmlns:ooxmlchart="http://www.hancom.co.kr/hwpml/2016/ooxmlchart" xmlns:epub="http://www.idpf.org/2007/ops" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>';
const LANGS = ['HANGUL', 'LATIN', 'HANJA', 'JAPANESE', 'OTHER', 'SYMBOL', 'USER'];
const perLang = (v) => LANGS.map((l) => `${l.toLowerCase()}="${v}"`).join(' ');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// A4 세로, 좌우 여백 20mm (1mm ≈ 283.5)
const PAGE = { width: 59528, height: 84186, left: 5669, right: 5669, top: 4252, bottom: 4252, header: 2835, footer: 2835 };
const W = PAGE.width - PAGE.left - PAGE.right;

// 글자 모양: 0 본문 11 · 1 제목 15 굵게 · 2 본문 굵게 · 3 작은 글 9.5 · 4 "가 정 통 신" 26 굵게 · 5 학교 이름 13 굵게
const CHAR = [[1100], [1500, 1], [1100, 1], [950], [2600, 1], [1300, 1]];
// 문단 모양: 0 왼쪽 · 1 가운데 · 2 양쪽(본문)
const PARA = ['LEFT', 'CENTER', 'JUSTIFY'];

function header() {
  const font = LANGS.map((l) => `<hh:fontface lang="${l}" fontCnt="1"><hh:font id="0" face="맑은 고딕" type="TTF" isEmbedded="0"/></hh:fontface>`).join('');
  const side = (type, width) => ['left', 'right', 'top', 'bottom'].map((s) => `<hh:${s}Border type="${type}" width="${width}" color="#000000"/>`).join('');
  const bf = (id, type, width, fill) => `<hh:borderFill id="${id}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>${side(type, width)}<hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/>${fill ? `<hc:fillBrush><hc:winBrush faceColor="${fill}" hatchColor="#000000" alpha="0"/></hc:fillBrush>` : ''}</hh:borderFill>`;
  const charPr = (id, [height, bold]) => `<hh:charPr id="${id}" height="${height}" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1"><hh:fontRef ${perLang(0)}/><hh:ratio ${perLang(100)}/><hh:spacing ${perLang(0)}/><hh:relSz ${perLang(100)}/><hh:offset ${perLang(0)}/>${bold ? '<hh:bold/>' : ''}<hh:underline type="NONE" shape="SOLID" color="#000000"/><hh:strikeout shape="NONE" color="#000000"/><hh:outline type="NONE"/><hh:shadow type="NONE" color="#B2B2B2" offsetX="10" offsetY="10"/></hh:charPr>`;
  const paraPr = (id, align) => `<hh:paraPr id="${id}" tabPrIDRef="0" condense="0" fontLineHeight="0" snapToGrid="1" suppressLineNumbers="0" checked="0"><hh:align horizontal="${align}" vertical="BASELINE"/><hh:heading type="NONE" idRef="0" level="0"/><hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="KEEP_WORD" widowOrphan="0" keepWithNext="0" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/><hh:autoSpacing eAsianEng="0" eAsianNum="0"/><hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="0" unit="HWPUNIT"/><hc:right value="0" unit="HWPUNIT"/><hc:prev value="0" unit="HWPUNIT"/><hc:next value="0" unit="HWPUNIT"/></hh:margin><hh:lineSpacing type="PERCENT" value="160" unit="HWPUNIT"/><hh:border borderFillIDRef="1" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" connect="0" ignoreMargin="0"/></hh:paraPr>`;
  return `${XML}<hh:head ${NS} version="1.2" secCnt="1"><hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/><hh:refList>` +
    `<hh:fontfaces itemCnt="7">${font}</hh:fontfaces>` +
    // 테두리: 1 없음 · 2 실선 · 3 실선+옅은 바탕 · 4 굵은 실선
    `<hh:borderFills itemCnt="4">${bf(1, 'NONE', '0.1 mm')}${bf(2, 'SOLID', '0.12 mm')}${bf(3, 'SOLID', '0.12 mm', '#EEF3F1')}${bf(4, 'SOLID', '0.4 mm')}</hh:borderFills>` +
    `<hh:charProperties itemCnt="${CHAR.length}">${CHAR.map((c, i) => charPr(i, c)).join('')}</hh:charProperties>` +
    '<hh:tabProperties itemCnt="1"><hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"/></hh:tabProperties>' +
    '<hh:numberings itemCnt="1"><hh:numbering id="1" start="0"><hh:paraHead start="1" level="1" align="LEFT" useInstWidth="1" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="4294967295" checkable="0">^1.</hh:paraHead></hh:numbering></hh:numberings>' +
    `<hh:paraProperties itemCnt="${PARA.length}">${PARA.map((a, i) => paraPr(i, a)).join('')}</hh:paraProperties>` +
    '<hh:styles itemCnt="1"><hh:style id="0" type="PARA" name="바탕글" engName="Normal" paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="0" langID="1042" lockForm="0"/></hh:styles>' +
    '</hh:refList><hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/></hh:compatibleDocument><hh:docOption><hh:linkinfo path="" pageInherit="0" footnoteInherit="0"/></hh:docOption><hh:trackchageConfig flags="56"/></hh:head>';
}

/** 문서 본문을 짓는 도구 */
function writer() {
  let ids = 2000;
  const p = (text, charPr = 0, align = 0, first = '') => `<hp:p id="0" paraPrIDRef="${align}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${first}<hp:run charPrIDRef="${charPr}"><hp:t>${esc(text)}</hp:t></hp:run></hp:p>`;
  /** 표. rows: [[{ text|paras, w, bold, fill, center, span }]]. 각 칸의 글은 여러 문단(paras) 가능 */
  const table = (rows, widths, o = {}) => {
    const id = ids++;
    const H = o.rowH || 1900;
    const cell = (c, r, ci, col) => {
      const paras = c.paras || [[c.text == null ? '' : c.text, c.bold ? 2 : (c.char || 0), c.center ? 1 : 0]];
      const w = widths.slice(col, col + (c.span || 1)).reduce((a, b) => a + b, 0);
      return `<hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="${c.fill ? 3 : (o.border || 2)}">` +
        `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="${c.top ? 'TOP' : 'CENTER'}" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">` +
        paras.map(([t, ch, al]) => p(t, ch, al)).join('') + '</hp:subList>' +
        `<hp:cellAddr colAddr="${col}" rowAddr="${r}"/><hp:cellSpan colSpan="${c.span || 1}" rowSpan="1"/><hp:cellSz width="${w}" height="${c.h || H}"/><hp:cellMargin left="510" right="510" top="283" bottom="283"/></hp:tc>`;
    };
    const total = widths.reduce((a, b) => a + b, 0);
    const body = rows.map((r, ri) => { let col = 0; return '<hp:tr>' + r.map((c) => { const x = cell(c, ri, null, col); col += c.span || 1; return x; }).join('') + '</hp:tr>'; }).join('');
    return `<hp:p id="0" paraPrIDRef="1" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">` +
      `<hp:tbl id="${id}" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="${rows.length}" colCnt="${widths.length}" cellSpacing="0" borderFillIDRef="${o.border || 2}" noAdjust="0">` +
      `<hp:sz width="${total}" widthRelTo="ABSOLUTE" height="${H * rows.length}" heightRelTo="ABSOLUTE" protect="0"/>` +
      '<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="CENTER" vertOffset="0" horzOffset="0"/>' +
      '<hp:outMargin left="0" right="0" top="0" bottom="283"/><hp:inMargin left="510" right="510" top="283" bottom="283"/>' +
      body + '</hp:tbl><hp:t/></hp:run></hp:p>';
  };
  /** 그림(글자처럼 취급). size: 한 변 길이(HWPUNIT), px: 원본 픽셀 */
  const pic = (binId, size, px) => {
    const id = ids++;
    return `<hp:p id="0" paraPrIDRef="1" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">` +
      `<hp:pic id="${id}" zOrder="1" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${id}" reverse="0">` +
      `<hp:offset x="0" y="0"/><hp:orgSz width="${size}" height="${size}"/><hp:curSz width="${size}" height="${size}"/><hp:flip horizontal="0" vertical="0"/>` +
      `<hp:rotationInfo angle="0" centerX="${size / 2}" centerY="${size / 2}" rotateimage="1"/>` +
      '<hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo>' +
      `<hc:img binaryItemIDRef="${binId}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/>` +
      `<hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="${size}" y="0"/><hc:pt2 x="${size}" y="${size}"/><hc:pt3 x="0" y="${size}"/></hp:imgRect>` +
      `<hp:imgClip left="0" right="${size}" top="0" bottom="${size}"/><hp:inMargin left="0" right="0" top="0" bottom="0"/><hp:imgDim dimwidth="${size}" dimheight="${size}"/><hp:effects/>` +
      `<hp:sz width="${size}" widthRelTo="ABSOLUTE" height="${size}" heightRelTo="ABSOLUTE" protect="0"/>` +
      '<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>' +
      '<hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic><hp:t/></hp:run></hp:p>';
  };
  return { p, table, pic };
}

function secPr() {
  const note = (length) => `<hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="${length}" type="SOLID" width="0.12 mm" color="#000000"/>`;
  const border = ['BOTH', 'EVEN', 'ODD'].map((t) => `<hp:pageBorderFill type="${t}" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill>`).join('');
  return '<hp:run charPrIDRef="0"><hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0">' +
    '<hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/><hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/>' +
    '<hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/>' +
    '<hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/>' +
    `<hp:pagePr landscape="WIDELY" width="${PAGE.width}" height="${PAGE.height}" gutterType="LEFT_ONLY"><hp:margin header="${PAGE.header}" footer="${PAGE.footer}" gutter="0" left="${PAGE.left}" right="${PAGE.right}" top="${PAGE.top}" bottom="${PAGE.bottom}"/></hp:pagePr>` +
    `<hp:footNotePr>${note(-1)}<hp:noteSpacing betweenNotes="283" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="EACH_COLUMN" beneathText="0"/></hp:footNotePr>` +
    `<hp:endNotePr>${note(14692344)}<hp:noteSpacing betweenNotes="0" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="END_OF_DOCUMENT" beneathText="0"/></hp:endNotePr>` +
    `${border}</hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl></hp:run>`;
}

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
    const steps = ['1. QR을 찍고, 오늘 열린 신청을 누릅니다.', '2. 학년·반·번호와 이름(또는 받은 신청코드)을 넣고 시작합니다.', '3. 프로그램을 고르고 제출합니다. 마감 전에는 다시 고칠 수 있습니다.', '4. 결과가 나오면 같은 QR로 들어가 배정 결과를 확인합니다.'];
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
    out.push(w.p('※ 개인정보는 학년·반·번호·이름만 쓰며, 신청과 배정에만 사용합니다. 궁금한 점은 신청 화면 아래 "선생님께 문의"로 물어보거나 담당 부서로 연락해 주세요.', 3, 2));
    out.push(w.p(n.date || '      년      월      일', 0, 1));
    out.push(w.p(`${school}장`, 1, 1));
  }
  const section = `${XML}<hs:sec ${NS}>${out.join('')}</hs:sec>`;
  const qrPng = n.kind === 'apply' ? new Uint8Array(await QRCode.toBuffer(n.qrUrl || ' ', { type: 'png', margin: 2, width: 330, errorCorrectionLevel: 'M' })) : null;
  const docTitle = n.kind === 'consent' ? '개인정보 수집·이용 동의서' : '신청 안내';
  const manifest = '<opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/><opf:item id="settings" href="settings.xml" media-type="application/xml"/>' +
    (qrPng ? '<opf:item id="image1" href="BinData/image1.png" media-type="image/png" isEmbeded="1"/>' : '');
  const preview = section.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 1000);
  return WorkbookForm.zipStore([
    ['mimetype', 'application/hwp+zip'],
    ['version.xml', `${XML}<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="0" buildNumber="1" os="1" xmlVersion="1.2" application="Hancom Office Hangul" appVersion="11, 0, 0, 0 WIN32LEWindows_10"/>`],
    ['META-INF/container.xml', `${XML}<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/><ocf:rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/></ocf:rootfiles></ocf:container>`],
    ['META-INF/manifest.xml', `${XML}<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>`],
    ['Contents/content.hpf', `${XML}<opf:package ${NS} version="" unique-identifier="" id=""><opf:metadata><opf:title>${esc(docTitle)}</opf:title><opf:language>ko</opf:language></opf:metadata><opf:manifest>${manifest}</opf:manifest><opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine></opf:package>`],
    ['Contents/header.xml', header()],
    ['Contents/section0.xml', section],
    ['settings.xml', `${XML}<ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/></ha:HWPApplicationSetting>`],
    ...(qrPng ? [['BinData/image1.png', qrPng]] : []),
    ['Preview/PrvText.txt', preview],
  ]);
}

module.exports = { buildNoticeHwpx };
