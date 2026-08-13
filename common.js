/* 公共工具与数据解析（不依赖 chrome API，演示环境同样可用） */
(function (global) {
  'use strict';

  var WEEKDAY_CN = ['一', '二', '三', '四', '五', '六', '日'];

  function pad2(n) {
    return n < 10 ? '0' + n : '' + n;
  }

  /* '2026-08' -> {startDay:'2026-08-01', endDay:'2026-08-31'} */
  function monthRangeStr(month) {
    var parts = month.split('-');
    var y = Number(parts[0]);
    var m = Number(parts[1]);
    var last = new Date(y, m, 0).getDate();
    return { startDay: y + '-' + pad2(m) + '-01', endDay: y + '-' + pad2(m) + '-' + pad2(last) };
  }

  function monthOf(dateStr) {
    return String(dateStr).slice(0, 7);
  }

  function todayStr() {
    var n = new Date();
    return n.getFullYear() + '-' + pad2(n.getMonth() + 1) + '-' + pad2(n.getDate());
  }

  /* '2026-08-03 08:49:00' -> '08:49' */
  function fmtTime(dtStr) {
    if (!dtStr) return '';
    var m = String(dtStr).match(/(\d{2}):(\d{2})/);
    return m ? m[1] + ':' + m[2] : '';
  }

  /*
   * 将接口响应解析为按日期索引的结构：
   * { days: { '2026-08-03': { date, level, subTitle, tasks:[{name,short,ranges:[{start,end}]}] } } }
   */
  function normalizeAttendance(resp) {
    var days = {};
    var list = (resp && resp.data && Array.isArray(resp.data.data)) ? resp.data.data : [];
    for (var i = 0; i < list.length; i++) {
      var d = list[i];
      var tasks = [];
      var taskArr = d.schdultTask || [];
      for (var t = 0; t < taskArr.length; t++) {
        var task = taskArr[t];
        var ranges = [];
        var recArr = task.records || [];
        for (var r0 = 0; r0 < recArr.length; r0++) {
          var range = { start: null, end: null };
          var recs = recArr[r0] || [];
          for (var r = 0; r < recs.length; r++) {
            var it = recs[r];
            var item = {
              type: it.type,                    /* start / end */
              actual: fmtTime(it.timeDetail),   /* 实际打卡 HH:mm */
              actualFull: it.timeDetail || '',
              planned: fmtTime(it.shiftTime),   /* 计划时间 HH:mm */
              exception: it.exception || 'normal',
              desc: it.exceptionDesc || '',
              noSign: it.displayNoSign === 1
            };
            if (it.type === 'start' && !range.start) range.start = item;
            else if (it.type === 'end' && !range.end) range.end = item;
          }
          if (range.start || range.end) ranges.push(range);
        }
        tasks.push({ name: task.title || '', short: task.shortTitle || '', ranges: ranges });
      }
      var workflows = (d.workflow || []).map(function (w) {
        return {
          type: w.type || '',                 /* leave=请假 */
          title: w.title || '',               /* 请假类型，如「海尔年假」 */
          subTitle: w.subTitle || '',         /* 起止时间描述 */
          duration: w.duration || '',         /* 时长，如「4.00小时」 */
          applyStatus: w.applyStatus || '',   /* pass=已通过 */
          cancelled: (w.cancelRecordList || []).length > 0
        };
      });
      var badgeTips = (d.badgeTipData || []).map(function (b) {
        return { color: b.color || '', tipInfo: b.tipInfo || '', tipType: b.tipType || '' };
      });
      days[d.day] = {
        date: d.day,
        level: d.titleLevel || 'rest',
        subTitle: d.subTitle || '',
        tasks: tasks,
        workflows: workflows,
        badgeTips: badgeTips
      };
    }
    return { days: days };
  }

  /* 解析「4.00小时」-> 4.0；解析失败返回 null */
  function parseDurationHours(duration) {
    if (!duration) return null;
    var m = String(duration).match(/(\d+(?:\.\d+)?)\s*小时/);
    return m ? Number(m[1]) : null;
  }

  /* 从请假描述「MM-DD HH:mm 至 MM-DD HH:mm」计算跨度小时；解析失败返回 null */
  function parseSubtitleHours(sub) {
    if (!sub) return null;
    var m = String(sub).match(/(\d{1,2}):(\d{2})\s*至\s*(\d{1,2}):(\d{2})/);
    if (!m) return null;
    var start = Number(m[1]) * 60 + Number(m[2]);
    var end = Number(m[3]) * 60 + Number(m[4]);
    if (end <= start) return null;
    return (end - start) / 60;
  }

  /* 有效请假（已通过且未撤销） */
  function activeLeaves(day) {
    var out = [];
    var list = (day && day.workflows) || [];
    for (var i = 0; i < list.length; i++) {
      var w = list[i];
      if (w.type === 'leave' && w.applyStatus === 'pass' && !w.cancelled) out.push(w);
    }
    return out;
  }

  /* 是否有有效请假（任意时长） */
  function hasActiveLeave(day) {
    return activeLeaves(day).length > 0;
  }

  /* 'YYYY-MM-DD' 是否为周六/周日 */
  function isWeekendDate(dateStr) {
    if (!dateStr) return false;
    var p = String(dateStr).split('-').map(Number);
    if (p.length < 3) return false;
    var wd = new Date(p[0], p[1] - 1, p[2]).getDay();
    return wd === 0 || wd === 6;
  }

  /*
   * 整天请假判定：有效请假且时长 >= 8 小时（跨整天）
   * 仅用于详情里「整天/非整天」标记展示，不影响统计口径
   * 优先用 duration 字段，缺失时用 subTitle 起止跨度兜底
   */
  function isFullDayLeave(day) {
    var leaves = activeLeaves(day);
    for (var i = 0; i < leaves.length; i++) {
      var hours = parseDurationHours(leaves[i].duration);
      if (hours === null) hours = parseSubtitleHours(leaves[i].subTitle);
      if (hours !== null && hours >= 8) return true;
    }
    return false;
  }

  /* 该天的请假展示信息 */
  function leaveView(day) {
    var leaves = activeLeaves(day);
    if (leaves.length === 0) return { hasLeave: false, fullDay: false, types: [], detail: [] };
    var types = [];
    var fullDay = isFullDayLeave(day);
    var detail = leaves.map(function (w) {
      return { title: w.title, subTitle: w.subTitle, duration: w.duration, fullDay: fullDay };
    });
    for (var i = 0; i < leaves.length; i++) {
      var t = leaves[i].title || '请假';
      if (types.indexOf(t) === -1) types.push(t);
    }
    return { hasLeave: true, fullDay: fullDay, types: types, detail: detail };
  }

  /*
   * 计算某天的展示状态与打卡时间
   * status: normal / exception / missing / partial(上班中) / pending(待打卡) / leave(有请假) / rest / none
   */
  function dayView(day) {
    var none = { status: 'none', statusText: '无数据', start: '', end: '', startFull: '', endFull: '', planned: '', desc: '', leaveInfo: null };
    if (!day) return none;
    var lv = leaveView(day);

    /* 有请假（任意时长）即展示请假类型，不看打卡 */
    if (lv.hasLeave) {
      return {
        status: 'leave', statusText: lv.types.join('/'),
        start: '', end: '', startFull: '', endFull: '', planned: '',
        desc: lv.types.join('/'), leaveInfo: lv
      };
    }

    if (day.level === 'rest') {
      return { status: 'rest', statusText: '休息', start: '', end: '', startFull: '', endFull: '', planned: '', desc: '', leaveInfo: lv.hasLeave ? lv : null };
    }
    var ranges = [];
    for (var t = 0; t < day.tasks.length; t++) {
      for (var r = 0; r < day.tasks[t].ranges.length; r++) {
        ranges.push(day.tasks[t].ranges[r]);
      }
    }
    var today = todayStr();
    var dateStr = day.date || '';

    /* 没有任何打卡记录：未来/今天 -> 待打卡；过去 -> 缺卡 */
    if (ranges.length === 0) {
      if (dateStr >= today) {
        return { status: 'pending', statusText: '待打卡', start: '', end: '', startFull: '', endFull: '', planned: '', desc: '', leaveInfo: lv.hasLeave ? lv : null };
      }
      return { status: 'missing', statusText: '缺卡', start: '', end: '', startFull: '', endFull: '', planned: '', desc: '', leaveInfo: lv.hasLeave ? lv : null };
    }

    var start = null;
    var end = null;
    for (var i = 0; i < ranges.length; i++) {
      if (!start && ranges[i].start) start = ranges[i].start;
      if (!end && ranges[i].end) end = ranges[i].end;
    }

    var base = {
      start: start ? start.actual : '',
      end: end ? end.actual : '',
      startFull: start ? start.actualFull : '',
      endFull: end ? end.actualFull : '',
      planned: (start && start.planned) ? '计划 ' + start.planned : '',
      leaveInfo: lv.hasLeave ? lv : null
    };

    var noSign = (start && start.noSign) || (end && end.noSign) ||
      ranges.some(function (rg) { return !rg.start || !rg.end; });

    /* 只打了上班卡（未打下班卡） */
    if (start && !end) {
      if (dateStr >= today) {
        return Object.assign({ status: 'partial', statusText: '上班中', desc: '上班中' }, base);
      }
      return Object.assign({ status: 'missing', statusText: '缺卡', desc: '缺卡' }, base);
    }

    var status = 'normal';
    var statusText = '正常';
    var exStart = start ? start.exception : 'normal';
    var exEnd = end ? end.exception : 'normal';
    if (noSign) {
      status = 'missing';
      statusText = '缺卡';
    } else if (exStart !== 'normal' || exEnd !== 'normal') {
      status = 'exception';
      statusText = (start && start.desc && start.desc !== '正常') ? start.desc : ((end && end.desc) || '异常');
    }

    return Object.assign({ status: status, statusText: statusText, desc: statusText }, base);
  }

  /* 生成某月的日历格子（周一开头），不足/多出的补 null */
  function calcGrid(year, month) {
    var first = new Date(year, month - 1, 1);
    var offset = (first.getDay() + 6) % 7; /* 周一=0 */
    var lastDay = new Date(year, month, 0).getDate();
    var cells = [];
    for (var i = 0; i < offset; i++) cells.push(null);
    for (var d = 1; d <= lastDay; d++) cells.push(d);
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }

  /* 'HH:mm' -> 当日分钟数 */
  function hmToMin(t) {
    if (!t) return null;
    var m = String(t).match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  }

  /*
   * 月度工时汇总（工时 = 下班打卡 - 上班打卡，不扣午休）：
   * 周六/周日、休息日、有请假的天一律不计入
   * workDays      出勤天数（工作日打过上班卡的天，含迟到）
   * totalMinutes  累计工时（仅统计上下班卡完整的工作日）
   * avgMinutes    平均工时 = totalMinutes / 完整工作日数
   * lateCount     迟到次数（记录级别）
   * earlyCount    早退次数（记录级别）
   * missingCount  缺卡天数（工作日有排班但无完整打卡）
   * leaveDays     请假天数（任意时长，不计入工时/出勤/缺卡）
   * leaveTypes    请假类型 -> 天数，如 {海尔年假: 1}
   */
  function monthSummary(days) {
    var totalMinutes = 0;
    var fullDays = 0;
    var workDays = 0;
    var lateCount = 0;
    var earlyCount = 0;
    var missingCount = 0;
    var leaveDays = 0;
    var leaveTypes = {};
    var today = todayStr();
    var keys = days ? Object.keys(days) : [];
    for (var i = 0; i < keys.length; i++) {
      var day = days[keys[i]];
      var dateStr = day.date || '';

      /* 周六/周日、休息日：不计入日均工时 */
      if (day.level === 'rest' || isWeekendDate(dateStr)) continue;

      /* 有请假（任意时长）：不计入工时/出勤/缺卡，计入请假汇总 */
      if (hasActiveLeave(day)) {
        leaveDays++;
        var lv = leaveView(day);
        for (var li = 0; li < lv.types.length; li++) {
          leaveTypes[lv.types[li]] = (leaveTypes[lv.types[li]] || 0) + 1;
        }
        continue;
      }

      var hasStart = false;
      var hasFull = false;
      var dayMinutes = 0;
      var taskArr = day.tasks || [];
      for (var t = 0; t < taskArr.length; t++) {
        var task = taskArr[t];
        var ranges = task.ranges || [];
        for (var r = 0; r < ranges.length; r++) {
          var rg = ranges[r];
          if (!rg.start) continue;
          hasStart = true;
          if (rg.start.exception === 'late' || (rg.start.desc && rg.start.desc.indexOf('迟') !== -1)) lateCount++;
          if (rg.end) {
            if (rg.end.exception === 'early' || (rg.end.desc && rg.end.desc.indexOf('早退') !== -1)) earlyCount++;
            var s = hmToMin(rg.start.actual);
            var e = hmToMin(rg.end.actual);
            if (s !== null && e !== null && e > s) {
              dayMinutes += (e - s);
              hasFull = true;
            }
          }
        }
      }
      if (hasStart) workDays++;
      if (hasFull) {
        fullDays++;
        totalMinutes += Math.max(dayMinutes, 0);
      } else if (dateStr < today && day.tasks.length > 0) {
        var anyRange = day.tasks.some(function (tk) { return (tk.ranges || []).length > 0; });
        if (anyRange) missingCount++;
      }
    }
    return {
      workDays: workDays,
      fullDays: fullDays,
      totalMinutes: totalMinutes,
      avgMinutes: fullDays > 0 ? totalMinutes / fullDays : 0,
      lateCount: lateCount,
      earlyCount: earlyCount,
      missingCount: missingCount,
      leaveDays: leaveDays,
      leaveTypes: leaveTypes
    };
  }

  function fmtHours(minutes) {
    var h = minutes / 60;
    return (Math.round(h * 10) / 10).toFixed(1) + 'h';
  }

  global.Attendance = {
    WEEKDAY_CN: WEEKDAY_CN,
    pad2: pad2,
    monthRangeStr: monthRangeStr,
    monthOf: monthOf,
    todayStr: todayStr,
    fmtTime: fmtTime,
    normalizeAttendance: normalizeAttendance,
    dayView: dayView,
    calcGrid: calcGrid,
    hmToMin: hmToMin,
    monthSummary: monthSummary,
    fmtHours: fmtHours,
    activeLeaves: activeLeaves,
    hasActiveLeave: hasActiveLeave,
    isWeekendDate: isWeekendDate,
    isFullDayLeave: isFullDayLeave,
    leaveView: leaveView
  };
})(typeof window !== 'undefined' ? window : globalThis);
