/**
 * 바이쿱(자전거문화사회적협동조합) 홈페이지 신청 접수 · Google Apps Script
 * ------------------------------------------------------------------
 * 홈페이지(https://bikecoop.or.kr/)의 신청 폼(학교 교육 · 노원구 어린이교통공원 · 국토종주 그랜드슬램 · 개인·소그룹 강습)을 받아
 *  1) 구글 시트 '바이쿱_홈페이지_신청내역'의 탭에 기록하고
 *  2) 구글 캘린더(기본 캘린더)에 일정을 등록합니다. (국토종주 그랜드슬램은 날짜가 정해진 예약이 아니어서 캘린더 일정 없이 시트·알림 메일만 처리)
 *
 * 시트 URL: https://docs.google.com/spreadsheets/d/1lky5rOi2fk7TJDAzWBF7AC9Ut49ZVegtrWZ1BDmP7DY/edit
 * 배포 방법은 같은 폴더의 README.md 를 참고하세요.
 *
 * 프런트엔드가 기대하는 응답 형식
 *  - 조회(GET): ?action=availability&type=nowon|school&month=YYYY-MM[&callback=함수명]
 *      {ok:true, month, type, capacity, reserved:{ 'YYYY-MM-DD': ['오전반', ...] | 숫자 }}
 *  - 접수(GET/POST): action=reserve, type=nowon|school|grand_slam|lesson, data(JSON)
 *      {ok:true, code:'OK'|'DUPLICATE', date, slot?|time?} / {ok:false, code:'ALREADY_BOOKED'|'FULL'|...}
 *      (grand_slam 접수는 {ok:true, code:'OK'|'DUPLICATE', receiptNo:'GS-YYYYMMDD-NNN', type:'grand_slam'})
 *  - 예약 조회(GET/POST): action=lookup, type=nowon|school|lesson, date=YYYY-MM-DD, name(기관·학교명 / 신청자 이름), phone
 *      {ok:true, action:'lookup', type, items:[{ date, slot, organization, people, canCancel, cancelReason? }]}
 *      (school 항목: { date, region, school, classCount, studentCount, canCancel, cancelReason? })
 *      (lesson 항목: { date, time, course, payment, canCancel, cancelReason? })
 *      (grand_slam 조회: date 없이 name(학생 이름) + phone(보호자 연락처)
 *       {ok:true, action:'lookup', type:'grand_slam', items:[{ receiptNo, student, grade, hope, bike, status, receivedAt }]})
 *  - 예약 취소(GET/POST): action=cancel, type=nowon|school|lesson, date, name, phone [, slot|time]   (grand_slam 은 온라인 취소 없음 — CANCEL_UNSUPPORTED)
 *      {ok:true, action:'cancel', code:'CANCELLED', type, date, slot?|time?, calendarDeleted}
 *      / {ok:false, action:'cancel', code:'CANCEL_CLOSED'|'NOT_FOUND'|'AMBIGUOUS'|'BAD_...'|'BUSY'}
 *  - callback 이 있으면 JSONP(자바스크립트)로 감싸 돌려줍니다. (GitHub Pages → Apps Script 교차 출처 대응)
 *
 * 알림 메일
 *  - 새 예약 접수(OK) · 예약 취소(CANCELLED) 때 NOTIFY_EMAIL 로 요약 메일을 보냅니다.
 *  - 메일 발송이 실패해도 접수·취소 자체는 그대로 성공 처리합니다.
 *
 * 시트 탭
 *  - 노원구예약: 접수시각 / 교육일 / 반 / 기관·학교명 / 담당자 / 연락처 / 인원 / 상태 / 일정ID
 *  - 학교교육신청: 접수시각 / 교육일 / 지역 / 학교명 / 학급수 / 학생수 / 담당 선생님 연락처 / 강사단 / 상태 / 일정ID
 *  - 개인강습예약: 접수시각 / 상태 / 과정 / 희망날짜 / 희망시간 / 이름 / 연령/대상 / 연락처 / 결제방식 / 금액 / 요청사항 / 일정ID / 취소시각 / 문자발송
 *  - 국토종주신청: 접수일시 / 접수번호 / 상태 / 학생이름 / 학년 / 보호자성함 / 연락처 / 거주지역 / 희망구분 / 자전거보유 / 메모 / 문자발송
 */

// ─── 설정 ────────────────────────────────────────────────────────────
const SPREADSHEET_ID = '1lky5rOi2fk7TJDAzWBF7AC9Ut49ZVegtrWZ1BDmP7DY';
const TZ = 'Asia/Seoul';
const SHEET_NOWON = '노원구예약';
const SHEET_SCHOOL = '학교교육신청';
const SHEET_LESSON = '개인강습예약';
const SHEET_GRAND = '국토종주신청';
const NOWON_SLOTS = ['오전반', '오후 1반', '오후 2반'];

// 국토종주 그랜드슬램 신청 (2027-01-01 추가) — 날짜 예약이 아닌 프로그램 신청 접수
//  - 학년: 초5 / 초6 / 중1, 희망 구분: 2027 그랜드슬램 신청 (사전 OT 포함) / 사전 상담 후 결정
//  - 자전거 보유 여부(선택): 보유 / 미보유·대여 문의, 개인정보 수집·이용 동의 필수
const GRAND_GRADES = ['초5', '초6', '중1'];
const GRAND_HOPES = ['2027 그랜드슬램 신청 (사전 OT 포함)', '사전 상담 후 결정'];
const GRAND_BIKES = ['보유', '미보유·대여 문의'];
const SCHOOL_CAPACITY_PER_DAY = 2;   // 학교 교육: 하루 최대 2팀

