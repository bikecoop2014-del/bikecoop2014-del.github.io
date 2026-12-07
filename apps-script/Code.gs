/**
 * 바이쿱(자전거문화사회적협동조합) 홈페이지 신청 접수 · Google Apps Script
 * ------------------------------------------------------------------
 * 홈페이지(https://bikecoop2014-del.github.io/)의 두 신청 폼을 받아
 *  1) 구글 시트 '바이쿱_홈페이지_신청내역'의 탭에 기록하고
 *  2) 구글 캘린더(기본 캘린더)에 종일 일정을 등록합니다.
 *
 * 시트 URL: https://docs.google.com/spreadsheets/d/1lky5rOi2fk7TJDAzWBF7AC9Ut49ZVegtrWZ1BDmP7DY/edit
 * 배포 방법은 같은 폴더의 README.md 를 참고하세요.
 *
 * 프런트엔드가 기대하는 응답 형식
 *  - 조회(GET): ?action=availability&type=nowon|school&month=YYYY-MM[&callback=함수명]
 *      {ok:true, month, type, capacity, reserved:{ 'YYYY-MM-DD': ['오전반', ...] | 숫자 }}
 *  - 접수(GET/POST): action=reserve, type=nowon|school, data(JSON)
 *      {ok:true, code:'OK'|'DUPLICATE', date, slot?} / {ok:false, code:'ALREADY_BOOKED'|'FULL'|...}
 *  - callback 이 있으면 JSONP(자바스크립트)로 감싸 돌려줍니다. (GitHub Pages → Apps Script 교차 출처 대응)
 */

// ─── 설정 ────────────────────────────────────────────────────────────
const SPREADSHEET_ID = '1lky5rOi2fk7TJDAzWBF7AC9Ut49ZVegtrWZ1BDmP7DY';
const TZ = 'Asia/Seoul';
const SHEET_NOWON = '노원구예약';
const SHEET_SCHOOL = '학교교육신청';
const NOWON_SLOTS = ['오전반', '오후 1반', '오후 2반'];
const SCHOOL_CAPACITY_PER_DAY = 2;   // 학교 교육: 하루 최대 2팀
const DEDUPE_MINUTES = 30;           // 같은 신청이 이 시간 안에 다시 들어오면 중복으로 봅니다
const NOTIFY_EMAIL = '';             // 예: 'bikecoop@naver.com' — 비워 두면 알림 메일을 보내지 않습니다

// ─── 웹앱 진입점 ─────────────────────────────────────────────────────
function doGet(e) {
  const p = (e && e.parameter) || {};
  let out;
  try {
    if (p.action === 'reserve') {
      out = reserve_(p.type || 'nowon', parseData_(p));
    } else {
      out = availability_(p.month, p.type || 'nowon');
    }
  } catch (err) {
    out = { ok: false, code: 'ERROR', message: String(err) };
  }
  return output_(out, p.callback);
}

function doPost(e) {
  const p = (e && e.parameter) || {};
  let body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    body = {};
  }
  let out;
  try {
    if (body.action === 'availability') {
      out = availability_(body.month || p.month, body.type || p.type || 'nowon');
    } else {
      out = reserve_(body.type || p.type || 'nowon', body.data || body.request || body);
    }
  } catch (err) {
    out = { ok: false, code: 'ERROR', message: String(err) };
  }
  return output_(out, p.callback || body.callback);
}

// Apps Script 편집기에서 google.script.run 으로 부를 때 쓰는 함수들
function getAvailability(month) { return availability_(month, 'nowon'); }
function getSchoolAvailability(month) { return availability_(month, 'school'); }
function createReservation(request) { return reserve_('nowon', request); }
function createSchoolReservation(request) { return reserve_('school', request); }

