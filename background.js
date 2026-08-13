/* 后台 Service Worker：抓取 Cookie、调用考勤接口、缓存数据、缺卡提醒 */
importScripts('common.js');

var DOMAIN = 'mytimenew.haier.net';
var API_BASE = 'https://' + DOMAIN + '/forward_webfront/api/time-card/app/myAttendDataToSort';
var STORE_KEY = 'attendance_cache';
var REMIND_KEY = 'remind_state';
var SITE_URL = 'https://' + DOMAIN + '/single/pub/index.html?lang=zh-CN';
var ALARM_NAME = 'attend-daily-check';

function genReqId() {
  var chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  var s = '';
  for (var i = 0; i < 23; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

/* 从浏览器 Cookie 中拼出鉴权用的 Cookie 头 */
async function buildCookieHeader() {
  var cookies = await chrome.cookies.getAll({ domain: DOMAIN });
  var parts = [];
  for (var i = 0; i < cookies.length; i++) {
    parts.push(cookies[i].name + '=' + cookies[i].value);
  }
  return parts.join('; ');
}

/* 调用考勤接口，返回原始 JSON */
async function fetchAttendance(month) {
  var range = Attendance.monthRangeStr(month);
  var cookie = await buildCookieHeader();
  var reqId = genReqId();
  var uid = (cookie.match(/_u2uid_=([^;]+)/) || [])[1] || '';
  var eid = (cookie.match(/_u2eid_=([^;]+)/) || [])[1] || '';
  var trace = reqId + ((uid || eid) ? '_' + uid + '_' + eid : '');

  var res = await fetch(API_BASE + '?traceId=' + encodeURIComponent(trace), {
    method: 'POST',
    headers: {
      'Accept': 'application/json, text/plain, */*',
      'Content-Type': 'application/json;charset=UTF-8',
      'Cookie': cookie,
      'Origin': 'https://' + DOMAIN,
      'Referer': 'https://' + DOMAIN + '/single/pub/index.html?lang=zh-CN',
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36',
      'Wq-Build-Tag': 'release-2.36.0.0127.1-web-haier',
      'Wq-Req-Id': reqId,
      'sec-ch-ua': '"Not=A?Brand";v="99", "Google Chrome";v="151", "Chromium";v="151"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"macOS"'
    },
    body: JSON.stringify({ startDay: range.startDay, endDay: range.endDay, eid: null })
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

/* 同步某个月份：抓取 -> 解析 -> 缓存 */
async function syncMonth(month) {
  var raw = await fetchAttendance(month);
  if (raw && raw.code !== undefined && raw.code !== 0) {
    throw new Error((raw.msg || '') || ('接口返回 code=' + raw.code));
  }
  var normalized = Attendance.normalizeAttendance(raw);
  var cache = await chrome.storage.local.get(STORE_KEY);
  var map = cache[STORE_KEY] || {};
  map[month] = { month: month, days: normalized.days, updatedAt: Date.now() };
  await chrome.storage.local.set({ [STORE_KEY]: map });
  return map[month];
}

function currentMonth() {
  var now = new Date();
  return now.getFullYear() + '-' + Attendance.pad2(now.getMonth() + 1);
}

/* 'YYYY-MM-DD' 偏移 delta 天 */
function shiftDateStr(dateStr, delta) {
  var p = String(dateStr).split('-').map(Number);
  var d = new Date(p[0], p[1] - 1, p[2] + delta);
  return d.getFullYear() + '-' + Attendance.pad2(d.getMonth() + 1) + '-' + Attendance.pad2(d.getDate());
}

/* 确保本月（月初时还有上月）数据已同步到最新 */
async function ensureRecentMonthsSync() {
  var months = [currentMonth()];
  var today = Attendance.todayStr();
  if (Number(today.slice(8)) <= 3) {
    var p = today.split('-').map(Number);
    var prev = new Date(p[0], p[1] - 2, 1);
    months.push(prev.getFullYear() + '-' + Attendance.pad2(prev.getMonth() + 1));
  }
  for (var i = 0; i < months.length; i++) {
    try {
      await syncMonth(months[i]);
    } catch (e) {
      /* 单个月份失败不阻塞，用缓存判断 */
    }
  }
}

/* 查找近三天（前天/昨天/今天）的缺卡日期 */
async function findMissingInLast3Days() {
  await ensureRecentMonthsSync();
  var cache = (await chrome.storage.local.get(STORE_KEY))[STORE_KEY] || {};
  var today = Attendance.todayStr();
  var missing = [];
  for (var i = 2; i >= 0; i--) {
    var ds = shiftDateStr(today, -i);
    var month = ds.slice(0, 7);
    var entry = cache[month];
    if (!entry || !entry.days[ds]) continue;
    var v = Attendance.dayView(entry.days[ds]);
    if (v.status === 'missing') missing.push(ds);
  }
  return missing;
}

/* 检查近三天缺卡并发送浏览器通知；同一天同一批缺卡只提醒一次 */
async function checkAndNotify() {
  var missing;
  try {
    missing = await findMissingInLast3Days();
  } catch (e) {
    return;
  }
  if (!missing.length) return;

  var st = (await chrome.storage.local.get(REMIND_KEY))[REMIND_KEY] || {};
  var today = Attendance.todayStr();
  if (st.date === today && JSON.stringify(st.days) === JSON.stringify(missing)) return; /* 已提醒过 */

  chrome.notifications.create('attend-missing', {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon128.png'),
    title: '海尔考勤提醒：近三天存在缺卡',
    message: '缺卡日期：' + missing.map(function (d) { return d.slice(5); }).join('、') + '，请尽快补卡处理',
    priority: 2
  });
  await chrome.storage.local.set({ [REMIND_KEY]: { date: today, days: missing } });
}

/* 每日定时检查（每天 09:30 后首次，之后每 24h） */
function setupDailyAlarm() {
  chrome.alarms.get(ALARM_NAME, function (a) {
    if (a) return;
    var now = new Date();
    var next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 30, 0, 0);
    chrome.alarms.create(ALARM_NAME, { when: next.getTime(), periodInMinutes: 1440 });
  });
}

/* 弹出页请求同步 */
chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg || msg.type !== 'SYNC') return;
  var month = msg.month || currentMonth();
  syncMonth(month)
    .then(function (entry) {
      sendResponse({ ok: true, month: entry.month, updatedAt: entry.updatedAt });
      /* 打开考勤网站等场景：顺带检查缺卡提醒 */
      checkAndNotify().catch(function () {});
    })
    .catch(function (err) {
      sendResponse({ ok: false, month: month, error: String((err && err.message) || err) });
    });
  return true; /* 异步响应 */
});

/* Cookie 变化（如重新登录）后自动同步当前月份，节流 10 秒 */
var lastAutoSync = 0;
chrome.cookies.onChanged.addListener(function (info) {
  if (!info || !info.cookie || info.cookie.domain.indexOf(DOMAIN) === -1) return;
  var now = Date.now();
  if (now - lastAutoSync < 10000) return;
  lastAutoSync = now;
  syncMonth(currentMonth()).catch(function () {});
});

/* 浏览器启动时：拉取最近数据并检查缺卡 */
chrome.runtime.onStartup.addListener(function () {
  setupDailyAlarm();
  checkAndNotify().catch(function () {});
});

/* 安装/更新时初始化每日定时 */
chrome.runtime.onInstalled.addListener(function () {
  setupDailyAlarm();
});

/* 每日定时触发 */
chrome.alarms.onAlarm.addListener(function (a) {
  if (a.name === ALARM_NAME) {
    checkAndNotify().catch(function () {});
  }
});

/* 点击通知 -> 打开考勤网站 */
chrome.notifications.onClicked.addListener(function (id) {
  if (id !== 'attend-missing') return;
  chrome.tabs.create({ url: SITE_URL });
});