// 개인·소그룹 강습 — 과정 2종 · 수업 방식 5종 (2026-12-28 진태 님 확정)
//  - 20% 할인가: 1:1 개인레슨 160,000원(정가 200,000원) / 소규모 그룹레슨 1인 120,000원(정가 1인 150,000원), 할인 안내 ~2027-01-15
//  - 1:1 개인레슨(평일·주말 동일): 50분×4회(50x4) · 100분×2회(100x2) · 200분 원데이(200x1)
//  - 소규모 그룹레슨(2~5인 직접 구성): 50분×4회(50x4) · 100분×2회(100x2)
const LESSON_COURSES = {
  individual: {
    key: 'individual', label: '1:1 개인레슨', price: 160000, minPeople: 1, maxPeople: 1, group: false,
    formats: {
      '50x4': { key: '50x4', label: '50분×4회', minutes: 50 },
      '100x2': { key: '100x2', label: '100분×2회', minutes: 100 },
      '200x1': { key: '200x1', label: '200분 원데이', minutes: 200 }
    }
  },
  group: {
    key: 'group', label: '소규모 그룹레슨', price: 120000, minPeople: 2, maxPeople: 5, group: true,
    formats: {
      '50x4': { key: '50x4', label: '50분×4회', minutes: 50 },
      '100x2': { key: '100x2', label: '100분×2회', minutes: 100 }
    }
  }
};
const LESSON_DEFAULT_FORMAT = '50x4';
// 결제 방법 — 온라인 판매 링크 안내 없음, '수원페이'는 카드형만 안내
const LESSON_PAYMENTS = {
  card: '현장 결제 (카드)',
  suwonpay: '현장 결제 (수원페이 카드형)',
  account: '계좌 입금 (신협 131-017-061660)',
  voucher: '장애인스포츠강좌이용권'
};

// 예약 접수·취소 알림을 받을 관리자 메일 — 지메일 단독 수신 (쉼표로 여러 주소 가능: 'bikecoop2014@gmail.com,bikecoop@naver.com')
const NOTIFY_EMAIL = 'bikecoop2014@gmail.com';
const SHEET_URL = 'https://docs.google.com/spreadsheets/d/' + SPREADSHEET_ID + '/edit';
const CANCEL_CLOSED_MSG = '당일 및 지난 일정은 전화로 문의해 주세요.';


