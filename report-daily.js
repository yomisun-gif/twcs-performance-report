/* ============================================================
   report-daily.js — 報表樣板：目前唯一的「每日績效報表」樣板
   吃 computeReport() 產出的 rows，定義欄位(COLS)、渲染表格、匯出Excel/HTML。
   以後要加新報表樣板，複製一份改名（例如 report-summary.js），
   不用動這支檔案，也不用動 engine.js。
   ============================================================ */

/* ============ 報表渲染 ============ */
const COLS = [
  {k:'icCount',l:'產能',blk:'ic',tip:'排除 Call Status=Missed 後的通數（依 Last Agent Email 分組計數）'},
  {k:'aht',l:'AHT',blk:'ic',tip:'AHT = ACD + ACW'},
  {k:'acd',l:'ACD',blk:'ic',tip:'已接聽通話（Is Answered=Yes）的 (Call End Time − Last Routed to Agent Time) 平均秒數'},
  {k:'acw',l:'ACW',blk:'ic',tip:'ACW = online for case 總秒數 ÷ (Call通數+Chat產能)，Wrap-up 不計入分子'},
  {k:'icCsat',l:'滿意度',blk:'ic',tip:'Good ÷ (Good+Bad)，CSAT 欄位模糊比對（文字包含good/bad即算）'},
  {k:'icCsatRate',l:'回收率',blk:'ic',tip:'(Good+Bad) ÷ 通數，分母只有Call產能，不含Chat，Average不計入分子'},

  {k:'chatCount',l:'產能',blk:'chat',tip:'依 Chat Owner 分組計數，目前無排除規則'},
  {k:'chatAht',l:'AHT',blk:'chat',tip:'固定顯示「-」，目前沒有實際計算來源'},
  {k:'chatCsat',l:'滿意度',blk:'chat',tip:'Good ÷ (Good+Bad)，CSAT Level 欄位完全比對（需完全等於good/bad，跟Call的模糊比對不同）'},

  {k:'onIC',l:'網路電話',blk:'online',tip:'Sub Status=「online for internet call」 的總秒數'},
  {k:'onChat',l:'即時客服',blk:'online',tip:'Sub Status=「online for chat」 的總秒數'},
  {k:'onICChat',l:'雙渠道',blk:'online',tip:'Sub Status同時＝「online for chat,online for internet call」（雙渠道同時上線）的總秒數，不是onIC+onChat相加'},
  {k:'onCall',l:'電話',blk:'online',tip:'Sub Status=「online for call」 的總秒數'},
  {k:'onCase',l:'文書',blk:'online',tip:'Sub Status=「online for case」 的總秒數'},

  {k:'busyWrap',l:'話後',blk:'busy',tip:'Sub Status=「busy with wrapup」 的總秒數'},
  {k:'busyTrain',l:'訓練',blk:'busy',tip:'Sub Status=「busy with training」 的總秒數'},
  {k:'busyMeet',l:'會議',blk:'busy',tip:'Sub Status=「busy with meeting」 的總秒數'},
  {k:'busyCoach',l:'輔導',blk:'busy',tip:'Sub Status=「busy with coaching」 的總秒數'},
  {k:'busyEsc',l:'轉單諮詢',blk:'busy',tip:'Sub Status=「busy with escalation」 的總秒數'},
  {k:'busyOut',l:'外撥',blk:'busy',tip:'Sub Status=「busy with outbound」 的總秒數'},
  {k:'busyOutCount',l:'外撥(通數)',blk:'busy',tip:'來自 Hourly Activity 明細，依 Email 加總 Call Outbound(in number)，跟Status Log無關'},

  {k:'awayBreak',l:'休息',blk:'away',tip:'Sub Status=「away for short break」 的總秒數'},
  {k:'awayMeal',l:'用餐',blk:'away',tip:'Sub Status=「away for meal」 的總秒數'},
  {k:'awayBreakMeal',l:'休息+用餐',blk:'away',tip:'休息秒數 + 用餐秒數 直接相加'},
  {k:'awayConsult',l:'諮詢',blk:'away',tip:'Sub Status=「away for consult」 的總秒數'},
  {k:'awayPersonal',l:'其他',blk:'away',tip:'Sub Status=「away for personal break」 的總秒數'},

  {k:'offlineTime',l:'離線(時間)',blk:'offline',tip:'Sub Status=「offline」 的總秒數'},
  {k:'offlineCount',l:'離線(次數)',blk:'offline',tip:'Sub Status=「offline」 的筆數（排除跨日/EndTime=0/18:00後開始）'},

  {k:'totalA',l:'Online Busy',blk:'total',tip:'網路電話+即時客服+雙渠道+電話+文書+話後+外撥'},
  {k:'totalB',l:'Online Busy Away',blk:'total',tip:'Online Busy(totalA) 再加上：訓練+會議+輔導+轉單諮詢+休息+用餐+諮詢+其他'}
];
const BLK_LABEL = {ic:'Call', chat:'Chat', online:'線上 Online', busy:'忙碌 Busy', away:'離開 Away', offline:'離線 Offline', total:'合計'};

