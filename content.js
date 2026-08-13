/* 打开考勤网站时自动触发后台同步（当前月份） */
(function () {
  try {
    var p = chrome.runtime.sendMessage({ type: 'SYNC' });
    if (p && p.catch) p.catch(function () {});
  } catch (e) {
    /* 忽略：可能发生在扩展尚未就绪时 */
  }
})();