// ─── 웹앱 진입점 ─────────────────────────────────────────────────────
function doGet(e) {
  const p = (e && e.parameter) || {};
  let out;
  try {
    if (p.action === 'reserve') {
      out = reserve_(p.type || 'nowon', parseData_(p));
    } else if (p.action === 'lookup') {
      out = lookup_(p.type || 'nowon', p);
    } else if (p.action === 'cancel') {
      out = cancel_(p.type || 'nowon', p);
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
    const action = body.action || p.action || '';
    if (action === 'availability') {
      out = availability_(body.month || p.month, body.type || p.type || 'nowon');
    } else if (action === 'lookup') {
      out = lookup_(body.type || p.type || 'nowon', body);
    } else if (action === 'cancel') {
      out = cancel_(body.type || p.type || 'nowon', body);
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
function createLessonReservation(request) { return reserve_('lesson', request); }
function lookupReservation(request) { const r = request || {}; return lookup_(r.type || 'nowon', r); }
function cancelReservation(request) { const r = request || {}; return cancel_(r.type || 'nowon', r); }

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
  if (normalizeType_(type) === 'grand') return { ok: false, code: 'UNSUPPORTED_TYPE' };   // 국토종주는 달력 예약 현황 없음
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
    const kind = normalizeType_(type);
    if (kind === 'school') return reserveSchool_(data || {});
    if (kind === 'lesson') return reserveLesson_(data || {});
    if (kind === 'grand') return reserveGrand_(data || {});
    return reserveNowon_(data || {});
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

  notifyReserve_('nowon', {
    date: date, slot: slot, organization: org, person: person, phone: phone, people: people,
    now: now, calendarCreated: !!eventId
  });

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

  notifyReserve_('school', {
    date: date, region: region, school: school, classes: classes, students: students,
    phone: phone, instructor: instructor, now: now, calendarCreated: !!eventId
  });

  return { ok: true, code: 'OK', date: date };
}

// ─── 개인·소그룹 강습 접수 (개인강습예약 탭) ────────────────────────────
function reserveLesson_(d) {
  const date = dateKey_(d.date);
  const courseKey = normalizeLessonCourse_(d.course);
  const formatRaw = d.format !== undefined && d.format !== null && String(d.format).trim() !== ''
    ? d.format
    : (d.session !== undefined && d.session !== null && String(d.session).trim() !== '' ? d.session : '');
  const time = normalizeLessonTime_(d.time !== undefined && d.time !== null && String(d.time).trim() !== '' ? d.time : d.slot);
  const name = clean_(d.name, 40);
  const age = clean_(d.age, 40);
  const phone = clean_(d.phone, 20);
  const phoneKey = digits_(phone);
  const payment = normalizeLessonPayment_(d.payment);
  const requests = clean_(d.requests, 300);

  if (!courseKey) return { ok: false, code: 'BAD_COURSE' };
  const course = LESSON_COURSES[courseKey];

  // 수업 방식: individual 50x4·100x2·200x1 / group 50x4·100x2 (group + 200x1 거부)
  let formatKey;
  if (formatRaw && String(formatRaw).trim() !== '') {
    formatKey = normalizeLessonFormat_(formatRaw, courseKey);
  } else {
    // 생략 시 과정 문자열에 적힌 회차를 따르고, 없으면 기본 50분×4회 (이전 weekday/weekend 호환)
    const courseText = String(d.course || '');
    const inferred = (courseText.indexOf('원데이') >= 0 || courseText.indexOf('200분') >= 0) ? '200x1'
      : (courseText.indexOf('100분') >= 0 ? '100x2' : '50x4');
    formatKey = normalizeLessonFormat_(inferred, courseKey);
  }
  if (!formatKey) return { ok: false, code: 'BAD_FORMAT' };
  const fmt = course.formats[formatKey];

  let headcount = 1;
  if (course.group) {
    headcount = normalizeLessonHeadcount_(d.headcount);
    if (!headcount) return { ok: false, code: 'BAD_HEADCOUNT' };
  }

  if (!date) return { ok: false, code: 'BAD_DATE' };
  if (date < todayKey_()) return { ok: false, code: 'PAST_DATE' };
  if (!time) return { ok: false, code: 'BAD_TIME' };
  if (!name) return { ok: false, code: 'BAD_NAME' };
  if (!age) return { ok: false, code: 'BAD_AGE' };
  if (phoneKey.length < 8 || phoneKey.length > 11) return { ok: false, code: 'BAD_PHONE' };
  if (!payment) return { ok: false, code: 'BAD_PAYMENT' };

  const courseLabel = lessonCourseLabel_(courseKey, formatKey, headcount);
  const totalPrice = course.price * headcount;
  const sheet = getSheet_('lesson');
  const rows = readRows_(sheet);
  const now = new Date();

  // 같은 신청(날짜·시간·과정·연락처·이름)이 이미 들어와 있으면 중복 처리 (재전송·네트워크 재시도 대비)
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (isCancelled_(r[1])) continue;
    if (dateKey_(r[3]) !== date) continue;
    if (String(r[4] || '').trim() !== time) continue;
    if (String(r[2] || '').trim() !== courseLabel) continue;
    if (digits_(r[7]) === phoneKey && normalizeName_(r[5]) === normalizeName_(name)) {
      return { ok: true, code: 'DUPLICATE', date: date, time: time };
    }
  }

  const rowIndex = sheet.getLastRow() + 1;
  sheet.getRange(rowIndex, 1, 1, 9).setNumberFormat('@');
  sheet.getRange(rowIndex, 10).setNumberFormat('#,##0');
  sheet.getRange(rowIndex, 11, 1, 4).setNumberFormat('@');
  sheet.getRange(rowIndex, 1, 1, 14).setValues([[
    stamp_(now), '접수', courseLabel, date, time, name, age, phone, payment, totalPrice, requests, '', '', ''
  ]]);

  let eventId = '';
  try {
    const ev = createLessonEvent_(course, fmt, headcount, courseLabel, date, time, name, age, phone, payment, totalPrice, requests, now);
    eventId = ev.getId();
    sheet.getRange(rowIndex, 12).setValue(eventId);
  } catch (err) {
    sheet.getRange(rowIndex, 2).setValue('접수(일정 등록 실패)');
  }

  notifyReserve_('lesson', {
    date: date, time: time, courseKey: courseKey, course: courseLabel, formatLabel: fmt.label,
    badgeLabel: course.group ? ('소그룹 ' + headcount + '인') : '1:1', headcount: headcount,
    name: name, age: age, phone: phone, payment: payment, price: totalPrice,
    unitPrice: course.price, requests: requests, now: now, calendarCreated: !!eventId
  });

  return {
    ok: true, code: 'OK', date: date, time: time, course: courseLabel,
    format: formatKey, headcount: headcount, amount: totalPrice
  };
}

function createLessonEvent_(course, fmt, headcount, courseLabel, date, time, name, age, phone, payment, totalPrice, requests, now) {
  const cal = CalendarApp.getDefaultCalendar();
  const badge = course.group ? ('소그룹 ' + headcount + '인') : '1:1 강습';
  const title = '[' + badge + '] ' + name + ' · ' + fmt.label + ' · ' + time;
  const description = [
    '개인·소그룹 강습 예약 (홈페이지 접수)',
    '과정: ' + courseLabel,
    '수업 방식: ' + fmt.label + ' (' + fmt.minutes + '분)',
    '인원: ' + headcount + '명',
    '희망일: ' + date,
    '희망시간: ' + time,
    '신청자: ' + name,
    '수강생 연령: ' + age,
    '연락처: ' + phone,
    '결제방식: ' + payment,
    '금액: ' + totalPrice + '원' + (course.group ? ' (1인 ' + course.price + '원 × ' + headcount + '명, 20% 할인가)' : ' (20% 할인가)'),
    '요청사항: ' + (requests || '없음'),
    '접수시각: ' + stamp_(now)
  ].join('\n');
  const hm = String(time).match(/^(\d{2}):(\d{2})$/);
  if (hm) {
    const start = parseDate_(date);
    start.setHours(Number(hm[1]), Number(hm[2]), 0, 0);
    const end = new Date(start.getTime() + fmt.minutes * 60000);
    return cal.createEvent(title, start, end, { description: description });
  }
  return cal.createAllDayEvent(title, parseDate_(date), { description: description });
}

// ─── 국토종주 그랜드슬램 신청 접수 (국토종주신청 탭) ─────────────────────
// 날짜 예약이 아닌 프로그램 신청이므로 캘린더 일정 없이 시트에 기록하고 알림 메일을 보냅니다.
function reserveGrand_(d) {
  const student = clean_(d.student, 40);
  const grade = normalizeGrandGrade_(d.grade);
  const guardian = clean_(d.guardian, 40);
  const phone = clean_(d.phone, 20);
  const phoneKey = digits_(phone);
  const region = clean_(d.region, 60);
  const hope = normalizeGrandHope_(d.hope);
  const bike = normalizeGrandBike_(d.bike);
  const memo = clean_(d.memo !== undefined && d.memo !== null ? d.memo : d.requests, 500);
  const consent = isConsent_(d.consent !== undefined && d.consent !== null ? d.consent : d.agree);

  if (!student) return { ok: false, code: 'BAD_STUDENT' };
  if (!grade) return { ok: false, code: 'BAD_GRADE' };
  if (!guardian) return { ok: false, code: 'BAD_GUARDIAN' };
  if (phoneKey.length < 8 || phoneKey.length > 11) return { ok: false, code: 'BAD_PHONE' };
  if (!region) return { ok: false, code: 'BAD_REGION' };
  if (!hope) return { ok: false, code: 'BAD_HOPE' };
  if (bike === null) return { ok: false, code: 'BAD_BIKE' };
  if (!consent) return { ok: false, code: 'BAD_CONSENT' };

  const sheet = getSheet_('grand');
  const rows = readRows_(sheet);
  const now = new Date();

  // 같은 신청(학생 이름 + 보호자 연락처)이 이미 들어와 있으면 중복 처리 (재전송·네트워크 재시도 대비)
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (isCancelled_(r[2])) continue;
    if (digits_(r[6]) === phoneKey && normalizeName_(r[3]) === normalizeName_(student)) {
      return { ok: true, code: 'DUPLICATE', receiptNo: String(r[1] || '').trim(), type: 'grand_slam' };
    }
  }

  const receiptNo = nextGrandReceiptNo_(rows, now);
  const rowIndex = sheet.getLastRow() + 1;
  sheet.getRange(rowIndex, 1, 1, 12).setNumberFormat('@');
  sheet.getRange(rowIndex, 1, 1, 12).setValues([[
    stamp_(now), receiptNo, '접수', student, grade, guardian, phone, region, hope, bike, memo, ''
  ]]);

  notifyReserve_('grand', {
    receiptNo: receiptNo, student: student, grade: grade, guardian: guardian, phone: phone,
    region: region, hope: hope, bike: bike, memo: memo, now: now
  });

  return { ok: true, code: 'OK', receiptNo: receiptNo, type: 'grand_slam' };
}

// 접수번호 GS-YYYYMMDD-NNN (그날 접수 순번, 이미 있는 번호는 건너뜀)
function nextGrandReceiptNo_(rows, now) {
  const prefix = 'GS-' + Utilities.formatDate(now || new Date(), TZ, 'yyyyMMdd') + '-';
  const used = {};
  let seq = 0;
  for (let i = 0; i < rows.length; i++) {
    const no = String(rows[i][1] || '').trim();
    if (no.indexOf(prefix) === 0) { used[no] = true; seq++; }
  }
  let candidate = prefix + pad3_(seq + 1);
  while (used[candidate]) { seq++; candidate = prefix + pad3_(seq + 1); }
  return candidate;
}

// 국토종주 신청 조회 — 학생 이름 + 보호자 연락처(숫자만). 전화번호·거주지역 등은 돌려주지 않습니다.
function lookupGrand_(p) {
  const name = normalizeName_(pickParam_(p, ['name', 'student']));
  const phoneKey = digits_(pickParam_(p, ['phone', 'tel']));
  if (!name) return { ok: false, action: 'lookup', code: 'BAD_NAME', type: 'grand_slam' };
  if (phoneKey.length < 8 || phoneKey.length > 11) return { ok: false, action: 'lookup', code: 'BAD_PHONE', type: 'grand_slam' };
  const rows = readRows_(getSheet_('grand'));
  const items = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (isCancelled_(r[2])) continue;
    if (digits_(r[6]) !== phoneKey) continue;
    if (normalizeName_(r[3]) !== name) continue;
    items.push({
      receiptNo: String(r[1] || '').trim(),
      student: clean_(r[3], 40),
      grade: clean_(r[4], 10),
      hope: clean_(r[8], 60),
      bike: clean_(r[9], 30),
      status: clean_(r[2], 30),
      receivedAt: String(r[0] || '').trim()
    });
  }
  return { ok: true, action: 'lookup', type: 'grand_slam', items: items };
}