// 「系統判斷」欄（report-autoreason.js 產生）：滑鼠移到格子上可看判斷依據
const AUTO_REASON_TIP = 'Online Busy<7:20 或 Online Busy Away<9:00（有請假依時數下修）時，依 Status Log 與班表自動寫出原因；滑鼠移到格子上看判斷依據';
function autoReasonCellHtml(r){
  const rs = r._reason;
  const esc = s=> String(s).replace(/[&<>"]/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  if(!rs) return '<td class="blk-reason"></td>';
  const cls = /待確認/.test(rs.text) ? ' ar-check' : (rs.text ? ' ar-hit' : '');
  return `<td class="blk-reason${cls}" title="${esc((rs.detail||[]).join('\n'))}">${esc(rs.text)}</td>`;
}

function renderTable(rows){
  const tbl = document.getElementById('report-table');
  let blkSeq = [], last=null;
  COLS.forEach(c=>{
    if(c.blk===last){ blkSeq[blkSeq.length-1].span++; }
    else { last=c.blk; blkSeq.push({blk:c.blk, span:1}); }
  });
  let h1 = `<tr>
    <th class="idcol id1" rowspan="2">組別</th>
    <th class="idcol id2" rowspan="2">Batch</th>
    <th class="idcol id3" rowspan="2">日期</th>
    <th class="idcol id4" rowspan="2">Agent</th>`;
  blkSeq.forEach(b=> h1 += `<th class="blk-${b.blk}" colspan="${b.span}">${BLK_LABEL[b.blk]}</th>`);
  h1 += `<th class="blk-reason" rowspan="2" title="${AUTO_REASON_TIP}">系統判斷</th>`;
  h1 += '</tr>';
  let h2 = '<tr>';
  COLS.forEach(c=> h2 += `<th class="blk-${c.blk}" title="${c.tip||''}">${c.l}</th>`);
  h2 += '</tr>';

  const dateStr = document.getElementById('report-date').value || '';
  let body = '';
  let i = 0;
  while(i < rows.length){
    let j = i;
    while(j < rows.length && rows[j].manager === rows[i].manager && rows[j].batch === rows[i].batch) j++;
    const runLen = j - i;
    for(let k = i; k < j; k++){
      const r = rows[k];
      body += '<tr>';
      if(k === i){
        body += `<td class="idcol id1" rowspan="${runLen}">${r.manager}</td>`;
        body += `<td class="idcol id2" rowspan="${runLen}">${r.batch||'-'}</td>`;
      }
      body += `<td class="idcol id3">${dateStr||'-'}</td>`;
      body += `<td class="idcol id4">${r.name}</td>`;
      COLS.forEach(c=> body += r._sched
        ? ScheduleFill.cellHtml(r._sched, `blk-${c.blk}`)
        : `<td class="blk-${c.blk}">${r[c.k]}</td>`);
      body += autoReasonCellHtml(r);
      body += '</tr>';
    }
    i = j;
  }
  tbl.innerHTML = `<thead>${h1}${h2}</thead><tbody>${body}</tbody>`;
}

function fixStickyOffsets(){
  const tbl = document.getElementById('report-table');
  const c1 = tbl.querySelector('.id1');
  const c2 = tbl.querySelector('.id2');
  const c3 = tbl.querySelector('.id3');
  if(!c1 || !c2 || !c3) return;
  const w1 = c1.getBoundingClientRect().width;
  const w2 = c2.getBoundingClientRect().width;
  const w3 = c3.getBoundingClientRect().width;
  tbl.querySelectorAll('.id1').forEach(el=> el.style.left = '0px');
  tbl.querySelectorAll('.id2').forEach(el=> el.style.left = w1 + 'px');
  tbl.querySelectorAll('.id3').forEach(el=> el.style.left = (w1+w2) + 'px');
  tbl.querySelectorAll('.id4').forEach(el=> el.style.left = (w1+w2+w3) + 'px');
}

let lastRows = [];
document.getElementById('btn-generate').onclick = ()=>{
  const blocks = getBlocksFromDOM();
  const built = buildRosterAndManagers(blocks);
  state.roster = built.roster;
  state.managers = built.managers;
  const {rows, warnings} = computeReport();
  if(window.ScheduleFill){
    warnings.push(...ScheduleFill.annotate(rows, document.getElementById('report-date').value || ''));
  }
  if(window.AutoReason){
    warnings.push(...AutoReason.annotate(rows, document.getElementById('report-date').value || ''));
  }
  lastRows = rows;
  renderTable(rows);
  fixStickyOffsets();
  window.__overviewStale = true; // 讓「產能總覽」子分頁知道要重新產出，不沿用舊順序
  // 產能總覽new 現為預設分頁，若目前就停在這頁，click 不會再觸發，這裡直接補產出
  const overviewTab = document.getElementById('subtab-overview');
  if(overviewTab && overviewTab.classList.contains('active') && typeof ovGenerate === 'function'){
    ovGenerate();
  }
  const wbox = document.getElementById('warnings');
  wbox.innerHTML = warnings.length ? `<div class="warn-box"><strong>提醒：</strong><br>${warnings.join('<br>')}</div>` : '';
  document.getElementById('gen-status').textContent = `已產出 ${rows.length} 位專員資料`;
};
window.addEventListener('resize', ()=>{ if(lastRows.length) fixStickyOffsets(); });

// 依區塊交界（Call→Chat、Chat→Online）自動插入空白欄，比照目的地報表排版
function buildExportColumns(){
  const cols = [];
  let prevBlk = null;
  COLS.forEach(c=>{
    if((prevBlk==='ic' && c.blk==='chat') || (prevBlk==='chat' && c.blk==='online')){
      cols.push(null); // null 代表空白分隔欄
    }
    cols.push(c);
    prevBlk = c.blk;
  });
  return cols;
}

document.getElementById('btn-export-xlsx').onclick = ()=>{
  if(!lastRows.length){ alert('請先產出報表'); return; }
  const dateStr = document.getElementById('report-date').value || new Date().toISOString().slice(0,10);
  const exportCols = buildExportColumns();
  const header1 = ['Agent'].concat(exportCols.map(c=> c ? BLK_LABEL[c.blk] : ''));
  const header2 = [''].concat(exportCols.map(c=> c ? c.l : ''));
  const data = [header1, header2];
  lastRows.forEach(r=>{
    // 整列空白：每個資料欄都填班表狀態（分隔空白欄維持空白）
    data.push([r.name].concat(exportCols.map(c=> c ? (r._sched ? r._sched.status : r[c.k]) : '')));
  });
  const ws = XLSX.utils.aoa_to_sheet(data);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '每日績效報表');
  XLSX.writeFile(wb, `TW客服每日績效報表_${dateStr}.xlsx`);
};

document.getElementById('btn-export-html').onclick = ()=>{
  const dateStr = document.getElementById('report-date').value || new Date().toISOString().slice(0,10);
  const blob = new Blob(['<!DOCTYPE html><meta charset="utf-8"><title>報表</title>'+document.getElementById('report-table').outerHTML], {type:'text/html'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `TW客服每日績效報表_${dateStr}.html`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(()=> URL.revokeObjectURL(url), 1000);
};

/* ============ Status Log 篩選檢視 ============ */
function formatRawCell(v){
  if(v instanceof Date){
    const p2 = n=>String(n).padStart(2,'0');
    return `${v.getFullYear()}-${p2(v.getMonth()+1)}-${p2(v.getDate())} ${p2(v.getHours())}:${p2(v.getMinutes())}:${p2(v.getSeconds())}`;
  }
  return (v===null || v===undefined || v==='') ? '-' : v;
}

function getUniqueSubStatusValues(){
  const stMap = state.status.map;
  if(!stMap.sub_status || !state.status.rows.length) return [];
  return Array.from(new Set(
    state.status.rows.map(r=> String(r[stMap.sub_status]||'').trim()).filter(Boolean)
  )).sort();
}

function populateSubStatusOptions(){
  const sel = document.getElementById('statuslog-filter-substatus');
  const values = getUniqueSubStatusValues();
  if(!values.length) return;
  const current = sel.value;
  sel.innerHTML = '<option value="">全部 Sub Status</option>' +
    values.map(v=>`<option value="${v}">${v}</option>`).join('');
  if(values.includes(current)) sel.value = current;
  // Sub Status 種類沒變就不重繪選擇器
  const container = document.getElementById('sl-color-picker-container');
  if(!container || container.dataset.sig !== JSON.stringify(values)) renderSlColorPickers(values);
}

// 用③專員名單裡的資料，讓搜尋框可以打姓名（自動建議 + 模糊比對）
function populateAgentSuggestions(){
  const dl = document.getElementById('statuslog-agent-suggestions');
  if(!dl || !state.roster.length) return;
  dl.innerHTML = state.roster.map(r=>
    `<option value="${r.email}">${r.name || r.email}</option>`
  ).join('');
}

// Sub Status 底色：每一個實際出現過的 Sub Status 值各自一個顏色，預設白色，
// 使用者自訂並記住（不再是原本的「線上/忙碌/離開/離線」四大分類）
const SL_DEFAULT_COLOR = '#FFFFFF';
let slColors = {}; // 原始Sub Status文字(去頭尾空白) -> hex色碼，沒有就用SL_DEFAULT_COLOR

function slColorFor(sub){
  const key = String(sub||'').trim();
  return slColors[key] || SL_DEFAULT_COLOR;
}

function renderSlColorPickers(values){
  const container = document.getElementById('sl-color-picker-container');
  if(!container) return;
  container.innerHTML = values.map(v=>{
    const safeId = 'sl-color-' + btoa(unescape(encodeURIComponent(v))).replace(/[^a-zA-Z0-9]/g,'');
    const color = slColorFor(v);
    return `<label class="sl-color-item" title="${v}">
      <span style="max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${v}</span>
      <input type="color" class="sl-color-input" data-sub="${v}" id="${safeId}" value="${color}">
    </label>`;
  }).join('');
  container.dataset.sig = JSON.stringify(values);
  // 拖曳調色時（input）只直接改表格底色，不重繪選擇器（重繪會讓開著的調色盤消失）；
  // 選定後（change）才存檔
  container.querySelectorAll('.sl-color-input').forEach(inp=>{
    inp.addEventListener('input', (e)=>{
      const sub = e.target.dataset.sub;
      slColors[sub] = e.target.value;
      slRepaintSubCells();
    });
    inp.addEventListener('change', async (e)=>{
      slColors[e.target.dataset.sub] = e.target.value;
      await storageSet('sl_sub_colors', JSON.stringify(slColors));
    });
  });
}

function slRepaintSubCells(){
  document.querySelectorAll('#statuslog-filter-table td.sl-sub-cell').forEach(td=>{
    td.style.background = slColorFor(td.dataset.sub);
  });
}

async function loadSlColors(){
  const saved = await storageGet('sl_sub_colors');
  if(saved){
    try{ slColors = JSON.parse(saved) || {}; }catch(e){ slColors = {}; }
  }
}
loadSlColors();

document.getElementById('btn-reset-sl-colors').onclick = async ()=>{
  slColors = {};
  await storageSet('sl_sub_colors', JSON.stringify(slColors));
  renderSlColorPickers(getUniqueSubStatusValues());
  slRepaintSubCells();
};

document.getElementById('btn-filter-statuslog').onclick = ()=>{
  const countEl = document.getElementById('statuslog-filter-count');
  const tbl = document.getElementById('statuslog-filter-table');
  const stMap = state.status.map;

  if(!state.status.rows.length){
    tbl.innerHTML = '';
    countEl.textContent = '尚未上傳 Status Log 明細';
    return;
  }
  if(!stMap.email || !stMap.sub_status || !stMap.start_datetime || !stMap.end_datetime){
    tbl.innerHTML = '';
    countEl.textContent = '請先到②欄位對應完成 Status Log 的欄位設定';
    return;
  }

  populateSubStatusOptions();
  populateAgentSuggestions();

  // Email 或姓名皆可搜尋：先查③名單找出符合姓名的 Email，再跟 Email 本身模糊比對一起用
  const rawFilter = document.getElementById('statuslog-filter-email').value.trim().toLowerCase();
  const subFilter = document.getElementById('statuslog-filter-substatus').value;

  const matchedEmailsByName = rawFilter
    ? new Set(state.roster.filter(r=> (r.name||'').toLowerCase().includes(rawFilter)).map(r=>r.email))
    : null;

  const filtered = state.status.rows.filter(r=>{
    const email = String(r[stMap.email]||'').toLowerCase().trim();
    const sub = String(r[stMap.sub_status]||'').trim();
    if(rawFilter){
      const emailMatches = email.includes(rawFilter);
      const nameMatches = matchedEmailsByName && matchedEmailsByName.has(email);
      if(!emailMatches && !nameMatches) return false;
    }
    if(subFilter && sub !== subFilter) return false;
    return true;
  });

  slLastFiltered = filtered;

  const bodyRows = filtered.map((r, i)=>{
    const cls = classifyStatusRow(r, stMap);
    const startCellClass = cls.included ? 'cell-included' : 'cell-alert';
    const subColor = slColorFor(r[stMap.sub_status]);
    const subStyle = ` style="background:${subColor};"`;
    const dur = secBetween(r[stMap.start_datetime], r[stMap.end_datetime]);
    const durText = dur !== null ? secToHMS(dur) : '-';
    // 無法辨識的狀態、或 End Time 無效（算不出時長）不開放手動計入
    const lockable = !cls.code || (dur === null && !cls.included);
    const reasonText = cls.overridden
      ? `✋ ${cls.reason}`
      : (cls.included ? '✅ 已計入計算' : `❌ ${cls.reason}`);
    const resetBtn = cls.overridden
      ? `<button type="button" class="sl-ov-reset" data-idx="${i}" title="還原為自動判斷">↺</button>` : '';
    return `<tr${cls.overridden ? ' class="sl-overridden"' : ''}>
      <td>${r[stMap.email]||'-'}</td>
      <td class="sl-sub-cell" data-sub="${String(r[stMap.sub_status]||'').trim().replace(/"/g,'&quot;')}"${subStyle}>${r[stMap.sub_status]||'-'}</td>
      <td class="${startCellClass}">${formatRawCell(r[stMap.start_datetime])}</td>
      <td class="${startCellClass}">${formatRawCell(r[stMap.end_datetime])}</td>
      <td>${durText}</td>
      <td class="sl-reason"><label class="sl-ov-label" title="${lockable ? '此筆資料無法計入（狀態無法辨識或沒有有效時長）' : '勾選=列入計算，取消=排除'}">
        <input type="checkbox" class="sl-ov-check" data-idx="${i}" ${cls.included?'checked':''} ${lockable?'disabled':''}>
        <span>${reasonText}</span></label>${resetBtn}</td>
    </tr>`;
  }).join('');

  tbl.innerHTML = `<thead><tr>
      <th>Email</th><th>Sub Status</th><th>Status Start Time</th><th>Status End Time</th><th>持續時間</th><th>計算狀態（可手動勾選）</th>
    </tr></thead>
    <tbody>${bodyRows || '<tr><td colspan="6" class="rt-empty-note">沒有符合篩選條件的資料</td></tr>'}</tbody>`;

  tbl.querySelectorAll('.sl-ov-check').forEach(cb=>{
    cb.addEventListener('change', ()=> setSlOverride([filtered[+cb.dataset.idx]], cb.checked));
  });
  tbl.querySelectorAll('.sl-ov-reset').forEach(btn=>{
    btn.addEventListener('click', ()=> setSlOverride([filtered[+btn.dataset.idx]], null));
  });

  const classes = filtered.map(r=>classifyStatusRow(r,stMap));
  const ovCount = classes.filter(c=>c.overridden).length;
  const totalOv = Object.keys(slOverrides).length;
  countEl.textContent = `共 ${filtered.length} 筆（已計入 ${classes.filter(c=>c.included).length} 筆` +
    (ovCount ? `，手動調整 ${ovCount} 筆` : '') + '）' +
    (totalOv ? `｜全檔手動調整共 ${totalOv} 筆` : '');
};

/* ============ Status Log 手動計入/排除 ============ */
let slLastFiltered = [];

// include: true=強制計入 / false=強制排除 / null=還原自動判斷
// 跟自動判斷結果相同時不存 key，避免殘留無意義的覆寫
async function setSlOverride(rows, include){
  const stMap = state.status.map;
  rows.forEach(r=>{
    if(!r) return;
    const key = slRowKey(r, stMap);
    const auto = classifyStatusRowAuto(r, stMap);
    if(!auto.code) return;
    if(include === null || include === auto.included){ delete slOverrides[key]; return; }
    if(include && secBetween(r[stMap.start_datetime], r[stMap.end_datetime]) === null) return;
    slOverrides[key] = include;
  });
  await saveSlOverrides();
  document.getElementById('btn-filter-statuslog').click();
  slMarkReportsStale();
}

// 覆寫只影響之後按「產出」的結果；已產出的報表提示要重新產出
function slMarkReportsStale(){
  const el = document.getElementById('statuslog-ov-stale');
  if(el) el.style.display = 'inline';
}

// 任一報表重新產出後，收起「請重新產出」提示
['btn-generate','btn-generate-realtime','btn-generate-dashboard','btn-generate-iact','btn-generate-callsummary'].forEach(id=>{
  const b = document.getElementById(id);
  if(b) b.addEventListener('click', ()=>{
    const el = document.getElementById('statuslog-ov-stale');
    if(el) el.style.display = 'none';
  });
});

document.getElementById('btn-sl-include-all').onclick = ()=>{
  if(!slLastFiltered.length) return;
  setSlOverride(slLastFiltered, true);
};
document.getElementById('btn-sl-exclude-all').onclick = ()=>{
  if(!slLastFiltered.length) return;
  setSlOverride(slLastFiltered, false);
};
document.getElementById('btn-sl-reset-overrides').onclick = async ()=>{
  const n = Object.keys(slOverrides).length;
  if(!n){ alert('目前沒有任何手動調整。'); return; }
  if(!confirm(`要清除全部 ${n} 筆手動調整，全部還原為自動判斷嗎？`)) return;
  slOverrides = {};
  await saveSlOverrides();
  if(state.status.rows.length) document.getElementById('btn-filter-statuslog').click();
  slMarkReportsStale();
};

// Status Log 上傳完成後，順便先把 Sub Status 選單跟顏色選取器填好，不用等按篩選才看得到
document.getElementById('file-status').addEventListener('change', ()=> setTimeout(populateSubStatusOptions, 300));
document.getElementById('dropzone-input').addEventListener('change', ()=> setTimeout(populateSubStatusOptions, 300));
document.getElementById('dropzone').addEventListener('drop', ()=> setTimeout(populateSubStatusOptions, 300));