// ─── 응답 ───────────────────────────────────────────────────────────
function output_(obj, callback) {
  const json = JSON.stringify(obj).replace(/</g, '\\u003c');
  if (callback && /^[A-Za-z_$][A-Za-z0-9_$]{0,60}$/.test(callback)) {
    return ContentService
      .createTextOutput(callback + '(' + json + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

// ─── 예약 현황 조회 ──────────────────────────────────────────────────
function availability_(month, type) {
  const m = normalizeMonth_(month);
  if (!m) return { ok: false, code: 'BAD_MONTH' };
  const sheet = getSheet_(type);
  const rows = readRows_(sheet);
  const reserved = {};

  if (type === 'school') {
    rows.forEach(function (r) {
      const d = dateKey_(r[1]);
      if (!d || d.indexOf(m) !== 0) return;
      if (isCancelled_(r[8])) return;
      reserved[d] = (reserved[d] || 0) + 1;
    });
    return { ok: true, month: m, type: 'school', capacity: SCHOOL_CAPACITY_PER_DAY, reserved: reserved };
  }

  rows.forEach(function (r) {
    const d = dateKey_(r[1]);
    const slot = String(r[2] || '').trim();
    if (!d || d.indexOf(m) !== 0 || !slot) return;
    if (isCancelled_(r[7])) return;
    if (!reserved[d]) reserved[d] = [];
    if (reserved[d].indexOf(slot) === -1) reserved[d].push(slot);
  });
  return { ok: true, month: m, type: 'nowon', slots: NOWON_SLOTS, capacity: 1, reserved: reserved };
}

// ─── 신청 접수 ──────────────────────────────────────────────────────
function reserve_(type, data) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, code: 'BUSY' };
  try {
    return type === 'school' ? reserveSchool_(data || {}) : reserveNowon_(data || {});
  } finally {
    lock.releaseLock();
  }
}

function reserveNowon_(d) {
  const date = dateKey_(d.date);
  const slot = String(d.slot || '').trim();
  const org = clean_(d.organization, 80);
  const person = clean_(d.person, 40);
  const phone = clean_(d.phone, 20);
  const phoneKey = digits_(phone);
  const people = toInt_(d.people);

  if (!date) return { ok: false, code: 'BAD_DATE' };
  if (NOWON_SLOTS.indexOf(slot) === -1) return { ok: false, code: 'BAD_SLOT' };
  if (date < todayKey_()) return { ok: false, code: 'PAST_DATE' };
  if (!org) return { ok: false, code: 'BAD_ORG' };
  if (!person) return { ok: false, code: 'BAD_PERSON' };
  if (phoneKey.length < 8 || phoneKey.length > 11) return { ok: false, code: 'BAD_PHONE' };
  if (!people || people < 1 || people > 500) return { ok: false, code: 'BAD_PEOPLE' };

  const sheet = getSheet_('nowon');
  const rows = readRows_(sheet);
  const now = new Date();

  // 1) 같은 신청이 이미 들어와 있으면 중복으로 처리 (재전송·네트워크 재시도 대비)
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (dateKey_(r[1]) !== date) continue;
    if (String(r[2] || '').trim() !== slot) continue;
    if (isCancelled_(r[7])) continue;
    if (digits_(r[5]) === phoneKey && clean_(r[3], 80) === org) {
      return { ok: true, code: 'DUPLICATE', date: date, slot: slot };
    }
  }
  // 2) 그 반이 이미 확정되었는지
  for (let j = 0; j < rows.length; j++) {
    const r2 = rows[j];
    if (dateKey_(r2[1]) === date && String(r2[2] || '').trim() === slot && !isCancelled_(r2[7])) {
      return { ok: false, code: 'ALREADY_BOOKED', date: date, slot: slot };
    }
  }

  const rowIndex = sheet.getLastRow() + 1;
  sheet.getRange(rowIndex, 1, 1, 3).setNumberFormat('@');
  sheet.getRange(rowIndex, 1, 1, 9).setValues([[
    stamp_(now), date, slot, org, person, phone, people, '확정', ''
  ]]);

  let eventId = '';
  try {
    const ev = CalendarApp.getDefaultCalendar().createAllDayEvent(
      '[노원구] ' + slot + ' · ' + org,
      parseDate_(date),
      {
        description: [
          '어린이교통공원 교육 신청 (홈페이지 접수)',
          '기관·학교명: ' + org,
          '담당자: ' + person,
          '연락처: ' + phone,
          '인원: ' + people + '명',
          '접수시각: ' + stamp_(now)
        ].join('\n')
      }
    );
    eventId = ev.getId();
    sheet.getRange(rowIndex, 9).setValue(eventId);
  } catch (err) {
    sheet.getRange(rowIndex, 8).setValue('확정(일정 등록 실패)');
  }

  notify_(['[바이쿱 홈페이지] 노원구 교육 신청이 접수되었습니다.',
    '교육일: ' + date + ' ' + slot,
    '기관·학교명: ' + org,
    '담당자: ' + person,
    '연락처: ' + phone,
    '인원: ' + people + '명',
    '시트: https://docs.google.com/spreadsheets/d/' + SPREADSHEET_ID + '/edit'
  ].join('\n'));

  return { ok: true, code: 'OK', date: date, slot: slot };
}