// ─── 예약 조회 (본인 확인: 날짜 + 기관/학교명 + 연락처) ─────────────
function lookup_(type, params) {
  const kind = normalizeType_(type);
  const p = params || {};
  if (kind === 'grand') return lookupGrand_(p);   // 국토종주: 날짜 없이 학생 이름 + 보호자 연락처로 조회
  const date = dateKey_(p.date);
  const name = normalizeName_(pickParam_(p, ['name', 'organization', 'school']));
  const phoneKey = digits_(pickParam_(p, ['phone', 'tel']));

  if (!date) return { ok: false, action: 'lookup', code: 'BAD_DATE', type: kind };
  if (!name) return { ok: false, action: 'lookup', code: kind === 'school' ? 'BAD_SCHOOL' : kind === 'lesson' ? 'BAD_NAME' : 'BAD_ORG', type: kind };
  if (phoneKey.length < 8 || phoneKey.length > 11) return { ok: false, action: 'lookup', code: 'BAD_PHONE', type: kind };

  const sheet = getSheet_(kind);
  const rows = readRows_(sheet);
  const today = todayKey_();
  const canCancel = date > today;
  const items = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const matched = kind === 'school'
      ? matchSchoolRow_(r, date, name, phoneKey)
      : kind === 'lesson'
        ? matchLessonRow_(r, date, name, phoneKey)
        : matchNowonRow_(r, date, name, phoneKey);
    if (!matched) continue;

    if (kind === 'school') {
      const item = {
        date: date,
        region: clean_(r[2], 40),
        school: clean_(r[3], 80),
        classCount: toInt_(r[4]),
        studentCount: toInt_(r[5]),
        canCancel: canCancel
      };
      if (!canCancel) item.cancelReason = CANCEL_CLOSED_MSG;
      items.push(item);
    } else if (kind === 'lesson') {
      const item = {
        date: date,
        time: String(r[4] || '').trim(),
        course: clean_(r[2], 80),
        payment: clean_(r[8], 80),
        canCancel: canCancel
      };
      if (!canCancel) item.cancelReason = CANCEL_CLOSED_MSG;
      items.push(item);
    } else {
      const item = {
        date: date,
        slot: String(r[2] || '').trim(),
        organization: clean_(r[3], 80),
        people: toInt_(r[6]),
        canCancel: canCancel
      };
      if (!canCancel) item.cancelReason = CANCEL_CLOSED_MSG;
      items.push(item);
    }
  }

  return { ok: true, action: 'lookup', type: kind, items: items };
}

