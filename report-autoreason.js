/* ============================================================
   report-autoreason.js — 日報「系統判斷」欄：自動寫出 Online 不滿的原因
   第一階段：跟表單上原本的公式欄並排跑，確認準確度後再取代「狀況說明」。

   觸發條件（沿用表單公式）：
     Online Busy < 7:20  或  Online Busy Away < 9:00
     有請假時數（班表 病假4 等）→ 兩個門檻都扣掉請假時數
   原因（依序串接，用「+」連起來）：
     晚上線(09:00:48)   當日第一筆非 offline 狀態晚於應上線時間 ≤ 60 秒
     遲到(09:03:12)     同上，> 60 秒
     IHS異常離線         第一筆上線之後、最後一筆上線之前出現 offline（任何長度），且落在上班時段內
     早下線(17:59:40)   最後一筆上線狀態的結束時間早於應下線時間 ≤ 60 秒
     早退(17:40:00)     同上，> 60 秒
     休息超時(+0:04:07) 休息 > 40 分；用餐超時(+0:01:02) 用餐 > 60 分
     外撥*N / 訓練:(mmdd公告) / 諮詢*()   沿用表單公式
     待確認              觸發了但找不到原因，或扣掉已知原因後仍差 > 60 秒
   另外：第一筆上線狀態是 online for case → 加註「亂切(首筆文書)」（不論時數是否不滿）

   上班時段固定 09:00–18:00；班表為部分請假（例：病假4，備註 9-13）時，
   扣掉備註裡的時段後再算應上線／應下線時間。
   依賴：engine.js（state / toDate / classifyStatusRow / secToHMS）、schedule.js（ScheduleFill.info）
   ============================================================ */