function reserveSchool_(d) {
  const date = dateKey_(d.date);
  const region = clean_(d.region, 40);
  const school = clean_(d.school, 80);
  const classes = toInt_(d.classCount);
  const students = toInt_(d.studentCount);
  const phone = clean_(d.phone, 20);
  const phoneKey = digits_(phone);
  const instructor = clean_(d.instructor, 60);

  if (!date) return { ok: false, code: 'BAD_DATE' };
  if (date < todayKey_()) return { ok: false, code: 'PAST_DATE' };
  if (!region) return { ok: false, code: 'BAD_REGION' };
  if (!school) return { ok: false, code: 'BAD_SCHOOL' };
  if (!classes || classes < 1 || classes > 60) return { ok: false, code: 'BAD_CLASSES' };
  if (!students || students < 1 || students > 3000) return { ok: false, code: 'BAD_STUDENTS' };
  if (phoneKey.length < 8 || phoneKey.length > 11) return { ok: false, code: 'BAD_PHONE' };

  const sheet = getSheet_('school');
  const rows = readRows_(sheet);
  const now = new Date();
  let booked = 0;

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (dateKey_(r[1]) !== date) continue;
    if (isCancelled_(r[8])) continue;
    if (digits_(r[6]) === phoneKey && clean_(r[3], 80) === school) {
      return { ok: true, code: 'DUPLICATE', date: date };
    }
    booked++;
  }
  if (booked >= SCHOOL_CAPACITY_PER_DAY) {
    return { ok: false, code: 'FULL', date: date };
  }

  const rowIndex = sheet.getLastRow() + 1;
  sheet.getRange(rowIndex, 1, 1, 3).setNumberFormat('@');
  sheet.getRange(rowIndex, 1, 1, 10).setValues([[
    stamp_(now), date, region, school, classes, students, phone, instructor, '확정', ''
  ]]);

  let eventId = '';
  try {
    const ev = CalendarApp.getDefaultCalendar().createAllDayEvent(
      '[학교교육] ' + school + ' (' + classes + '학급 ' + students + '명)',
      parseDate_(date),
      {
        description: [
          '찾아가는 자전거 안전교육 신청 (홈페이지 접수)',
          '지역: ' + region,
          '학교명: ' + school,
          '학급수: ' + classes + ' / 학생수: ' + students,
          '담당 선생님 연락처: ' + phone,
          '담당 강사단: ' + (instructor || '미지정'),
          '접수시각: ' + stamp_(now)
        ].join('\n')
      }
    );
    eventId = ev.getId();
    sheet.getRange(rowIndex, 10).setValue(eventId);
  } catch (err) {
    sheet.getRange(rowIndex, 9).setValue('확정(일정 등록 실패)');
  }

  notify_(['[바이쿱 홈페이지] 학교 교육 신청이 접수되었습니다.',
    '교육일: ' + date,
    '지역: ' + region,
    '학교명: ' + school,
    '학급수: ' + classes + ' / 학생수: ' + students,
    '담당 선생님 연락처: ' + phone,
    '담당 강사단: ' + (instructor || '미지정'),
    '시트: https://docs.google.com/spreadsheets/d/' + SPREADSHEET_ID + '/edit'
  ].join('\n'));

  return { ok: true, code: 'OK', date: date };
}