// ─── 예약 취소 (교육 전날까지만 온라인 취소 가능) ────────────────────
function cancel_(type, params) {
  const kind = normalizeType_(type);
  const p = params || {};
  if (kind === 'grand') return { ok: false, action: 'cancel', code: 'CANCEL_UNSUPPORTED', type: 'grand_slam' };   // 국토종주는 온라인 취소 없음(전화·카카오톡 문의)
  const date = dateKey_(p.date);
  const name = normalizeName_(pickParam_(p, ['name', 'organization', 'school']));
  const phoneKey = digits_(pickParam_(p, ['phone', 'tel']));
  const slotWanted = String(p.slot || '').trim();
  const timeWanted = String(p.time || '').trim();

  if (!date) return { ok: false, action: 'cancel', code: 'BAD_DATE', type: kind };
  if (!name) return { ok: false, action: 'cancel', code: kind === 'school' ? 'BAD_SCHOOL' : kind === 'lesson' ? 'BAD_NAME' : 'BAD_ORG', type: kind };
  if (phoneKey.length < 8 || phoneKey.length > 11) return { ok: false, action: 'cancel', code: 'BAD_PHONE', type: kind };
  if (date <= todayKey_()) return { ok: false, action: 'cancel', code: 'CANCEL_CLOSED', type: kind, date: date };

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, action: 'cancel', code: 'BUSY', type: kind };
  try {
    const sheet = getSheet_(kind);
    const rows = readRows_(sheet);
    const hits = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const matched = kind === 'school'
        ? matchSchoolRow_(r, date, name, phoneKey)
        : kind === 'lesson'
          ? matchLessonRow_(r, date, name, phoneKey)
          : matchNowonRow_(r, date, name, phoneKey);
      if (!matched) continue;
      if (kind === 'nowon' && slotWanted && String(r[2] || '').trim() !== slotWanted) continue;
      if (kind === 'lesson') {
        const wanted = timeWanted || slotWanted;
        if (wanted && String(r[4] || '').trim() !== wanted) continue;
      }
      hits.push(i);
    }
    if (!hits.length) return { ok: false, action: 'cancel', code: 'NOT_FOUND', type: kind, date: date };
    const wantedKey = kind === 'lesson' ? (timeWanted || slotWanted) : slotWanted;
    if (hits.length > 1 && (kind === 'school' || !wantedKey)) {
      return { ok: false, action: 'cancel', code: 'AMBIGUOUS', type: kind, date: date };
    }

    const idx = hits[0];
    const r = rows[idx];
    const rowIndex = idx + 2;  // 1행은 머리글
    const now = new Date();
    // 학교 9/10열 · 노원구 8/9열 · 개인강습 상태 2열 / 일정ID 12열 / 취소시각 13열
    const statusCol = kind === 'school' ? 9 : kind === 'lesson' ? 2 : 8;
    const eventCol = kind === 'school' ? 10 : kind === 'lesson' ? 12 : 9;
    const cancelledStamp = '취소 (' + stamp_(now) + ')';

    sheet.getRange(rowIndex, statusCol).setValue(cancelledStamp);
    if (kind === 'lesson') {
      sheet.getRange(rowIndex, 13).setNumberFormat('@').setValue(stamp_(now));
    }

    let calendarDeleted = false;
    const eventId = String(r[eventCol - 1] || '').trim();
    if (eventId) {
      try {
        const ev = CalendarApp.getDefaultCalendar().getEventById(eventId);
        if (ev) { ev.deleteEvent(); calendarDeleted = true; }
      } catch (err) {
        calendarDeleted = false;
      }
    }

    const out = {
      ok: true, action: 'cancel', code: 'CANCELLED', type: kind, date: date,
      calendarDeleted: calendarDeleted
    };
    if (kind === 'nowon') out.slot = String(r[2] || '').trim();
    if (kind === 'lesson') out.time = String(r[4] || '').trim();

    notifyCancel_(kind, r, date, cancelledStamp, calendarDeleted, now);
    return out;
  } finally {
    lock.releaseLock();
  }
}

function matchNowonRow_(r, date, name, phoneKey) {
  if (dateKey_(r[1]) !== date) return false;
  if (isCancelled_(r[7])) return false;
  if (digits_(r[5]) !== phoneKey) return false;
  if (normalizeName_(r[3]) !== name) return false;
  return true;
}

function matchSchoolRow_(r, date, name, phoneKey) {
  if (dateKey_(r[1]) !== date) return false;
  if (isCancelled_(r[8])) return false;
  if (digits_(r[6]) !== phoneKey) return false;
  if (normalizeName_(r[3]) !== name) return false;
  return true;
}

function matchLessonRow_(r, date, name, phoneKey) {
  if (dateKey_(r[3]) !== date) return false;
  if (isCancelled_(r[1])) return false;
  if (digits_(r[7]) !== phoneKey) return false;
  if (normalizeName_(r[5]) !== name) return false;
  return true;
}

// ─── 알림 메일 (실패해도 접수·취소는 그대로 성공) ────────────────────
function sendNotify_(subject, lines) {
  if (!NOTIFY_EMAIL) return false;
  try {
    MailApp.sendEmail({ to: NOTIFY_EMAIL, subject: subject, body: lines.join('\n') });
    return true;
  } catch (err) {
    return false;
  }
}

