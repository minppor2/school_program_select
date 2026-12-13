/* 한글 파일(.hwpx) 만들기: 문서 뼈대(글자·문단·표·쪽 모양)와 출석부.
   가정통신문(src/notice-hwpx.js)과 출석부가 같은 뼈대를 쓴다.
   출석부는 교사 브라우저에서 만든다(이름은 내 컴퓨터의 대조표에서만 오고 서버로 가지 않는다). 외부 라이브러리 없음. */
(function (root, factory) {
  const WorkbookForm = typeof module === 'object' && module.exports ? require('./workbook-form') : root.WorkbookForm;
  const api = factory(WorkbookForm);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HwpxForm = api;
})(typeof self !== 'undefined' ? self : globalThis, function (WorkbookForm) {
  'use strict';

  const NS = 'xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hhs="http://www.hancom.co.kr/hwpml/2011/history" xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf/" xmlns:ooxmlchart="http://www.hancom.co.kr/hwpml/2016/ooxmlchart" xmlns:epub="http://www.idpf.org/2007/ops" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"';
  const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>';
  const LANGS = ['HANGUL', 'LATIN', 'HANJA', 'JAPANESE', 'OTHER', 'SYMBOL', 'USER'];
  const perLang = (v) => LANGS.map((l) => `${l.toLowerCase()}="${v}"`).join(' ');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // A4 세로, 좌우 여백 20mm (1mm ≈ 283.5)
  const PAGE = { width: 59528, height: 84186, left: 5669, right: 5669, top: 4252, bottom: 4252, header: 2835, footer: 2835 };
  const W = PAGE.width - PAGE.left - PAGE.right;

  // 글자 모양: 0 본문 11 · 1 제목 15 굵게 · 2 본문 굵게 · 3 작은 글 9.5 · 4 "가 정 통 신" 26 굵게 · 5 학교 이름 13 굵게
  // 6 출석부 칸 9 · 7 출석부 줄머리 9 굵게
  const CHAR = [[1100], [1500, 1], [1100, 1], [950], [2600, 1], [1300, 1], [900], [900, 1]];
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
    const p = (text, charPr = 0, align = 0, first = '', pageBreak = 0) => `<hp:p id="0" paraPrIDRef="${align}" styleIDRef="0" pageBreak="${pageBreak}" columnBreak="0" merged="0">${first}<hp:run charPrIDRef="${charPr}"><hp:t>${esc(text)}</hp:t></hp:run></hp:p>`;
    /** 표. rows: [[{ text|paras, w, bold, fill, center, span }]]. 각 칸의 글은 여러 문단(paras) 가능 */
    const table = (rows, widths, o = {}) => {
      const id = ids++;
      const H = o.rowH || 1900;
      const [padX, padY] = o.pad || [510, 283];
      const cell = (c, r, ci, col) => {
        const paras = c.paras || [[c.text == null ? '' : c.text, c.bold ? 2 : (c.char || 0), c.center ? 1 : 0]];
        const w = widths.slice(col, col + (c.span || 1)).reduce((a, b) => a + b, 0);
        return `<hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="${c.fill ? 3 : (o.border || 2)}">` +
          `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="${c.top ? 'TOP' : 'CENTER'}" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">` +
          paras.map(([t, ch, al]) => p(t, ch, al)).join('') + '</hp:subList>' +
          `<hp:cellAddr colAddr="${col}" rowAddr="${r}"/><hp:cellSpan colSpan="${c.span || 1}" rowSpan="1"/><hp:cellSz width="${w}" height="${c.h || H}"/><hp:cellMargin left="${padX}" right="${padX}" top="${padY}" bottom="${padY}"/></hp:tc>`;
      };
      const total = widths.reduce((a, b) => a + b, 0);
      const body = rows.map((r, ri) => { let col = 0; return '<hp:tr>' + r.map((c) => { const x = cell(c, ri, null, col); col += c.span || 1; return x; }).join('') + '</hp:tr>'; }).join('');
      return `<hp:p id="0" paraPrIDRef="1" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">` +
        `<hp:tbl id="${id}" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="${rows.length}" colCnt="${widths.length}" cellSpacing="0" borderFillIDRef="${o.border || 2}" noAdjust="0">` +
        `<hp:sz width="${total}" widthRelTo="ABSOLUTE" height="${H * rows.length}" heightRelTo="ABSOLUTE" protect="0"/>` +
        '<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="CENTER" vertOffset="0" horzOffset="0"/>' +
        `<hp:outMargin left="0" right="0" top="0" bottom="283"/><hp:inMargin left="${padX}" right="${padX}" top="${padY}" bottom="${padY}"/>` +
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

  /** 본문(section)과 그림을 한글 파일 묶음으로. images: [[이름(image1), png(Uint8Array)]] */
  function pack(body, docTitle, images) {
    const section = `${XML}<hs:sec ${NS}>${body}</hs:sec>`;
    const pics = images || [];
    const manifest = '<opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/><opf:item id="settings" href="settings.xml" media-type="application/xml"/>' +
      pics.map(([id]) => `<opf:item id="${id}" href="BinData/${id}.png" media-type="image/png" isEmbeded="1"/>`).join('');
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
      ...pics.map(([id, png]) => [`BinData/${id}.png`, png]),
      ['Preview/PrvText.txt', preview],
    ]);
  }

  /**
   * 출석부의 쪽들: 프로그램마다, 시수가 많으면 PER 칸씩 나눠 여러 쪽으로.
   * m: { title, teacher, sessions, dates:[...], blankRows, groups:[{ name, place, students:[{ no, name }] }] }
   * → [{ name, sub, head:[...], rows:[[...]] }] (엑셀·한글·인쇄가 같은 내용을 쓴다)
   */
  const PER = 20;
  /** 출석부 날짜 머리: 「12/23」을 「12/」과 「23」 두 줄로(좁은 칸에서 숫자 가운데가 끊기지 않게). 날짜 꼴이 아니면 한 줄 그대로 */
  function dateLines(t) {
    const m = /^\s*(\d{1,2})\s*[/.]\s*(\d{1,2})\s*$/.exec(String(t || ''));
    return m ? [`${m[1]}/`, m[2]] : [String(t || ''), ''];
  }
  function attendancePages(m) {
    const n = Math.min(80, Math.max(1, Number(m.sessions) || 17));
    const dates = (m.dates || []).map((x) => String(x || '').trim());
    const pages = [];
    for (const g of m.groups || []) {
      for (let from = 0; from < n; from += PER) {
        const cols = Array.from({ length: Math.min(PER, n - from) }, (_, i) => dates[from + i] || '');
        const part = n > PER ? ` (${from + 1}~${from + cols.length}회)` : '';
        const rows = g.students.map((s, i) => [String(i + 1), s.no, s.name || '', ...cols.map(() => ''), '']);
        for (let i = 0; i < (m.blankRows || 0); i++) rows.push([String(g.students.length + i + 1), '', '', ...cols.map(() => ''), '']);
        pages.push({ group: g.name, name: `${g.name} 출석부${part}`, sub: [m.title, g.place, `${g.students.length}명`, `지도교사: ${m.teacher || ''}`].filter(Boolean).join(' · '), head: ['연번', '학번', '이름', ...cols, '비고'], rows });
      }
    }
    return pages;
  }

  /** 출석부 한글 파일(.hwpx): 한 쪽에 한 프로그램. 한글에서 열어 고쳐 쓴다 */
  function buildAttendanceHwpx(m) {
    const w = writer();
    const out = [];
    attendancePages(m).forEach((pg, pi) => {
      const first = pi === 0 ? secPr() : '';
      out.push(w.p(pg.name, 1, 1, first, pi === 0 ? 0 : 1));
      out.push(w.p(pg.sub, 3, 0));
      const k = pg.head.length - 4; // 날짜 칸 수
      const fixed = [2100, 4700, 6200], note = 2800; // 연번·비고는 조금 좁혀 날짜 칸에 나눠 준다
      const each = Math.floor((W - fixed[0] - fixed[1] - fixed[2] - note) / k);
      const widths = [...fixed, ...Array.from({ length: k }, () => each), W - fixed[0] - fixed[1] - fixed[2] - each * k];
      out.push(w.table([
        // 머리줄은 모두 두 줄 높이로 맞춘다: 날짜는 「월/」 위, 「일」 아래
        pg.head.map((t, i) => ({ paras: i >= 3 && i < pg.head.length - 1 ? dateLines(t).map((x) => [x || ' ', 7, 1]) : [[t, 7, 1], [' ', 7, 1]], fill: true })),
        ...pg.rows.map((r) => r.map((t, ci) => ({ paras: [[t, 6, ci === 2 ? 0 : 1]] }))),
      ], widths, { rowH: 1500, pad: [120, 100] }));
    });
    if (!out.length) out.push(w.p('출석부에 넣을 학생이 없습니다.', 0, 0, secPr()));
    return pack(out.join(''), '출석부');
  }

  return { NS, XML, esc, PAGE, W, header, writer, secPr, pack, dateLines, attendancePages, buildAttendanceHwpx };
});