// ─── 시트 도우미 ────────────────────────────────────────────────────
function getSheet_(type) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const name = type === 'school' ? SHEET_SCHOOL : SHEET_NOWON;
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = setupSheet_(ss, name, type === 'school');
  return sheet;
}

function setupSheet_(ss, name, isSchool) {
  const sheet = ss.insertSheet(name);
  const headers = isSchool
    ? ['접수시각', '교육일', '지역', '학교명', '학급수', '학생수', '담당 선생님 연락처', '강사단', '상태', '일정ID']
    : ['접수시각', '교육일', '반', '기관·학교명', '담당자', '연락처', '인원', '상태', '일정ID'];
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  sheet.getRange('A:B').setNumberFormat('@');
  sheet.setFrozenRows(1);
  return sheet;
}

function readRows_(sheet) {
  const last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, sheet.getLastColumn()).getValues();
}

// ─── 값 정리 ────────────────────────────────────────────────────────
function parseData_(p) {
  if (p.payload) {
    try { return JSON.parse(p.payload); } catch (err) { return {}; }
  }
  return p;
}

function clean_(v, max) {
  return String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max || 100);
}

function digits_(v) { return String(v || '').replace(/\D/g, ''); }

function toInt_(v) {
  const n = Number(String(v === undefined || v === null ? '' : v).replace(/[^0-9.-]/g, ''));
  return isFinite(n) ? Math.round(n) : 0;
}

function isCancelled_(v) { return /취소/.test(String(v || '')); }

function pad2_(n) { const s = String(n); return s.length < 2 ? '0' + s : s; }

function normalizeMonth_(month) {
  const s = String(month || '').trim();
  const m = s.match(/^(\d{4})[.\-\/]?\s*(\d{1,2})$/);
  if (!m) return '';
  const mm = Number(m[2]);
  if (mm < 1 || mm > 12) return '';
  return m[1] + '-' + pad2_(mm);
}

function dateKey_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  const s = String(v || '').trim();
  const m = s.match(/(\d{4})\s*[.\-\/]\s*(\d{1,2})\s*[.\-\/]\s*(\d{1,2})/);
  if (m) return m[1] + '-' + pad2_(m[2]) + '-' + pad2_(m[3]);
  return '';
}

function parseDate_(key) {
  const parts = key.split('-');
  return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]), 0, 0, 0);
}

function todayKey_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }

function stamp_(d) { return Utilities.formatDate(d || new Date(), TZ, 'yyyy-MM-dd HH:mm'); }

function notify_(text) {
  if (!NOTIFY_EMAIL) return;
  try { MailApp.sendEmail(NOTIFY_EMAIL, '바이쿱 홈페이지 신청 접수', text); } catch (err) { /* 알림 실패는 접수에 영향 없음 */ }
}

// ─── 점검용 (편집기에서 실행) ────────────────────────────────────────
/** 시트 두 탭과 헤더를 준비하고, 읽기 결과를 돌려줍니다. 처음 한 번 실행하세요. */
function setup() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const out = [];
  [['nowon', SHEET_NOWON], ['school', SHEET_SCHOOL]].forEach(function (pair) {
    const sheet = getSheet_(pair[0]);
    out.push(pair[1] + ': ' + sheet.getLastRow() + '행');
  });
  out.push('기본 캘린더: ' + CalendarApp.getDefaultCalendar().getName());
  return out.join('\n');
}

/** 쓰기 없이 현황 조회만 해 봅니다. 배포 전 확인용. */
function testAvailability() {
  const month = Utilities.formatDate(new Date(), TZ, 'yyyy-MM');
  return JSON.stringify(availability_(month, 'nowon')) + '\n' + JSON.stringify(availability_(month, 'school'));
}