function notifyReserve_(kind, d) {
  try {
    const calStatus = d.calendarCreated ? '등록됨' : '등록 실패 (시트 상태 확인)';
    if (kind === 'school') {
      sendNotify_('[바이쿱 홈페이지] 학교 교육 신청 · ' + d.date + ' · ' + d.school, [
        '홈페이지에서 새 학교 교육 신청이 접수되었습니다.',
        '',
        '유형: 학교 교육',
        '교육일: ' + d.date,
        '지역: ' + d.region,
        '학교명: ' + d.school,
        '학급수: ' + d.classes + '학급',
        '학생수: ' + d.students + '명',
        '담당 선생님 연락처: ' + d.phone,
        '담당 강사단: ' + (d.instructor || '미지정'),
        '접수시각: ' + stamp_(d.now),
        '캘린더 일정: ' + calStatus,
        '',
        '시트: ' + SHEET_URL
      ]);
    } else if (kind === 'grand') {
      sendNotify_('[바이쿱 홈페이지] 국토종주 그랜드슬램 신청 접수 · ' + d.student + ' (' + d.grade + ')', [
        '홈페이지에서 새 국토종주 그랜드슬램 신청이 접수되었습니다.',
        '',
        '유형: 자전거 국토종주 그랜드슬램',
        '접수번호: ' + d.receiptNo,
        '학생 이름: ' + d.student + ' (' + d.grade + ')',
        '보호자 성함: ' + d.guardian,
        '보호자 연락처: ' + d.phone,
        '거주 지역: ' + d.region,
        '희망 구분: ' + d.hope,
        '자전거 보유: ' + (d.bike || '미선택'),
        '요청·메모: ' + (d.memo || '없음'),
        '접수시각: ' + stamp_(d.now),
        '',
        '시트: ' + SHEET_URL
      ]);
    } else if (kind === 'lesson') {
      const isGroup = d.courseKey === 'group';
      sendNotify_('[바이쿱 홈페이지] 개인·소그룹 강습 예약 접수 · ' + d.date + ' ' + d.time + ' · ' + d.name + ' (' + d.badgeLabel + ' · ' + d.formatLabel + ')', [
        '홈페이지에서 새 개인·소그룹 강습 예약 신청이 접수되었습니다.',
        '',
        '유형: 개인·소그룹 강습',
        '과정: ' + d.course,
        '수업 방식: ' + d.formatLabel,
        '인원: ' + d.headcount + '명',
        '희망일: ' + d.date,
        '희망시간: ' + d.time,
        '신청자: ' + d.name,
        '수강생 연령: ' + d.age,
        '연락처: ' + d.phone,
        '결제방식: ' + d.payment,
        '금액: ' + d.price + '원' + (isGroup ? ' (1인 ' + d.unitPrice + '원 × ' + d.headcount + '명, 20% 할인가)' : ' (20% 할인가)'),
        '요청사항: ' + (d.requests || '없음'),
        '접수시각: ' + stamp_(d.now),
        '캘린더 일정: ' + calStatus,
        '',
        '시트: ' + SHEET_URL
      ]);
    } else {
      sendNotify_('[바이쿱 홈페이지] 노원구 예약 접수 · ' + d.date + ' ' + d.slot + ' · ' + d.organization, [
        '홈페이지에서 새 노원구 예약이 접수되었습니다.',
        '',
        '유형: 노원구 어린이교통공원',
        '교육일: ' + d.date,
        '반: ' + d.slot,
        '기관·학교명: ' + d.organization,
        '담당자: ' + d.person,
        '연락처: ' + d.phone,
        '인원: ' + d.people + '명',
        '접수시각: ' + stamp_(d.now),
        '캘린더 일정: ' + calStatus,
        '',
        '시트: ' + SHEET_URL
      ]);
    }
  } catch (err) {
    // 알림 실패는 무시
  }
}

function notifyCancel_(kind, r, date, cancelledStamp, calendarDeleted, now) {
  try {
    const calStatus = calendarDeleted ? '예' : '아니오 (일정ID 없음 또는 이미 삭제됨)';
    if (kind === 'school') {
      const school = clean_(r[3], 80);
      sendNotify_('[바이쿱 홈페이지] 학교 교육 취소 · ' + date + ' · ' + school, [
        '홈페이지에서 학교 교육 예약이 취소되었습니다.',
        '',
        '유형: 학교 교육',
        '교육일: ' + date,
        '지역: ' + clean_(r[2], 40),
        '학교명: ' + school,
        '학급수: ' + toInt_(r[4]) + '학급',
        '학생수: ' + toInt_(r[5]) + '명',
        '담당 선생님 연락처: ' + clean_(r[6], 20),
        '담당 강사단: ' + (clean_(r[7], 60) || '미지정'),
        '취소시각: ' + stamp_(now),
        '시트 상태: ' + cancelledStamp,
        '캘린더 일정 자동 삭제: ' + calStatus,
        '',
        '시트: ' + SHEET_URL
      ]);
    } else if (kind === 'lesson') {
      const name = clean_(r[5], 40);
      const time = String(r[4] || '').trim();
      const courseText = clean_(r[2], 80);
      const info = lessonCourseInfoFromLabel_(courseText);
      const tag = info.headcount > 1 ? ('소그룹 ' + info.headcount + '인') : '1:1';
      const fmtPart = info.formatLabel ? (' · ' + info.formatLabel) : '';
      sendNotify_('[바이쿱 홈페이지] 개인·소그룹 강습 예약 취소 · ' + date + ' ' + time + ' · ' + name + ' (' + tag + fmtPart + ')', [
        '홈페이지에서 개인·소그룹 강습 예약이 취소되었습니다.',
        '',
        '유형: 개인·소그룹 강습',
        '과정: ' + courseText,
        '수업 방식: ' + (info.formatLabel || '—'),
        '인원: ' + info.headcount + '명',
        '희망일: ' + date,
        '희망시간: ' + time,
        '신청자: ' + name,
        '수강생 연령: ' + clean_(r[6], 40),
        '연락처: ' + clean_(r[7], 20),
        '결제방식: ' + clean_(r[8], 80),
        '금액: ' + toInt_(r[9]) + '원',
        '요청사항: ' + (clean_(r[10], 300) || '없음'),
        '취소시각: ' + stamp_(now),
        '시트 상태: ' + cancelledStamp,
        '캘린더 일정 자동 삭제: ' + calStatus,
        '',
        '시트: ' + SHEET_URL
      ]);
    } else {
      const org = clean_(r[3], 80);
      const slot = String(r[2] || '').trim();
      sendNotify_('[바이쿱 홈페이지] 노원구 예약 취소 · ' + date + ' ' + slot + ' · ' + org, [
        '홈페이지에서 노원구 예약이 취소되었습니다.',
        '',
        '유형: 노원구 어린이교통공원',
        '교육일: ' + date,
        '반: ' + slot,
        '기관·학교명: ' + org,
        '담당자: ' + clean_(r[4], 40),
        '연락처: ' + clean_(r[5], 20),
        '인원: ' + toInt_(r[6]) + '명',
        '취소시각: ' + stamp_(now),
        '시트 상태: ' + cancelledStamp,
        '캘린더 일정 자동 삭제: ' + calStatus,
        '',
        '시트: ' + SHEET_URL
      ]);
    }
  } catch (err) {
    // 알림 실패는 무시
  }
}

