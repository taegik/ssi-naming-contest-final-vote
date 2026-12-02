/**
 * 상상인그룹 통합앱 네이밍 2차 전사투표 — Google Apps Script (v3)
 *
 * [보안 설계]
 *  - doGet 은 개인정보를 절대 반환하지 않습니다 (연결 확인용 ping 만 응답).
 *  - 본인 조회/수정은 계열사+성함+휴대폰+비밀번호(4자리)가 모두 일치할 때 본인 1건만 반환합니다.
 *  - 비밀번호 4자리는 SHA-256(솔트 포함) 해시로만 저장합니다.
 *  - 관리자 기능(집계·DB 다운로드)은 스크립트 속성(ADMIN_TOKEN)과 일치할 때만 동작합니다.
 *  - 투표 오픈/마감 시각을 서버에서도 검사합니다.
 *  - 'stats' 는 계열사별 참여 인원수(숫자)만 공개합니다. 후보별 득표·개인정보는 포함하지 않습니다.
 *
 * [최초 1회 설정]  프로젝트 설정 > 스크립트 속성 에 아래 2개를 추가하세요.
 *   ADMIN_TOKEN : 관리자 전용 비밀번호 (길고 추측하기 어려운 문자열)
 *   PIN_SALT    : 임의의 긴 문자열 (한 번 정하면 바꾸지 마세요 — 바꾸면 기존 비밀번호 조회가 불가)
 */

var API_VERSION = 3;
var OPEN_AT  = new Date('2026-12-02T00:00:00+09:00');
var CLOSE_AT = new Date('2026-12-08T23:59:59+09:00');
var VALID_IDS = [11, 12, 13, 14, 15];
var VALID_COMPANIES = ['상상인그룹', '상상인', '상상인플러스', '상상인저축은행', '상상인플러스저축은행', '상상인증권', '메디카코리아',
                       '엠아이텍', '바스노바', '시너지이노베이션', '상상인선박기계', '뉴로바이오젠'];
var HEADERS = ['참여일시', '후보ID', '선택후보', '계열사', '성함', '연락처', '비밀번호(해시)'];
var MAX_FAILS = 5;            // 비밀번호 연속 오류 허용 횟수
var LOCK_SECONDS = 600;       // 초과 시 잠금(초)

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function props_() { return PropertiesService.getScriptProperties(); }
function digits_(s) { return String(s || '').replace(/\D/g, ''); }
function now_() { return Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss'); }

function hashPin_(phone, pin) {
  var salt = props_().getProperty('PIN_SALT') || '';
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + digits_(phone) + '|' + String(pin), Utilities.Charset.UTF_8);
  return raw.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

var TARGET_SHEET = '발송대상';
var REPORT_TO = 'sioll@naver.com';
var REPORT_LAST = new Date('2026-12-08T08:00:00+09:00'); // 마지막 발송일

function sheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheets().filter(function (s) { return s.getName() !== TARGET_SHEET; })[0];
  if (sh.getLastRow() === 0) { sh.appendRow(HEADERS); }
  return sh;
}

function status_() {
  var t = new Date();
  if (t < OPEN_AT) return 'before';
  if (t > CLOSE_AT) return 'closed';
  return 'open';
}

// 개인정보 없이 연결 확인만
function doGet(e) {
  return json_({ status: 'ok', version: API_VERSION, phase: status_() });
}

function failKey_(phone) { return 'fail_' + digits_(phone); }
function isLocked_(phone) {
  var n = CacheService.getScriptCache().get(failKey_(phone));
  return n && Number(n) >= MAX_FAILS;
}
function addFail_(phone) {
  var c = CacheService.getScriptCache(), k = failKey_(phone);
  c.put(k, String(Number(c.get(k) || 0) + 1), LOCK_SECONDS);
}
function clearFail_(phone) { CacheService.getScriptCache().remove(failKey_(phone)); }