(function(){
  const DAY_START = 9 * 3600, DAY_END = 18 * 3600;
  const NEED_A = 7 * 3600 + 20 * 60;      // Online Busy 門檻
  const NEED_B = 9 * 3600;                // Online Busy Away 門檻
  const BREAK_LIMIT = 40 * 60, MEAL_LIMIT = 60 * 60;
  const GRACE = 60;                       // 晚上線／早下線的容許秒數，超過算遲到／早退
  const OFFLINE = 'offline', CASE = 'online for case';

  const pad = n=> String(n).padStart(2,'0');
  const ymd = d=> `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
  const sod = d=> d.getHours()*3600 + d.getMinutes()*60 + d.getSeconds();       // 當日第幾秒
  const clock = s=> `${pad(Math.floor(s/3600))}:${pad(Math.floor(s%3600/60))}:${pad(s%60)}`;
  const hmsToSec = v=>{
    const m = String(v||'').trim().match(/^(\d+):(\d{2}):(\d{2})$/);
    return m ? (+m[1])*3600 + (+m[2])*60 + (+m[3]) : 0;
  };
  const norm = s=> String(s||'').toLowerCase().split(',').map(x=>x.trim()).filter(Boolean).sort().join(',');

  /* ---------- 班表：請假時數與時段 ---------- */
  // 回傳 {hours, ranges:[[s,e],...], full}；不是請假回傳 null
  function parseLeave(status, note){
    const s = String(status||'').trim();
    if(!/休|假/.test(s)) return null;
    const m = s.match(/(\d+(?:\.\d+)?)/);
    const hours = m ? parseFloat(m[1]) : 8;           // 只寫「休」= 整天
    if(hours >= 8) return {hours, ranges:[], full:true};
    const ranges = [];
    const re = /(\d{1,2})(?:[:：](\d{2}))?\s*[-~～－–至到]\s*(\d{1,2})(?:[:：](\d{2}))?/g;
    let x;
    while((x = re.exec(String(note||'')))){
      let h1 = +x[1], h2 = +x[3];
      if(h1 < 8) h1 += 12;                            // 1-6 → 13-18
      if(h2 < 8 || h2 <= h1) h2 += 12;
      const a = h1*3600 + (+x[2]||0)*60, b = h2*3600 + (+x[4]||0)*60;
      if(b > a) ranges.push([Math.max(a, DAY_START), Math.min(b, DAY_END)]);
    }
    return {hours, ranges, full:false};
  }

  // 用餐班別代碼（班表格子或備註）→ 用餐時段
  const MEAL_CODES = {
    A2:[11*3600+1800, 12*3600+1800], A4:[12*3600+1800, 13*3600+1800], A6:[13*3600+1800, 14*3600+1800],
    A8:[14*3600+1800, 15*3600+1800], A10:[15*3600+1800, 16*3600+1800]
  };
  function mealSlot(sched, leave){
    const m = `${sched ? sched.status : ''} ${sched ? sched.note : ''}`.toUpperCase().match(/A(10|2|4|6|8)(?!\d)/);
    if(m) return {range: MEAL_CODES['A' + m[1]], src:'A' + m[1]};
    // 沒有代碼：上午請假（請到 13:00）→ 13:00–14:00 視為用餐，14:00 才算應上線
    if(leave && leave.ranges.some(([a, b])=> a === DAY_START && b === 13*3600))
      return {range:[13*3600, 14*3600], src:'上午請假預設'};
    return null;
  }

  // 09:00–18:00 扣掉請假時段 → 應上班的區間
  function workIntervals(ranges){
    let iv = [[DAY_START, DAY_END]];
    ranges.forEach(([a, b])=>{
      const next = [];
      iv.forEach(([s, e])=>{
        if(b <= s || a >= e){ next.push([s, e]); return; }
        if(a > s) next.push([s, a]);
        if(b < e) next.push([b, e]);
      });
      iv = next;
    });
    return iv;
  }
  const overlap = (s, e, iv)=> iv.reduce((t, [a, b])=> t + Math.max(0, Math.min(e, b) - Math.max(s, a)), 0);

  /* ---------- Status Log：某人某日的狀態序列（只用有計入的筆數，尊重手動調整） ---------- */
  function buildSegments(dateStr){
    const m = state.status.map;
    const by = {};
    if(!state.status.rows.length || !m.email || !m.sub_status || !m.start_datetime) return by;
    state.status.rows.forEach(r=>{
      const email = String(r[m.email]||'').toLowerCase().trim();
      const st = toDate(r[m.start_datetime]);
      if(!email || !st || ymd(st) !== dateStr) return;
      if(!classifyStatusRow(r, m).included) return;
      const en = m.end_datetime ? toDate(r[m.end_datetime]) : null;
      const endOk = en && en.getFullYear() > 1899 && ymd(en) === dateStr;
      (by[email] = by[email] || []).push({sub:norm(r[m.sub_status]), start:sod(st), end: endOk ? sod(en) : null});
    });
    Object.values(by).forEach(seq=> seq.sort((a, b)=> a.start - b.start));
    return by;
  }

  function mostCommonDate(){
    const m = state.status.map, cnt = {};
    if(!m.start_datetime) return '';
    state.status.rows.forEach(r=>{ const d = toDate(r[m.start_datetime]); if(d) cnt[ymd(d)] = (cnt[ymd(d)]||0) + 1; });
    const top = Object.entries(cnt).sort((a, b)=> b[1] - a[1])[0];
    return top ? top[0] : '';
  }

  // 表單公式的訓練公告日：本週三（以今天為準，跟公式 TODAY() 一致）
  function trainingTag(){
    const t = new Date();
    const wd = t.getDay() || 7;                       // 週一=1 … 週日=7
    const wed = new Date(t.getFullYear(), t.getMonth(), t.getDate() - wd + 3);
    return `訓練:(${pad(wed.getMonth()+1)}${pad(wed.getDate())}公告)`;
  }

  // 病假4 + [[9h,13h]] → 病假4(9-13)；備註沒有時段就只寫假別
  function leaveTag(status, leave){
    const hm = s=>{ const h = Math.floor(s/3600), m = Math.floor(s%3600/60); return m ? `${h}:${pad(m)}` : `${h}`; };
    const rg = leave.ranges.map(([a, b])=> `${hm(a)}-${hm(b)}`).join('、');
    return rg ? `${String(status).trim()}(${rg})` : String(status).trim();
  }

  /* ---------- 單一專員 ---------- */
  function judge(row, seq, sched){
    const detail = [];
    const leave = sched ? parseLeave(sched.status, sched.note) : null;
    if(leave && leave.full) return {text:'', detail:[`班表：${sched.status}（整天休假，不判斷）`]};

    const leaveSec = leave ? leave.hours * 3600 : 0;
    const windowKnown = !leave || leave.ranges.length > 0;
    const meal = mealSlot(sched, leave);
    const iv = workIntervals((leave ? leave.ranges : []).concat(meal ? [meal.range] : []));   // 決定應上線／應下線
    const ivOff = workIntervals(leave ? leave.ranges : []);   // 判斷 IHS 異常離線：只排除請假，用餐中離線也算異常
    const expStart = iv.length ? iv[0][0] : DAY_START;
    const expEnd = iv.length ? iv[iv.length-1][1] : DAY_END;
    // 用餐落在應上班時段之外（例：上午請假 9-13、13-14 用餐、14:00 上線）→ Online Busy Away 本來就不會含這 1 小時用餐
    const mealOutside = meal && (meal.range[1] <= expStart || meal.range[0] >= expEnd);
    const needA = Math.max(0, NEED_A - leaveSec);
    const needB = Math.max(0, NEED_B - leaveSec - (mealOutside ? meal.range[1] - meal.range[0] : 0));

    const totalA = hmsToSec(row.totalA), totalB = hmsToSec(row.totalB);
    // 觸發條件跟表單公式一致（7:20 / 9:00，不扣請假）；請假本身就是一個原因，其餘原因以扣掉請假後的門檻對帳
    const shortA = totalA < NEED_A, shortB = totalB < NEED_B;
    const shortBAdj = totalB < needB;

    if(sched) detail.push(`班表：${sched.status || '（空白）'}${sched.note ? `（備註 ${sched.note}）` : ''}`);
    if(meal) detail.push(`用餐 ${clock(meal.range[0]).slice(0,5)}–${clock(meal.range[1]).slice(0,5)}（${meal.src}）`);
    if(leave) detail.push(windowKnown
      ? `請假 ${leave.hours}H，應上班 ${iv.map(([a, b])=> clock(a).slice(0,5)+'–'+clock(b).slice(0,5)).join('、')}`
      : `請假 ${leave.hours}H，但班表備註沒有時段，無法判斷晚上線／早退／離線`);
    detail.push(`Online Busy ${row.totalA}（門檻 7:20:00${leave ? `，扣請假後 ${secToHMS(needA)}` : ''}）${shortA ? '❌' : '✅'}`);
    detail.push(`Online Busy Away ${row.totalB}（門檻 9:00:00${leave ? `，扣請假後 ${secToHMS(needB)}` : ''}）${shortB ? '❌' : '✅'}`);

    const reasons = [], extra = [];
    if(leave) reasons.push(leaveTag(sched.status, leave));
    let explained = 0;
    const online = (seq || []).filter(s=> s.sub !== OFFLINE);

    if(!online.length){
      detail.push('當日沒有任何已計入的上線狀態');
    }else{
      const first = online[0], last = online[online.length-1];
      detail.push(`首筆上線 ${clock(first.start)}（${first.sub}）`);
      if(first.sub === CASE) extra.push('亂切(首筆文書)');

      if(windowKnown){
        // 晚上線／遲到
        if(first.start > expStart){
          const d = first.start - expStart;
          reasons.push(`${d <= GRACE ? '晚上線' : '遲到'}(${clock(first.start)})`);
          explained += d;
        }
        // IHS 異常離線：夾在第一筆與最後一筆上線之間、落在上班區間內的 offline
        const offs = seq.filter(s=> s.sub === OFFLINE && s.end !== null && s.start > first.start && s.start < last.start);
        let offSec = 0;
        offs.forEach(s=>{
          const o = overlap(s.start, s.end, ivOff);
          if(o > 0){ offSec += o; detail.push(`離線 ${clock(s.start)}–${clock(s.end)}（${secToHMS(s.end - s.start)}）`); }
        });
        if(offSec > 0){ reasons.push('IHS異常離線'); explained += offSec; }
        // 早下線／早退
        if(last.end === null) detail.push(`最後一筆上線（${clock(last.start)} 起）沒有有效結束時間，未判斷早退`);
        else{
          detail.push(`最後下線 ${clock(last.end)}`);
          if(last.end < expEnd){
            const d = expEnd - last.end;
            reasons.push(`${d <= GRACE ? '早下線' : '早退'}(${clock(last.end)})`);
            explained += d;
          }
        }
      }
    }

    // 休息／用餐超時（影響 Online Busy）
    const brk = hmsToSec(row.awayBreak), mealSec = hmsToSec(row.awayMeal);
    if(brk > BREAK_LIMIT) reasons.push(`休息超時(+${secToHMS(brk - BREAK_LIMIT)})`);
    if(mealSec > MEAL_LIMIT) reasons.push(`用餐超時(+${secToHMS(mealSec - MEAL_LIMIT)})`);
    // 沿用表單公式：外撥／訓練／諮詢（轉單諮詢 busy with escalation）
    if(hmsToSec(row.busyOut) > 0) reasons.push(`外撥*${row.busyOutCount || 0}`);
    if(hmsToSec(row.busyTrain) > 0) reasons.push(trainingTag());
    if(hmsToSec(row.busyEsc) > 0) reasons.push('諮詢*()');

    let text = '';
    if(shortA || shortB){
      // 對帳：Online Busy Away 差多少，扣掉晚上線＋離線＋早退後還剩多少說不出原因
      if(shortBAdj && windowKnown && online.length){
        const residual = needB - totalB - explained;
        detail.push(`Online Busy Away 短少 ${secToHMS(needB - totalB)}，已知原因合計 ${secToHMS(explained)}` +
          (residual > GRACE ? `，仍有 ${secToHMS(residual)} 無法解釋` : ''));
        if(residual > GRACE) reasons.push('待確認');
      }
      if(!windowKnown && shortBAdj && !reasons.includes('待確認')) reasons.push('待確認');
      if(!reasons.length) reasons.push('待確認');
      text = 'Online不滿-' + reasons.join('+');
    }
    if(extra.length) text = text ? `${text} / ${extra.join(' / ')}` : extra.join(' / ');
    return {text, detail};
  }

  /* ---------- 對外 ---------- */
  window.AutoReason = {
    // 每列掛上 r._reason = {text, detail[]}；回傳提醒文字陣列
    annotate(rows, reportDate){
      const warns = [];
      rows.forEach(r=>{ delete r._reason; });
      if(!state.status.rows.length) return warns;
      const date = reportDate || mostCommonDate();
      if(!date) return warns;
      const segs = buildSegments(date);
      let schedReady = !!window.ScheduleFill, schedReason = '尚未讀取班表';
      rows.forEach(r=>{
        if(r._sched){ r._reason = {text:'', detail:[`${r._sched.why === 'new' ? '班表為 NewA 班別，整列改填' : '整列無資料，已補'}班表狀態：${r._sched.status}`]}; return; }
        let sched = null;
        if(window.ScheduleFill && typeof window.ScheduleFill.info !== 'function'){
          schedReady = false; schedReason = 'schedule.js 是舊版（缺少 info 介面），請更新';
        }
        if(window.ScheduleFill && typeof window.ScheduleFill.info === 'function'){
          const info = window.ScheduleFill.info(r.name, r.email, date);
          if(info.ready) sched = info.rec;
          else{ schedReady = false; schedReason = info.reason; }
        }
        try{ r._reason = judge(r, segs[String(r.email||'').toLowerCase()], sched); }
        catch(e){ r._reason = {text:'待確認(判斷出錯)', detail:[e.message]}; }
      });
      if(!schedReady)
        warns.push(`系統判斷：${schedReason}，一律以 09:00–18:00 計算、沒有考慮部分請假（請到③專員名單讀取 ${date} 班表後重新產出）`);
      return warns;
    },
    // 測試用
    _parseLeave: parseLeave, _workIntervals: workIntervals, _judge: judge
  };
})();