// ─── 시트 도우미 ────────────────────────────────────────────────────
function getSheet_(type) {
  const kind = normalizeType_(type);
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const name = kind === 'school' ? SHEET_SCHOOL : kind === 'lesson' ? SHEET_LESSON : kind === 'grand' ? SHEET_GRAND : SHEET_NOWON;
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = setupSheet_(ss, name, kind);
  else if (kind === 'grand' && String(sheet.getRange(1, 1).getValue() || '').trim() === '') writeGrandHeader_(sheet);
  return sheet;
}

// 국토종주신청 탭 머리글 (12열)
function grandHeaders_() {
  return ['접수일시', '접수번호', '상태', '학생이름', '학년', '보호자성함', '연락처', '거주지역', '희망구분', '자전거보유', '메모', '문자발송'];
}

function writeGrandHeader_(sheet) {
  const headers = grandHeaders_();
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  sheet.getRange('A:L').setNumberFormat('@');
  sheet.setFrozenRows(1);
  return sheet;
}

function setupSheet_(ss, name, kind) {
  const sheet = ss.insertSheet(name);
  let headers;
  if (kind === 'school') {
    headers = ['접수시각', '교육일', '지역', '학교명', '학급수', '학생수', '담당 선생님 연락처', '강사단', '상태', '일정ID'];
  } else if (kind === 'lesson') {
    headers = ['접수시각', '상태', '과정', '희망날짜', '희망시간', '이름', '연령/대상', '연락처', '결제방식', '금액', '요청사항', '일정ID', '취소시각', '문자발송'];
  } else if (kind === 'grand') {
    headers = grandHeaders_();
  } else {
    headers = ['접수시각', '교육일', '반', '기관·학교명', '담당자', '연락처', '인원', '상태', '일정ID'];
  }
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  sheet.getRange('A:B').setNumberFormat('@');
  if (kind === 'lesson') {
    sheet.getRange('A:I').setNumberFormat('@');
    sheet.getRange('K:N').setNumberFormat('@');
  }
  if (kind === 'grand') sheet.getRange('A:L').setNumberFormat('@');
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

function normalizeType_(type) {
  const t = String(type || '').trim().toLowerCase();
  if (t === 'school') return 'school';
  if (t === 'lesson' || t === 'lessonreservation' || t === 'private' || t === '개인강습') return 'lesson';
  if (t === 'grand_slam' || t === 'grand-slam' || t === 'grandslam' || t === 'grand' || t === '국토종주' || t === '국토종주신청' || t === 'tour') return 'grand';
  return 'nowon';
}

// 국토종주 그랜드슬램 값 정리 — 학년(초5|초6|중1), 희망 구분(신청|상담), 자전거(보유|미보유·대여 문의, 빈 값 허용·잘못된 값은 null), 동의 여부
function normalizeGrandGrade_(v) {
  const s = clean_(v, 20).replace(/\s+/g, '').toLowerCase();
  if (!s) return '';
  for (let i = 0; i < GRAND_GRADES.length; i++) if (s === GRAND_GRADES[i].toLowerCase()) return GRAND_GRADES[i];
  if (s === '초등5' || s === '초등5학년' || s === '초등학교5학년' || s === '초5학년' || s === '초등학교5' || s === '5') return '초5';
  if (s === '초등6' || s === '초등6학년' || s === '초등학교6학년' || s === '초6학년' || s === '초등학교6' || s === '6') return '초6';
  if (s === '중등1' || s === '중등1학년' || s === '중학교1학년' || s === '중1학년' || s === '중학교1' || s === '1') return '중1';
  return '';
}

function normalizeGrandHope_(v) {
  const s = clean_(v, 80);
  if (!s) return '';
  for (let i = 0; i < GRAND_HOPES.length; i++) if (s === GRAND_HOPES[i]) return GRAND_HOPES[i];
  if (s.indexOf('상담') >= 0) return GRAND_HOPES[1];
  if (s.indexOf('신청') >= 0 || s.indexOf('OT') >= 0 || s.indexOf('ot') >= 0 || s.indexOf('사전') >= 0) return GRAND_HOPES[0];
  return '';
}

function normalizeGrandBike_(v) {
  const s = clean_(v, 30);
  if (!s) return '';
  for (let i = 0; i < GRAND_BIKES.length; i++) if (s === GRAND_BIKES[i]) return GRAND_BIKES[i];
  if (s.indexOf('대여') >= 0 || s.indexOf('미보유') >= 0 || s.indexOf('없') >= 0) return GRAND_BIKES[1];
  if (s.indexOf('보유') >= 0 || s.indexOf('있') >= 0) return GRAND_BIKES[0];
  return null;
}

function isConsent_(v) {
  if (v === true || v === 1) return true;
  const s = String(v === undefined || v === null ? '' : v).trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'y' || s === 'yes' || s === 'on' || s === '동의' || s === '동의합니다';
}

// 개인·소그룹 강습 값 정리: 과정(individual|group, 이전 weekday/weekend 호환), 수업 방식(50x4|100x2|200x1), 결제(키 또는 표시명), 희망시간(오전/오후 또는 HH:MM)
function normalizeLessonCourse_(v) {
  const s = clean_(v, 80);
  if (!s) return '';
  const low = s.toLowerCase();
  if (low === 'group' || low === 'smallgroup' || low === '소규모' || s.indexOf('그룹') >= 0 || s.indexOf('소그룹') >= 0 || s.indexOf('소규모') >= 0) return 'group';
  if (low === 'individual' || low === 'weekday' || low === 'weekend' || low === '1:1' || s.indexOf('개인') >= 0 || s.indexOf('평일') >= 0 || s.indexOf('원데이') >= 0 || s.indexOf('주말') >= 0) return 'individual';
  return '';
}

// 수업 방식 정리 — 생략 시 기본 50x4. 과정에 없는 방식(예: 소규모 그룹+200x1)은 '' → BAD_FORMAT
function normalizeLessonFormat_(v, courseKey) {
  const s = clean_(v, 30).toLowerCase().replace(/\s+/g, '').replace(/x/g, '×');
  if (!s) return LESSON_DEFAULT_FORMAT;
  let key = '';
  if (s === '50×4' || s === '50×4회' || s === '50분×4' || s === '50분×4회') key = '50x4';
  else if (s === '100×2' || s === '100×2회' || s === '100분×2' || s === '100분×2회') key = '100x2';
  else if (s === '200×1' || s === '200×1회' || s === '200분' || s === '200분원데이' || s === '원데이' || s === '200분하루완성(원데이)') key = '200x1';
  if (!key) return '';
  const course = LESSON_COURSES[courseKey];
  if (!course || !course.formats[key]) return '';
  return key;
}

// 소규모 그룹 신청 인원 — 2~5 정수만 허용, 아니면 0 → BAD_HEADCOUNT
function normalizeLessonHeadcount_(v) {
  const s = String(v === undefined || v === null ? '' : v).trim();
  if (!/^\d+$/.test(s)) return 0;
  const n = Number(s);
  return (n >= 2 && n <= 5) ? n : 0;
}

// 시트 '과정' 칸에 들어가는 이름 — 1:1 개인레슨 (100분×2회) / 소규모 그룹레슨 (100분×2회 · 3인)
function lessonCourseLabel_(courseKey, formatKey, headcount) {
  const course = LESSON_COURSES[courseKey];
  const fmt = course.formats[formatKey];
  if (course.group) return course.label + ' (' + fmt.label + ' · ' + headcount + '인)';
  return course.label + ' (' + fmt.label + ')';
}

// 시트 '과정' 문자열에서 수업 방식·인원 읽기 (취소 알림용)
function lessonCourseInfoFromLabel_(label) {
  const s = String(label || '');
  const m = s.match(/·\s*(\d+)\s*인/);
  const headcount = m ? Number(m[1]) : 1;
  let formatLabel = '';
  if (s.indexOf('200분') >= 0 || s.indexOf('원데이') >= 0) formatLabel = '200분 원데이';
  else if (s.indexOf('100분') >= 0) formatLabel = '100분×2회';
  else if (s.indexOf('50분') >= 0) formatLabel = '50분×4회';
  return { headcount: headcount, formatLabel: formatLabel };
}

function normalizeLessonPayment_(v) {
  const s = clean_(v, 80);
  if (!s) return '';
  const low = s.toLowerCase();
  if (low === 'suwonpay' || s.indexOf('수원페이') >= 0) return LESSON_PAYMENTS.suwonpay;
  if (low === 'account' || s.indexOf('계좌') >= 0) return LESSON_PAYMENTS.account;
  if (low === 'voucher' || s.indexOf('이용권') >= 0) return LESSON_PAYMENTS.voucher;
  if (low === 'card' || s.indexOf('현장') >= 0) return LESSON_PAYMENTS.card;
  return '';
}

function normalizeLessonTime_(v) {
  const s = clean_(v, 20);
  if (!s) return '';
  if (s === '오전' || s === '오후') return s;
  const m = s.match(/^(\d{1,2})[:시]\s*(\d{1,2})?/);
  if (!m) return '';
  const hh = Number(m[1]);
  const mm = m[2] === undefined ? 0 : Number(m[2]);
  if (hh > 23 || mm > 59) return '';
  return pad2_(hh) + ':' + pad2_(mm);
}

function normalizeName_(v) { return clean_(v, 80).toLowerCase(); }

function pickParam_(p, keys) {
  for (let i = 0; i < keys.length; i++) {
    const v = p[keys[i]];
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v);
  }
  return '';
}