function findRow_(rows, phone) {
  var d = digits_(phone);
  for (var i = 1; i < rows.length; i++) { if (digits_(rows[i][5]) === d) return i; }
  return -1;
}
function maskPhone_(p) {
  var d = digits_(p);
  return d.length >= 10 ? d.slice(0, 3) + '-****-' + d.slice(-4) : '***';
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var data = JSON.parse(e.postData.contents);
    var action = data.action;

    // ---------- 관리자 ----------
    if (action === 'admin_export' || action === 'admin_tally') {
      var token = props_().getProperty('ADMIN_TOKEN');
      if (!token || String(data.token) !== token) return json_({ status: 'forbidden' });
      var all = sheet_().getDataRange().getValues();
      var votes = [];
      for (var k = 1; k < all.length; k++) {
        votes.push({ timestamp: String(all[k][0]), candidateId: Number(all[k][1]), candidateName: all[k][2],
                     company: all[k][3], name: all[k][4], phone: String(all[k][5]) });
      }
      return json_({ status: 'ok', votes: votes });
    }

    // ---------- 계열사별 참여 현황 (인원수만 공개 · 20초 캐시) ----------
    if (action === 'stats') {
      var cache = CacheService.getScriptCache(), hit = cache.get('stats_v1');
      if (hit) return ContentService.createTextOutput(hit).setMimeType(ContentService.MimeType.JSON);
      var rowsS = sheet_().getDataRange().getValues(), counts = {}, total = 0;
      VALID_COMPANIES.forEach(function (c) { counts[c] = 0; });
      for (var q = 1; q < rowsS.length; q++) {
        var cn = rowsS[q][3];
        if (counts.hasOwnProperty(cn)) { counts[cn]++; total++; }
      }
      var out = JSON.stringify({ status: 'ok', total: total, counts: counts });
      cache.put('stats_v1', out, 20);
      return ContentService.createTextOutput(out).setMimeType(ContentService.MimeType.JSON);
    }

    // ---------- 일반 참여자 ----------
    var phone = digits_(data.phone), pin = String(data.pin || '');
    if (phone.length < 10 || phone.length > 11) return json_({ status: 'invalid', message: 'phone' });
    if (!/^\d{4}$/.test(pin)) return json_({ status: 'invalid', message: 'pin' });
    if (VALID_COMPANIES.indexOf(data.company) < 0) return json_({ status: 'invalid', message: 'company' });
    var name = String(data.name || '').trim();
    if (!name || name.length > 30) return json_({ status: 'invalid', message: 'name' });

    var sh = sheet_();
    var rows = sh.getDataRange().getValues();
    var idx = findRow_(rows, phone);
    var phase = status_();

    if (action === 'create') {
      if (phase === 'before') return json_({ status: 'notopen' });
      if (phase === 'closed') return json_({ status: 'closed' });
      if (VALID_IDS.indexOf(Number(data.candidateId)) < 0) return json_({ status: 'invalid', message: 'candidate' });
      if (idx >= 0) return json_({ status: 'duplicate' });
      sh.appendRow([now_(), Number(data.candidateId), data.candidateName, data.company, name, "'" + phone, hashPin_(phone, pin)]);
      return json_({ status: 'ok' });
    }

    // 본인 확인이 필요한 동작 (lookup / update)
    if (idx < 0) return json_({ status: 'notfound' });
    if (isLocked_(phone)) return json_({ status: 'locked' });
    var row = rows[idx];
    if (row[3] !== data.company || String(row[4]).trim() !== name || String(row[6]) !== hashPin_(phone, pin)) {
      addFail_(phone);
      return json_({ status: 'notfound' });   // 어떤 항목이 틀렸는지 알려주지 않음
    }
    clearFail_(phone);

    if (action === 'lookup') {
      return json_({ status: 'found', phase: phase,
        vote: { candidateId: Number(row[1]), candidateName: row[2], company: row[3], name: row[4],
                phone: maskPhone_(row[5]), timestamp: String(row[0]) } });
    }
    if (action === 'update') {
      if (phase === 'before') return json_({ status: 'notopen' });
      if (phase === 'closed') return json_({ status: 'closed' });
      if (VALID_IDS.indexOf(Number(data.candidateId)) < 0) return json_({ status: 'invalid', message: 'candidate' });
      sh.getRange(idx + 1, 1, 1, 3).setValues([[now_() + ' (수정)', Number(data.candidateId), data.candidateName]]);
      return json_({ status: 'updated' });
    }
    return json_({ status: 'invalid', message: 'action' });
  } catch (err) {
    return json_({ status: 'error' });
  } finally {
    lock.releaseLock();
  }
}


/* ===== 미참여 임직원 연락처 일일 리포트 (12/3~12/8 08:00, 이후 자동 중지) =====
 * - '발송대상' 시트 A열: 문자 발송 대상 번호(숫자 11자리, 텍스트)
 * - 투표 시트 F열(연락처)과 숫자만 비교 → 미참여 번호를 txt로 메일 첨부
 */
function sendDailyNonVoters() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tsh = ss.getSheetByName(TARGET_SHEET);
  if (!tsh) throw new Error('발송대상 시트가 없습니다');
  var targets = tsh.getRange(1, 1, Math.max(tsh.getLastRow(), 1), 1).getValues()
    .map(function (r) { return digits_(r[0]); }).filter(function (x) { return x.length >= 10; });
  var voted = {};
  var rows = sheet_().getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) { var p = digits_(rows[i][5]); if (p) voted[p] = true; }
  var rest = targets.filter(function (p) { return !voted[p]; });
  var tz = 'Asia/Seoul';
  var today = Utilities.formatDate(new Date(), tz, 'yyyyMMdd');
  var blob = Utilities.newBlob(rest.join('\n') + '\n', 'text/plain', '미참여_' + today + '.txt');
  MailApp.sendEmail({
    to: REPORT_TO,
    subject: '[통합앱 네이밍 2차투표] 미참여 임직원 연락처 ' + rest.length + '명 (' + today + ')',
    body: '발송 대상 ' + targets.length + '명 중 참여 ' + (targets.length - rest.length) + '명, 미참여 ' + rest.length +
      '명입니다.\n첨부 txt: 한 줄에 번호 1개(하이픈 없음).\n기준 시각: ' + Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm') +
      '\n(마지막 발송: 12/8 08:00, 이후 자동 중지)',
    attachments: [blob]
  });
  if (new Date() >= new Date(REPORT_LAST.getTime() - 60 * 60 * 1000)) stopDailyTrigger();
}

function setupDailyTrigger() {
  stopDailyTrigger();
  ScriptApp.newTrigger('sendDailyNonVoters').timeBased().atHour(8).nearMinute(0).everyDays(1).inTimezone('Asia/Seoul').create();
}

function stopDailyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sendDailyNonVoters') ScriptApp.deleteTrigger(t);
  });
}
