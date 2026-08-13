/* 弹出页逻辑：日历渲染 + 数据同步（支持非扩展环境的演示模式） */
(function () {
  'use strict';

  var IS_EXT = typeof chrome !== 'undefined' && !!chrome.runtime && !!chrome.runtime.id;
  var STORE_KEY = 'attendance_cache';

  var state = {
    month: currentMonthStr(),
    days: null,      /* 当前月份的 days 映射 */
    updatedAt: 0,
    selected: null,
    isDemo: !IS_EXT,
    loading: false
  };

  /* ---------- 基础 ---------- */

  function currentMonthStr() {
    var now = new Date();
    return now.getFullYear() + '-' + Attendance.pad2(now.getMonth() + 1);
  }

  function shiftMonth(month, delta) {
    var p = month.split('-');
    var d = new Date(Number(p[0]), Number(p[1]) - 1 + delta, 1);
    return d.getFullYear() + '-' + Attendance.pad2(d.getMonth() + 1);
  }

  function dateStrOf(month, dayNum) {
    return month + '-' + Attendance.pad2(dayNum);
  }

  function el(tag, cls, html) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (html !== undefined) node.innerHTML = html;
    return node;
  }

  /* ---------- 存储 / 同步 ---------- */

  function loadCache(month) {
    if (!IS_EXT) return Promise.resolve(null);
    return chrome.storage.local.get(STORE_KEY).then(function (cache) {
      var map = cache[STORE_KEY] || {};
      return map[month] || null;
    });
  }

  function syncMonth(month) {
    return new Promise(function (resolve, reject) {
      chrome.runtime.sendMessage({ type: 'SYNC', month: month }, function (resp) {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        if (resp && resp.ok) return resolve(resp);
        reject(new Error((resp && resp.error) || '同步失败'));
      });
    });
  }

  /* ---------- 演示数据 ---------- */

  function makeDemoDays(month) {
    var range = Attendance.monthRangeStr(month);
    var days = {};
    var start = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1);
    var seed = 7;
    function rnd() { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; }
    function fmt2(n) { return n < 10 ? '0' + n : '' + n; }

    for (var dayNum = 1; dayNum <= Number(range.endDay.slice(8)); dayNum++) {
      var d = new Date(start.getFullYear(), start.getMonth(), dayNum);
      var wd = (d.getDay() + 6) % 7; /* 周一=0 */
      var dateKey = dateStrOf(month, dayNum);
      var isWeekend = wd >= 5;

      /* 演示：固定两天请假 —— 8/14 整天年假、8/17 半天年假 */
      if (!isWeekend && dayNum === 14) {
        days[dateKey] = {
          date: dateKey, level: 'sch_shift', subTitle: '',
          tasks: [],
          workflows: [{ type: 'leave', title: '海尔年假', subTitle: dateKey + ' 09:00 至 ' + dateKey + ' 18:00', duration: '9.00小时', applyStatus: 'pass', cancelled: false }],
          badgeTips: [{ color: '#4F70FE', tipInfo: '海尔年假', tipType: 'leave' }]
        };
        continue;
      }
      if (!isWeekend && dayNum === 17) {
        var halfEnd = '13:30';
        var halfDay = {
          date: dateKey, level: 'sch_shift', subTitle: '出勤',
          tasks: [{
            name: '弹性09:00-18:00（早来早走半小时，午饭+午休1小时）',
            short: '弹性',
            ranges: [{
              start: { type: 'start', actual: '08:40', actualFull: dateKey + ' 08:40:00', planned: '09:00', exception: 'normal', desc: '正常', noSign: false },
              end: { type: 'end', actual: halfEnd, actualFull: dateKey + ' ' + halfEnd + ':00', planned: '13:00', exception: 'normal', desc: '正常', noSign: false }
            }]
          }],
          workflows: [{ type: 'leave', title: '海尔年假', subTitle: dateKey + ' 14:00 至 ' + dateKey + ' 18:00', duration: '4.00小时', applyStatus: 'pass', cancelled: false }],
          badgeTips: [{ color: '#4F70FE', tipInfo: '海尔年假', tipType: 'leave' }]
        };
        days[dateKey] = halfDay;
        continue;
      }

      if (isWeekend || rnd() < 0.06) {
        days[dateKey] = { date: dateKey, level: 'rest', subTitle: '', tasks: [], workflows: [], badgeTips: [] };
        continue;
      }

      var late = rnd() < 0.12;
      var missing = !late && rnd() < 0.05;
      var startMin = 8 * 60 + 45 + Math.floor(rnd() * 40);
      var endMin = 18 * 60 + 5 + Math.floor(rnd() * 70);
      var startTime = fmt2(Math.floor(startMin / 60)) + ':' + fmt2(startMin % 60);
      var endTime = fmt2(Math.floor(endMin / 60)) + ':' + fmt2(endMin % 60);

      var startRec = {
        type: 'start', actual: startTime, actualFull: dateKey + ' ' + startTime + ':00',
        planned: '09:00', exception: 'normal', desc: '正常', noSign: false
      };
      var endRec = {
        type: 'end', actual: endTime, actualFull: dateKey + ' ' + endTime + ':00',
        planned: '18:00', exception: 'normal', desc: '正常', noSign: false
      };

      if (missing) {
        startRec.actual = '';
        startRec.actualFull = '';
        startRec.noSign = true;
      } else if (late) {
        startRec.exception = 'late';
        startRec.desc = '迟到';
        startRec.actual = '09:' + fmt2(10 + Math.floor(rnd() * 45));
        startRec.actualFull = dateKey + ' ' + startRec.actual + ':00';
      }

      days[dateKey] = {
        date: dateKey,
        level: 'sch_shift',
        subTitle: '出勤',
        tasks: [{
          name: '弹性09:00-18:00（早来早走半小时，午饭+午休1小时）',
          short: '弹性',
          ranges: [{ start: startRec, end: endRec }]
        }],
        workflows: [],
        badgeTips: []
      };
    }
    return days;
  }

  /* ---------- 渲染 ---------- */

  function setStatus(text) {
    document.getElementById('syncStatus').textContent = text;
  }

  function render() {
    var month = state.month;
    var sum = Attendance.monthSummary(state.days || {});
    var chipHtml = '';
    if (sum.fullDays > 0) {
      chipHtml = '<span class="sum-chip" id="sumChip" title="点击查看明细">工时 ' +
        Attendance.fmtHours(sum.totalMinutes) + ' · 日均 ' +
        Attendance.fmtHours(sum.avgMinutes) + '</span>';
    }
    var leaveChipHtml = '';
    var leaveTypesArr = Object.keys(sum.leaveTypes || {});
    if (sum.leaveDays > 0 && leaveTypesArr.length) {
      var leaveTxt = leaveTypesArr.map(function (k) { return k + ' ' + sum.leaveTypes[k] + '天'; }).join('、');
      leaveChipHtml = '<span class="leave-chip" id="leaveChip" title="点击查看明细">' + leaveTxt + '</span>';
    }
    document.getElementById('monthLabel').innerHTML =
      month.replace('-', ' 年 ') + ' 月' + (state.isDemo ? '<span class="demo-badge">演示数据</span>' : '');
    var chipsRow = document.getElementById('chipsRow');
    chipsRow.innerHTML = chipHtml + leaveChipHtml;

    var chip = document.getElementById('sumChip');
    if (chip) {
      chip.addEventListener('click', function (e) {
        e.stopPropagation();
        toast('出勤 ' + sum.workDays + ' 天 · 工时 ' + Attendance.fmtHours(sum.totalMinutes) +
          ' · 日均 ' + Attendance.fmtHours(sum.avgMinutes) +
          '　迟到 ' + sum.lateCount + ' · 早退 ' + sum.earlyCount + ' · 缺卡 ' + sum.missingCount +
          ' · 请假 ' + sum.leaveDays + ' 天');
      });
    }
    var lchip = document.getElementById('leaveChip');
    if (lchip) {
      lchip.addEventListener('click', function (e) {
        e.stopPropagation();
        toast('本月请假 ' + sum.leaveDays + ' 天：' + leaveTxt);
      });
    }

    var p = month.split('-');
    var year = Number(p[0]);
    var m = Number(p[1]);
    var cells = Attendance.calcGrid(year, m);
    var grid = document.getElementById('grid');
    grid.innerHTML = '';
    var todayKey = currentMonthStr() + '-' + Attendance.pad2(new Date().getDate());

    cells.forEach(function (dayNum, idx) {
      if (!dayNum) {
        grid.appendChild(el('div', 'day empty'));
        return;
      }
      var dateKey = dateStrOf(month, dayNum);
      var day = state.days ? state.days[dateKey] : null;
      var view = Attendance.dayView(day);

      var cls = 'day';
      if ((idx % 7) >= 5) cls += ' weekend';
      if (dateKey === todayKey) cls += ' today';
      if (view.status === 'none') cls += ' no-data';
      if (state.selected === dateKey) cls += ' selected';

      var timesHtml;
      if (view.status === 'leave') {
        /* 请假天：显示请假类型 + 实际打卡时间（若有） */
        var rg = day && day.tasks && day.tasks[0] && day.tasks[0].ranges[0];
        var actual = '';
        if (rg) {
          var s = rg.start ? rg.start.actual : '';
          var e = rg.end ? rg.end.actual : '';
          actual = (s && e) ? (s + ' - ' + e) : (s || e);
        }
        timesHtml = '<span class="status st-leave">' + view.statusText + '</span>' +
          (actual ? '<span class="actual">' + actual + '</span>' : '');
      } else if (view.status === 'rest') {
        timesHtml = '<span class="status st-rest">休</span>';
      } else if (view.status === 'pending') {
        timesHtml = '<span class="status st-pending">待打卡</span>';
      } else if (view.status === 'none') {
        timesHtml = '<span class="status st-none">' + view.statusText + '</span>';
      } else if (view.status === 'partial') {
        timesHtml =
          (view.start ? '<span class="up">&#8593;' + view.start + '</span><br>' : '') +
          '<span class="status st-partial">上班中</span>';
      } else if (view.status === 'missing') {
        timesHtml = '<span class="status st-missing">缺卡</span>';
      } else if (view.status === 'exception') {
        timesHtml =
          (view.start ? '<span class="up">&#8593;' + view.start + '</span><br>' : '') +
          (view.end ? '<span class="down">&#8595;' + view.end + '</span>' : '') +
          '<span class="status st-exception">' + view.statusText + '</span>';
      } else {
        timesHtml =
          (view.start ? '<span class="up">&#8593;' + view.start + '</span><br>' : '') +
          (view.end ? '<span class="down">&#8595;' + view.end + '</span>' : '') +
          '<span class="status st-normal">正常</span>';
      }

      var cell = el('div', cls);
      cell.appendChild(el('span', 'date', String(dayNum)));
      cell.appendChild(el('span', 'times', timesHtml));
      cell.addEventListener('click', function () {
        state.selected = state.selected === dateKey ? null : dateKey;
        render();
        renderDetail(dateKey);
      });
      grid.appendChild(cell);
    });

    renderDetail(state.selected);
    var foot = document.getElementById('footInfo');
    if (state.updatedAt) {
      var t = new Date(state.updatedAt);
      foot.textContent = '更新于 ' + t.getHours() + ':' + Attendance.pad2(t.getMinutes());
    } else if (state.isDemo) {
      foot.textContent = '演示模式：非扩展环境';
    } else {
      foot.textContent = '';
    }
  }

  function renderDetail(dateKey) {
    var box = document.getElementById('detail');
    if (!dateKey) {
      box.classList.add('hidden');
      return;
    }
    var day = state.days ? state.days[dateKey] : null;
    var view = Attendance.dayView(day);
    document.getElementById('detailTitle').innerHTML =
      dateKey + ' <span class="st-badge st-' + view.status + '">' + view.statusText + '</span>';
    var body = document.getElementById('detailBody');
    body.innerHTML = '';

    var lv = view.leaveInfo || null;

    if (lv && lv.fullDay) {
      /* 整天请假：只展示请假信息 */
      lv.detail.forEach(function (w) {
        body.appendChild(buildLeaveRow(w));
      });
    } else if (lv && lv.hasLeave) {
      /* 半天假：请假信息 + 实际打卡时间（紧凑） */
      lv.detail.forEach(function (w) {
        body.appendChild(buildLeaveRow(w));
      });
      body.appendChild(buildActualRow(day));
    } else if (!day || day.level === 'rest') {
      body.appendChild(el('div', 'rest-note', day && day.level === 'rest' ? '休息日' : '当天无考勤数据'));
    } else if (day.tasks.length === 0) {
      body.appendChild(el('div', 'rest-note', '未排班'));
    } else {
      day.tasks.forEach(function (task) {
        task.ranges.forEach(function (rg) {
          var row = el('div', 'task-row');
          row.appendChild(el('span', 'task-name', task.name || task.short));
          var t = el('span', 'task-times');
          var parts = [];
          if (rg.start) {
            parts.push('上班 ' + (rg.start.actual || '--') + ' <span class="sub">' + rg.start.desc + '</span>');
          }
          if (rg.end) {
            parts.push('下班 ' + (rg.end.actual || '--') + ' <span class="sub">' + rg.end.desc + '</span>');
          }
          t.innerHTML = parts.join('　');
          row.appendChild(t);
          body.appendChild(row);
        });
      });
    }
    box.classList.remove('hidden');
  }

  /* 详情中的请假行（紧凑） */
  function buildLeaveRow(w) {
    var row = el('div', 'leave-row');
    row.appendChild(el('span', 'leave-tag', w.title));
    var meta = (w.subTitle || '') + (w.duration ? '　' + w.duration : '') +
      '　' + (w.fullDay ? '整天' : '非整天');
    row.appendChild(el('span', 'leave-meta', meta));
    return row;
  }

  /* 半天假时只显示实际打卡（省略班次名） */
  function buildActualRow(day) {
    var row = el('div', 'task-row');
    row.appendChild(el('span', 'task-name', '实际打卡'));
    var rg = (day.tasks[0] && day.tasks[0].ranges[0]) || {};
    var t = el('span', 'task-times');
    var parts = [];
    if (rg.start) parts.push('上班 ' + (rg.start.actual || '--') + ' <span class="sub">' + rg.start.desc + '</span>');
    if (rg.end) parts.push('下班 ' + (rg.end.actual || '--') + ' <span class="sub">' + rg.end.desc + '</span>');
    if (!rg.start && !rg.end) parts.push('无打卡');
    t.innerHTML = parts.join('　');
    row.appendChild(t);
    return row;
  }

  function toast(msg) {
    var t = document.getElementById('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(t._timer);
    t._timer = setTimeout(function () { t.classList.add('hidden'); }, 3200);
  }

  /* ---------- 数据加载 ---------- */

  function applyData(month, days, updatedAt) {
    if (month !== state.month) return; /* 已切换月份则忽略 */
    state.days = days;
    state.updatedAt = updatedAt || 0;
    render();
  }

  function loadAndRender(month, opts) {
    opts = opts || {};
    var showLoading = opts.showLoading !== false;
    if (showLoading) setStatus('同步中…');

    loadCache(month).then(function (cached) {
      if (cached && !state.isDemo) {
        applyData(month, cached.days, cached.updatedAt);
        if (showLoading) setStatus('已缓存 · 自动刷新');
      } else if (state.isDemo) {
        applyData(month, makeDemoDays(month), 0);
        setStatus('演示模式（未安装扩展环境）');
        return;
      }
      /* 扩展环境下始终请求一次后台同步，确保最新 */
      if (IS_EXT) {
        syncMonth(month).then(function () {
          return loadCache(month);
        }).then(function (fresh) {
          if (fresh) {
            applyData(month, fresh.days, fresh.updatedAt);
            setStatus('数据已更新');
          }
        }).catch(function (err) {
          if (!cached) {
            setStatus('同步失败：' + String(err && err.message || err).slice(0, 46));
            toast('同步失败：' + String(err && err.message || err));
            render();
          } else {
            setStatus('刷新失败，展示缓存数据');
            toast('刷新失败：' + String(err && err.message || err));
          }
        });
      }
    });
  }

  /* ---------- 事件 ---------- */

  document.getElementById('btnPrev').addEventListener('click', function () {
    state.month = shiftMonth(state.month, -1);
    state.selected = null;
    state.days = null;
    loadAndRender(state.month);
  });

  document.getElementById('btnNext').addEventListener('click', function () {
    state.month = shiftMonth(state.month, 1);
    state.selected = null;
    state.days = null;
    loadAndRender(state.month);
  });

  document.getElementById('btnToday').addEventListener('click', function () {
    state.month = currentMonthStr();
    state.selected = null;
    state.days = null;
    loadAndRender(state.month);
  });

  document.getElementById('btnRefresh').addEventListener('click', function () {
    if (state.isDemo) { toast('演示模式无需刷新'); return; }
    loadAndRender(state.month);
  });

  /* ---------- 启动 ---------- */

  loadAndRender(state.month, { showLoading: true });
})();