function toInt_(v) {
  const n = Number(String(v === undefined || v === null ? '' : v).replace(/[^0-9.-]/g, ''));
  return isFinite(n) ? Math.round(n) : 0;
}

function isCancelled_(v) { return /취소/.test(String(v || '')); }

function pad2_(n) { const s = String(n); return s.length < 2 ? '0' + s : s; }
function pad3_(n) { var s = String(n); while (s.length < 3) s = '0' + s; return s; }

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

// ─── 점검용 (편집기에서 실행) ────────────────────────────────────────
/** 시트 네 탭(노원구·학교교육·개인강습·국토종주)과 헤더를 준비하고, 읽기 결과를 돌려줍니다. 처음 한 번 실행하세요. */
function setup() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const out = [];
  [['nowon', SHEET_NOWON], ['school', SHEET_SCHOOL], ['lesson', SHEET_LESSON], ['grand', SHEET_GRAND]].forEach(function (pair) {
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

/** 쓰기 없이 예약 조회만 해 봅니다. (예: testLookup('2027-01-05', 'OO어린이집', '01000000000', 'nowon') / type='lesson'이면 이름 자리에 신청자 이름 / type='grand_slam'이면 이름 자리에 학생 이름) */
function testLookup(date, organization, phone, type) {
  return JSON.stringify(lookup_(type || 'nowon', {
    date: date, name: organization, phone: phone
  }));
}
