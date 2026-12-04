// 建案熱力看板（保留依交易筆數大小之 Treemap + 懸浮/點擊動態平滑展開 + 房型均價 + 車位價格重排）
// 舊版備份：backups/pre-county-expand-20260930/webapp/projects.js
const TREEMAP_LIMIT = matchMedia('(max-width: 760px)').matches ? 30 : 80;

const S = { year: 'all', region: 'all', month: 'all', period: 'all', q: '', sel: null };
let MONTHS = [];       // 資料內所有 'YYYY-MM'，遞增
let CITIES = [];       // 資料內所有鄉鎮市區
let ALL_ITEMS = [];    // 目前篩選下的全部建案統計
let ITEMS = [];        // 實際畫在熱力看板上的建案
let PACE_MAP = new Map(); // 全期建案去化資料索引（供展開格顯示銷售率與去化指標）
let DETAIL_CHARTS = { pts: null, hasUnits: false, parkOk: null };
let statsReq = 0, detailReq = 0;

// Treemap 拓樸與展開狀態（保留固定切分樹，展開時直接更新既有 DOM 的座標與尺寸以達到 0.55s 平滑過渡）
const TM = {
  strips: [], W: 0, H: 0,
  expanded: null,
  nodes: new Map(),
  hoverTimer: null,
  leaveTimer: null,
  animUntil: 0,
  lastPtr: { x: -1, y: -1 },
};

// 顏色：低價苔綠 ⇄ 高價磚紅，中間淡色（沿用網站既有主題色）
const ramp = t => {
  t = Math.max(0, Math.min(1, t));
  const a = Math.round(12 + Math.abs(t - 0.5) * 2 * 88);
  return `color-mix(in srgb, var(${t < 0.5 ? '--lo' : '--hi'}) ${a}%, #fff)`;
};
const txt = t => Math.abs(t - 0.5) > 0.3 ? '#fff' : 'var(--ink)';

// 戶別標籤：「甲-D」→ 甲棟D戶；單純棟別「A」→ A棟
const wingHead = w => w.includes('-') ? w.replace('-', '棟') + '戶' : w + '棟';
const wingShort = w => w.includes('-') ? w.replace('-', '') : w + '棟';

const paceOf = nm => PACE_MAP.get(nm) || PACE_MAP.get(normName(nm)) || null;
const shortDate = d => {
  const s = String(d || '').trim();
  return /^\d{4}\/\d{2}/.test(s) ? s.slice(2, 7) : (s || '—');
};

// ---------- 篩選 ----------
function filterParams() {
  const p = new URLSearchParams();
  const cities = citiesForRegion(S.region, CITIES);
  if (cities.length) p.set('cities', cities.join(','));
  const months = monthsForFilter(MONTHS, S);
  if (months) p.set('months', months.join(','));
  return { params: p, months };
}

// ---------- Treemap 固定拓樸切分 + 動態展開投影 ----------
function buildStrips(items, W, H) {
  const tot = items.reduce((s, x) => s + x.n, 0) || 1;
  let rest = items.map(x => ({ ...x, a: x.n / tot * W * H }));
  let w = W, h = H;
  const strips = [];
  while (rest.length && w > 0 && h > 0) {
    const sh = Math.min(w, h);
    let row = [], best = Infinity;
    for (const it of rest) {
      const r = [...row, it], s = r.reduce((a, b) => a + b.a, 0);
      const mx = Math.max(...r.map(z => z.a)), mn = Math.min(...r.map(z => z.a));
      const wo = Math.max(sh * sh * mx / (s * s), s * s / (sh * sh * mn));
      if (wo > best) break;
      best = wo; row = r;
    }
    const s = row.reduce((a, b) => a + b.a, 0);
    const dir = w >= h ? 'v' : 'h';
    if (dir === 'v') w -= s / h;
    else h -= s / w;
    strips.push({ dir, items: row, weight: s });
    rest = rest.slice(row.length);
  }
  return strips;
}

// 將固定條帶投影為座標：activeNm=null 為標準依交易筆數面積 Treemap；
// 指定 activeNm 時，目標格平滑放大至可清晰呈現標題與基礎資訊，其他格同步縮小讓位（零跳位、100% 填滿）
function layoutStrips(strips, W, H, activeNm = null) {
  const out = [];
  const targetIdx = activeNm ? strips.findIndex(st => st.items.some(it => it.nm === activeNm)) : -1;
  const remW = new Array(strips.length);
  let acc = 0;
  for (let i = strips.length - 1; i >= 0; i--) { acc += strips[i].weight; remW[i] = acc; }

  const isNarrow = W < 640;
  const wantW = isNarrow ? Math.min(W * 0.86, 360) : Math.min(Math.max(W * 0.38, 420), W * 0.58);
  const wantH = isNarrow ? Math.min(H * 0.66, 310) : Math.min(Math.max(H * 0.56, 310), H * 0.68);
  const tgtStrip = targetIdx >= 0 ? strips[targetIdx] : null;
  const needW = tgtStrip && tgtStrip.dir === 'h' && tgtStrip.items.length > 1
    ? Math.min(wantW * 1.28, W * 0.78) : Math.min(wantW * 1.12, W * 0.72);
  const needH = tgtStrip && tgtStrip.dir === 'v' && tgtStrip.items.length > 1
    ? Math.min(wantH * 1.28, H * 0.78) : Math.min(wantH * 1.12, H * 0.72);

  let x = 0, y = 0, w = W, h = H;
  for (let k = 0; k < strips.length; k++) {
    const st = strips[k];
    const ratio = st.weight / (remW[k] || 1);
    const isTarget = k === targetIdx;
    const beforeTarget = targetIdx > k;
    const isLast = k === strips.length - 1;

    if (st.dir === 'v') {
      let rw = isLast ? w : w * ratio;
      if (isTarget) {
        rw = isLast ? w : Math.min(Math.max(rw * 1.45, wantW), w * 0.82);
      } else if (beforeTarget) {
        const vSum = strips.slice(k, targetIdx).filter(s => s.dir === 'v').reduce((a, s) => a + s.weight, 0) || st.weight;
        const maxPool = Math.max(w - needW, w * 0.12);
        rw = Math.min(rw * 0.82, maxPool * (st.weight / vSum));
      }
      let yy = y;
      if (isTarget && st.items.length > 1) {
        const tgt = st.items.find(it => it.nm === activeNm);
        const origH = h * (tgt.a / st.weight);
        const tgtH = Math.min(Math.max(origH * 1.45, wantH), h * 0.82);
        const otherSum = st.weight - tgt.a, otherH = h - tgtH;
        st.items.forEach(z => {
          const hh = z.nm === activeNm ? tgtH : (otherSum > 0 ? otherH * (z.a / otherSum) : 0);
          out.push({ ...z, x, y: yy, w: rw, h: hh }); yy += hh;
        });
      } else {
        st.items.forEach(z => {
          const hh = h * (z.a / st.weight);
          out.push({ ...z, x, y: yy, w: rw, h: hh }); yy += hh;
        });
      }
      x += rw; w -= rw;
    } else {
      let rh = isLast ? h : h * ratio;
      if (isTarget) {
        rh = isLast ? h : Math.min(Math.max(rh * 1.45, wantH), h * 0.82);
      } else if (beforeTarget) {
        const hSum = strips.slice(k, targetIdx).filter(s => s.dir === 'h').reduce((a, s) => a + s.weight, 0) || st.weight;
        const maxPool = Math.max(h - needH, h * 0.12);
        rh = Math.min(rh * 0.82, maxPool * (st.weight / hSum));
      }
      let xx = x;
      if (isTarget && st.items.length > 1) {
        const tgt = st.items.find(it => it.nm === activeNm);
        const origW = w * (tgt.a / st.weight);
        const tgtW = Math.min(Math.max(origW * 1.45, wantW), w * 0.82);
        const otherSum = st.weight - tgt.a, otherW = w - tgtW;
        st.items.forEach(z => {
          const ww = z.nm === activeNm ? tgtW : (otherSum > 0 ? otherW * (z.a / otherSum) : 0);
          out.push({ ...z, x: xx, y, w: ww, h: rh }); xx += ww;
        });
      } else {
        st.items.forEach(z => {
          const ww = w * (z.a / st.weight);
          out.push({ ...z, x: xx, y, w: ww, h: rh }); xx += ww;
        });
      }
      y += rh; h -= rh;
    }
  }
  return out;
}

async function loadStats(preferredProject = null) {
  const my = ++statsReq;
  const { params, months } = filterParams();
  if (months && !months.length) { ALL_ITEMS = []; renderMap(preferredProject); return; }
  $('tm').innerHTML = '<div class="empty">資料載入中…</div>';
  try {
    const j = await Api.stats(params);
    if (my !== statsReq) return;
    ALL_ITEMS = (j.data || [])
      .filter(d => d['建案名稱'] && d['成交筆數'] > 0)
      .map(d => ({ nm: d['建案名稱'], r: d['鄉鎮市區'] || '', n: d['成交筆數'], avg: (d['平均單價'] || 0) / 10000 }))
      .sort((a, b) => b.n - a.n);
    renderMap(preferredProject);
  } catch (err) {
    if (my !== statsReq) return;
    $('tm').innerHTML = `<div class="empty">載入失敗：${esc(err.message)}</div>`;
  }
}

function clearTimers() {
  clearTimeout(TM.hoverTimer); TM.hoverTimer = null;
  clearTimeout(TM.leaveTimer); TM.leaveTimer = null;
}

function renderMap(preferredProject = null) {
  clearTimers();
  const el = $('tm');
  const q = S.q.trim();
  ITEMS = ALL_ITEMS.slice(0, TREEMAP_LIMIT);
  if (q) ALL_ITEMS.slice(TREEMAP_LIMIT).filter(x => x.nm.includes(q)).forEach(x => ITEMS.push(x));

  if (!ITEMS.length) {
    TM.strips = []; TM.nodes.clear(); TM.expanded = null;
    el.innerHTML = '<div class="empty">此條件無成交資料</div>';
    $('scope').textContent = ''; $('tmNote').textContent = ''; $('lgLo').textContent = ''; $('lgHi').textContent = '';
    $('detail').innerHTML = '';
    return;
  }

  const W = el.clientWidth, H = el.clientHeight;
  const allTot = ALL_ITEMS.reduce((s, x) => s + x.n, 0);
  const prices = ITEMS.map(x => x.avg).filter(v => v > 0);
  const lo = prices.length ? Math.min(...prices) : 0;
  const hi = prices.length ? Math.max(...prices) : 0;
  $('lgLo').textContent = prices.length ? f1(lo) : '—';
  $('lgHi').textContent = prices.length ? f1(hi) + ' 萬/坪' : '';
  $('scope').textContent = `${ALL_ITEMS.length} 個建案 · ${allTot.toLocaleString()} 筆`;
  const hidden = ALL_ITEMS.length - ITEMS.length;
  $('tmNote').textContent = '滑鼠移上或點擊方格平滑展開建案資訊，點擊查看下方完整分析'
    + (hidden > 0 ? `；色塊顯示成交量前 ${TREEMAP_LIMIT} 名，其餘 ${hidden} 個建案可用右上搜尋找到。` : '。');

  const rankMap = new Map(ALL_ITEMS.map((x, i) => [x.nm, i + 1]));
  TM.W = W; TM.H = H;
  TM.strips = buildStrips(ITEMS, W, H);
  TM.expanded = null;
  const rects = layoutStrips(TM.strips, W, H, null);

  el.innerHTML = rects.map(t => {
    const k = hi > lo ? (t.avg - lo) / (hi - lo) : 0.5;
    const bg = ramp(k), fg = txt(k);
    const p = paceOf(t.nm);
    const rank = rankMap.get(t.nm) || '';
    const soldPct = p && p.soldPct != null ? Math.min(p.soldPct, 100) : null;
    const unitsSub = p && p.units ? `全期 ${p.sold} / ${p.units} 戶` : (p && p.sold ? `全期累計 ${p.sold} 戶` : '依上方篩選區間');
    const paceSub = p && p.monthsTo50 != null ? `50% 耗時 ${p.monthsTo50} 月` : (p && p.monthsOnMarket != null ? `上市 ${p.monthsOnMarket} 月` : '');
    const dateSub = p && p.firstDate ? `首筆 ${shortDate(p.firstDate)}` : '';
    const isSel = S.sel === t.nm;
    const cls = [
      t.w < 110 || t.h < 72 ? 'sm' : '',
      t.w < 52 || t.h < 30 ? 'xs' : '',
      isSel ? 'on' : '',
      q && !t.nm.includes(q) ? 'dim' : '',
    ].filter(Boolean).join(' ');
    const tipHtml = esc(`<b>${esc(t.nm)}</b>　${esc(t.r)}<br>${t.n} 筆 · 均價 <b>${f1(t.avg)}</b> 萬/坪`);

    return `<div class="tile ${cls}" tabindex="0" role="button" style="left:${t.x}px;top:${t.y}px;width:${t.w}px;height:${t.h}px;--tile-bg:${bg};--tile-fg:${fg}" data-nm="${esc(t.nm)}" data-tip="${tipHtml}" data-orig-tip="${tipHtml}">`
      + `<div class="tile-box">`
      + `<div class="tile-head">`
      + `<div class="tile-top-meta"><span class="tile-rk">#${pad(rank)}</span><span>${esc(t.r || '—')}</span>${isSel ? '<span class="tile-sel-dot">檢視中</span>' : ''}</div>`
      + `<b class="tile-title">${esc(t.nm)}</b>`
      + `<small class="tile-reg">${esc(t.r)}</small>`
      + `</div>`
      + `<div class="tile-foot"><span><em>${t.n}</em> 筆</span><span>${t.avg > 0 ? f1(t.avg) : '—'}</span></div>`
      + `<div class="tile-expand">`
      + `<div class="tile-metrics">`
      + `<div class="tm-m"><small>平均單價</small><b>${t.avg > 0 ? f1(t.avg) : '—'}<em>萬/坪</em></b><span class="tm-sub">${p && p.avgPriceWan ? `全期 ${f1(p.avgPriceWan)} 萬/坪` : '篩選期均價'}</span></div>`
      + `<div class="tm-m"><small>銷售筆數</small><b>${t.n.toLocaleString()}<em>筆</em></b><span class="tm-sub">${esc(unitsSub)}</span></div>`
      + `<div class="tm-m"><small>銷售率</small><b>${soldPct != null ? `${f1(soldPct)}<em>%</em>` : '待補'}</b>${soldPct != null ? `<div class="tm-bar"><i style="width:${soldPct}%"></i></div>` : '<span class="tm-sub">缺總戶數</span>'}</div>`
      + `<div class="tm-m"><small>近 3 月去化</small><b>${p && p.recent3 != null ? `${p.recent3}<em>戶</em>` : '—'}</b><span class="tm-sub">${p && p.recent3 > 0 ? '近期有動能' : (p ? '近 3 月無新增' : '—')}</span></div>`
      + `<div class="tm-m"><small>每月去化</small><b>${p && p.pacePct != null ? `${f1(p.pacePct)}<em>%</em>` : '—'}</b><span class="tm-sub">${esc(paceSub || '—')}</span></div>`
      + `<div class="tm-m"><small>最新成交</small><b>${p && p.lastDate ? esc(shortDate(p.lastDate)) : '—'}</b><span class="tm-sub">${esc(dateSub || '—')}</span></div>`
      + `</div>`
      + `<div class="tile-cta"><span>${p && p.units ? `總戶數 ${p.units} 戶` : esc(t.r || '')}</span><span class="go">點擊查看下方樓層與車位明細 →</span></div>`
      + `</div>`
      + `</div></div>`;
  }).join('');

  TM.nodes = new Map([...el.querySelectorAll('.tile')].map(n => [n.dataset.nm, n]));

  if (preferredProject) {
    const hit = ALL_ITEMS.find(x => normName(x.nm) === normName(preferredProject));
    selectProject(hit ? hit.nm : preferredProject, true);
  } else if (!S.sel || !ITEMS.some(x => x.nm === S.sel)) {
    const hit = q && ITEMS.find(x => x.nm.includes(q));
    selectProject((hit || ITEMS[0]).nm, false);
  }
}

// 平滑切換展開格（直接更新既有 DOM 的座標與大小，不重建 DOM）
function applyLayout(activeNm) {
  if (!TM.strips.length) return;
  if (TM.expanded === activeNm) return;
  TM.expanded = activeNm;
  TM.animUntil = performance.now() + 260;

  const rects = layoutStrips(TM.strips, TM.W, TM.H, activeNm);
  const tip = $('tip');
  if (activeNm && tip) tip.style.opacity = 0;

  rects.forEach(r => {
    const node = TM.nodes.get(r.nm);
    if (!node) return;
    const isExp = r.nm === activeNm;
    node.style.left = `${r.x}px`;
    node.style.top = `${r.y}px`;
    node.style.width = `${r.w}px`;
    node.style.height = `${r.h}px`;
    node.classList.toggle('is-expanded', isExp);
    node.classList.toggle('is-sibling', !!activeNm && !isExp);
    node.classList.toggle('sm', !isExp && (r.w < 110 || r.h < 72));
    node.classList.toggle('xs', !isExp && (r.w < 52 || r.h < 30));
    if (isExp) node.removeAttribute('data-tip');
    else if (node.dataset.origTip) node.setAttribute('data-tip', node.dataset.origTip);
  });
}

// 看板懸浮展開（帶輕微防抖與位移保護，滑鼠快速劃過不亂跳；停頓即平滑展開）
(() => {
  const tmEl = $('tm');
  const touchOnly = () => matchMedia('(hover: none)').matches;

  tmEl.addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse' || !TM.strips.length) return;
    clearTimeout(TM.leaveTimer);
    const dx = e.clientX - TM.lastPtr.x, dy = e.clientY - TM.lastPtr.y;
    const moved = Math.hypot(dx, dy);
    TM.lastPtr = { x: e.clientX, y: e.clientY };

    const tile = e.target.closest('.tile');
    if (!tile) return;
    const nm = tile.dataset.nm;
    if (nm === TM.expanded) { clearTimeout(TM.hoverTimer); return; }
    // 方格剛開始移動變形時，忽略因格子跑來滑鼠下造成的微小假移動
    if (performance.now() < TM.animUntil && moved < 6) return;

    clearTimeout(TM.hoverTimer);
    TM.hoverTimer = setTimeout(() => {
      const under = document.elementFromPoint(TM.lastPtr.x, TM.lastPtr.y);
      const curTile = under && under.closest('#tm .tile');
      if (curTile && curTile.dataset.nm === nm) applyLayout(nm);
    }, 100);
  });

  tmEl.addEventListener('mouseleave', () => {
    clearTimeout(TM.hoverTimer);
    TM.leaveTimer = setTimeout(() => applyLayout(null), 120);
  });

  tmEl.addEventListener('focusin', e => {
    const tile = e.target.closest('.tile');
    if (tile && tile.dataset.nm) applyLayout(tile.dataset.nm);
  });
  tmEl.addEventListener('focusout', e => {
    if (!tmEl.contains(e.relatedTarget)) applyLayout(null);
  });

  tmEl.addEventListener('click', e => {
    const tile = e.target.closest('.tile');
    if (!tile || !tile.dataset.nm) return;
    const nm = tile.dataset.nm;
    // 觸控裝置：第一次點先展開看建案基礎資訊，再點一次才捲動至下方完整明細
    if (touchOnly() && TM.expanded !== nm) {
      applyLayout(nm);
      return;
    }
    selectProject(nm, true);
  });

  tmEl.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const tile = e.target.closest('.tile');
    if (!tile || !tile.dataset.nm) return;
    e.preventDefault();
    selectProject(tile.dataset.nm, true);
  });
})();

function selectProject(nm, scroll) {
  S.sel = nm;
  document.querySelectorAll('#tm .tile').forEach(el => {
    const on = el.dataset.nm === nm;
    el.classList.toggle('on', on);
    const meta = el.querySelector('.tile-top-meta');
    const dot = meta && meta.querySelector('.tile-sel-dot');
    if (on && meta && !dot) meta.insertAdjacentHTML('beforeend', '<span class="tile-sel-dot">檢視中</span>');
    else if (!on && dot) dot.remove();
  });
  loadDetail(nm);
  if (scroll) {
    const d = $('detail');
    scrollTo({ top: d.getBoundingClientRect().top + scrollY - 120, behavior: 'smooth' });
  }
}

// ---------- 建案明細 ----------
async function loadDetail(nm) {
  const my = ++detailReq;
  const el = $('detail');
  DETAIL_CHARTS = { pts: null, hasUnits: false, parkOk: null };
  el.innerHTML = `<div class="det-h"><div><h2>${esc(nm)}</h2><p>載入中…</p></div></div>`;
  const [{ speed, floor }, park] = await Promise.all([
    Api.project(nm).catch(() => ({ speed: null, floor: null })),
    Api.parking().catch(() => null),
  ]);
  if (my !== detailReq) return;
  renderDetail(nm, speed, floor, park ? park.filter(x => normName(x.pj) === normName(nm)) : null);
}

function renderDetail(nm, speed, floor, park) {
  const el = $('detail');
  const item = ALL_ITEMS.find(x => x.nm === nm);
  const units = speed && Number(speed['總戶數']) > 0 ? Number(speed['總戶數']) : null;
  // 已售戶數：排除解約、同一戶只算一次（後端 dedupe_sold_units）
  const n = speed ? (speed['已售戶數'] ?? speed['總交易筆數']) : 0;
  const pts = speed ? (speed['銷售速度資料'] || []) : [];
  const over = !!(speed && speed['超過總戶數']);
  const pct = units ? Math.min(n / units * 100, 100) : null;
  const breakdown = speed && speed['原始筆數'] > n
    ? `原始 ${speed['原始筆數']} 筆 ＝ 已售 ${n} 戶${speed['解約筆數'] ? ` ＋ 解約 ${speed['解約筆數']} 筆` : ''}${speed['重複登錄筆數'] ? ` ＋ 同戶重複登錄 ${speed['重複登錄筆數']} 筆` : ''}`
    : '';

  // 副標：沿用樓層分析的「區域・層數・棟數」，再補總戶數
  const subParts = floor && floor.subtitle
    ? floor.subtitle.split('・').filter(s => s && s !== '實價登錄資料')
    : [item ? item.r : ''];
  if (units) subParts.push(`${units} 戶`);
  subParts.push('全期實價登錄資料');

  const milestone = m => {
    const p = pts.find(x => x['銷售比例'] >= m);
    return p ? `${p['日期']}<em>${Math.round(p['距首筆天數'] / 30.4)} 個月</em>` : '未達成';
  };

  const segs = 30, pc = Math.min(pct ?? 0, 100), full = Math.floor(pc / 100 * segs), part = pc / 100 * segs - full;
  const prog = Array.from({ length: segs }, (_, i) =>
    i < full ? '<i class="s"></i>' : (i === full && part > 0 ? `<i class="h" style="--p:${part * 100}%"></i>` : '<i></i>')).join('');

  const statCard = `
    <div class="card stat">
      <div>
        <div class="lb">銷售率</div>
        ${pct == null ? '<div class="big na">總戶數待補</div>'
          : over ? '<div class="big">100<small>%</small></div><div class="warn">已售戶數超過總戶數，總戶數可能登錄有誤</div>'
          : `<div class="big">${f1(pct)}<small>%</small></div>`}
      </div>
      <div>
        <div class="lb" style="display:flex;justify-content:space-between"><span>已售戶數 / 總戶數</span><b style="font-family:var(--mono);font-weight:500">${n} / ${units ?? '—'}</b></div>
        <div class="prog" style="margin-top:8px">${prog}</div>
        ${breakdown ? `<div class="bd">${breakdown}</div>` : ''}
      </div>
      <div class="ms">
        <div><span>首筆交易日</span><b>${esc(speed ? speed['首筆交易日'] : '—')}</b></div>
        <div><span>20% 達成</span><b>${units ? milestone(20) : '—'}</b></div>
        <div><span>50% 達成</span><b>${units ? milestone(50) : '—'}</b></div>
        <div><span>最新交易日</span><b>${esc(speed ? speed['最新交易日'] : '—')}</b></div>
      </div>
    </div>`;

  const curveCard = `
    <div class="card panel">
      <div class="ph"><h3>銷售速度</h3><small>${units ? '累計已售戶數佔總戶數' : '累計佔已售戶數（缺總戶數）'}</small></div>
      <div class="chart" id="cv"></div>
    </div>`;

  el.innerHTML = `
    <div class="det-h"><div><h2>${esc(nm)}</h2><p>${esc(subParts.join(' · '))}</p></div><span class="meta">點擊上方卡片切換建案</span></div>
    <div class="det">${statCard}${curveCard}</div>
    ${floorPanel(floor)}
    ${parkPanel(park)}`;

  const parkOk = park ? park.filter(parkValid) : null;
  DETAIL_CHARTS = { pts: pts.length ? pts : null, hasUnits: !!units, parkOk };
  drawDetailCharts();
  bindRoomFilter();
}

function drawDetailCharts() {
  const cv = $('cv');
  if (cv) {
    if (DETAIL_CHARTS.pts) curve(cv, DETAIL_CHARTS.pts, DETAIL_CHARTS.hasUnits);
    else cv.innerHTML = '<div class="empty">無法計算銷售速度</div>';
  }
  const pk = $('pkDots');
  if (pk && DETAIL_CHARTS.parkOk) parkTrend(pk, DETAIL_CHARTS.parkOk);
}

// ---------- 車位價格（4fr 摘要卡 : 8fr 走勢圖 + 下方全寬行情表） ----------
const PARK_COLORS = { B1: 'var(--acc)', B2: 'oklch(0.62 0.15 45)', B3: 'oklch(0.52 0.11 150)', B4: 'oklch(0.32 0.01 250)', 'B5+': 'oklch(0.32 0.01 250)', '1F': 'oklch(0.72 0.01 250)', '2F+': 'oklch(0.72 0.01 250)' };
const parkColor = f => PARK_COLORS[f] || 'oklch(0.72 0.01 250)';
const mLabel = m => `${m.slice(2, 4)}/${m.slice(5)}`;

function parkPanel(rows) {
  const head = '<div class="ph"><h3>車位價格</h3><small>萬元/位 · 已排除解約、特殊交易</small></div>';
  if (rows == null) return `<div class="panel sub-panel">${head}<div class="empty">車位資料讀取失敗</div></div>`;
  if (!rows.length) return `<div class="panel sub-panel">${head}<div class="empty">此建案沒有車位成交登錄</div></div>`;
  const ok = rows.filter(parkValid), zero = rows.filter(x => x.zero).length, low = rows.filter(x => x.q).length;
  const months = [...new Set(rows.map(x => x.m))].sort(), recent = new Set(months.slice(-6));
  const multi = rows.filter(x => x.n >= 2).length;

  // 主力類別：優先坡道平面，否則取有效位數最多的類別
  const rampOk = ok.filter(x => x.g === '坡道平面');
  const mainGroup = rampOk.length ? '坡道平面' : (PARK_GROUPS.map(([g]) => [g, ok.filter(x => x.g === g).length]).sort((a, b) => b[1] - a[1])[0]?.[0] || '');
  const mainRows = mainGroup ? ok.filter(x => x.g === mainGroup) : [];
  const mainPrices = mainRows.map(x => x.p);
  const mainMed = mainPrices.length ? med(mainPrices) : null;
  const mainRecent = mainRows.filter(x => recent.has(x.m)).map(x => x.p);
  const mainAreas = mainRows.map(x => x.a).filter(a => a > 0);
  const mainFloors = parkByFloor(mainRows).filter(f => f.f !== '未標示');
  let floorSpreadText = '—';
  if (mainFloors.length >= 2) {
    const first = mainFloors[0], last = mainFloors[mainFloors.length - 1];
    const diff = Math.round(first.med - last.med);
    const diffTag = diff > 0 ? `<em>差 ${diff} 萬</em>` : (diff < 0 ? `<em>反差 ${Math.abs(diff)} 萬</em>` : '');
    floorSpreadText = `${esc(first.f)} ${fi(first.med)} → ${esc(last.f)} ${fi(last.med)} 萬${diffTag}`;
  } else if (mainFloors.length === 1) {
    floorSpreadText = `${esc(mainFloors[0].f)} ${fi(mainFloors[0].med)} 萬`;
  }

  const statHtml = `
    <div class="pk-stat">
      <div>
        <div class="lb">${esc(mainGroup || '有效車位')}中位數</div>
        ${mainMed != null
          ? `<div class="big">${fi(mainMed)}<small>萬/位</small></div><div class="pk-sub">區間 ${fi(Math.min(...mainPrices))}–${fi(Math.max(...mainPrices))} 萬 · 共 ${mainRows.length} 位</div>`
          : '<div class="big na">無有效價格</div>'}
      </div>
      <div class="ms">
        <div><span>近 6 月中位數</span><b>${mainRecent.length ? `${fi(med(mainRecent))} 萬<em>${mainRecent.length} 位</em>` : '—'}</b></div>
        <div><span>樓層價差</span><b>${floorSpreadText}</b></div>
        <div><span>車位坪數中位數</span><b>${mainAreas.length ? `${f1(med(mainAreas))} 坪` : '—'}</b></div>
        <div><span>一戶多車位</span><b>${(multi / rows.length * 100).toFixed(0)}%<em>${multi} / ${rows.length} 位</em></b></div>
      </div>
    </div>`;

  // 類別 × 樓層明細表（計算同案最高中位數作為視覺對照長條基準）
  const groupEntries = [];
  let maxMed = 0;
  PARK_GROUPS.forEach(([g]) => {
    const gr = ok.filter(x => x.g === g);
    if (!gr.length) return;
    const fls = parkByFloor(gr);
    fls.forEach(f => { if (f.med > maxMed) maxMed = f.med; });
    groupEntries.push([g, gr, fls]);
  });

  let body = '';
  groupEntries.forEach(([g, gr, fls]) => {
    fls.forEach((f, i, arr) => {
      const fr = gr.filter(x => x.f === f.f), rc = fr.filter(x => recent.has(x.m)).map(x => x.p);
      const ar = fr.map(x => x.a).filter(a => a > 0), last = fr.reduce((a, x) => x.m > a ? x.m : a, '');
      const barPct = maxMed ? Math.max(8, Math.round(f.med / maxMed * 100)) : 0;
      body += `<tr>${i === 0 ? `<td class="pn" rowspan="${arr.length}">${g}</td>` : ''}`
        + `<td><i class="fdot" style="background:${parkColor(f.f)}"></i>${esc(f.f)}</td><td class="num">${f.n}</td>`
        + `<td class="num"><span class="pk-med-cell"><span class="pk-bar"><i style="width:${barPct}%;background:${parkColor(f.f)}"></i></span><b>${fi(f.med)}</b></span></td>`
        + `<td class="num">${f.lo === f.hi ? fi(f.lo) : `${fi(f.lo)}–${fi(f.hi)}`}</td>`
        + `<td class="num">${rc.length ? `${fi(med(rc))}<small>（${rc.length}）</small>` : '—'}</td>`
        + `<td class="num">${ar.length ? f1(med(ar)) : '—'}</td><td class="num">${last ? mLabel(last) : '—'}</td></tr>`;
    });
  });

  return `
    <div class="panel sub-panel">
      ${head}
      <div class="pk-top">
        ${statHtml}
        <div class="pk-chart-box">
          <div class="pk-cap">各樓層價格走勢（每點＝當月成交車位中位數，滑鼠移上或點按看數字）</div>
          <div class="chart" id="pkDots"></div>
        </div>
      </div>
      <div class="pk-detail">
        <div class="pk-detail-h"><h4>各類別 × 樓層行情明細</h4><span>有效 ${ok.length} 位 · 共 ${rows.length} 位登錄</span></div>
        <div class="ac-table-wrap"><table class="ac pkt">
          <thead><tr><th>類別</th><th>樓層</th><th class="num">車位數</th><th class="num">中位數（萬）</th><th class="num">最低–最高</th><th class="num">近 6 月中位數</th><th class="num">坪數</th><th class="num">最近成交</th></tr></thead>
          <tbody>${body || '<tr><td colspan="8">無有效價格</td></tr>'}</tbody>
        </table></div>
      </div>
      <div class="bd">${[
        `共 ${rows.length} 個車位`,
        zero ? `價格 0（含於房價或贈送）${zero} 個未計入` : '',
        low ? `${low} 個價格異常待確認未計入（坡道平面低於 ${PARK_LOW} 萬，或高於同案中位數 ${PARK_HIGH} 倍且坪數不大）` : '',
        '近 6 月＝此建案最後 6 個有成交的月份',
      ].filter(Boolean).join('；')}</div>
    </div>`;
}

// 各樓層價格走勢：一條線＝一個樓層（坡道平面優先），每點＝該月成交車位的價格中位數
function parkTrend(el, rows) {
  const ramp = rows.filter(x => x.g === '坡道平面');
  const use = ramp.length >= 3 ? ramp : rows.filter(x => x.g === (PARK_GROUPS.find(([g]) => rows.some(x => x.g === g)) || [''])[0]);
  if (!use.length) { el.innerHTML = '<div class="empty">無有效價格</div>'; return; }
  const ms = [...new Set(use.map(x => x.m))].sort();
  const months = [];
  for (let [y, m] = ms[0].split('-').map(Number); `${y}-${pad(m)}` <= ms[ms.length - 1]; m === 12 ? (y++, m = 1) : m++) months.push(`${y}-${pad(m)}`);
  const floors = [...new Set(use.map(x => x.f))].sort((a, b) => PARK_FLOORS.indexOf(a) - PARK_FLOORS.indexOf(b));
  const series = floors.map(f => ({ f, pts: months.map(m => { const a = use.filter(x => x.f === f && x.m === m).map(x => x.p); return a.length ? { v: med(a), n: a.length } : null; }) }));
  const all = series.flatMap(s => s.pts.filter(Boolean).map(p => p.v));
  const W = Math.max(el.clientWidth, 260), H = 260, pl = 40, pr = 14, pt = 14, pb = 28, iw = W - pl - pr, ih = H - pt - pb;
  const y = nice(Math.min(...all), Math.max(...all)), sy = v => pt + ih - (v - y.lo) / ((y.hi - y.lo) || 1) * ih;
  const sx = i => pl + (months.length === 1 ? iw / 2 : iw * i / (months.length - 1));
  const step = Math.ceil(months.length / (iw / 46));
  let s = `<svg width="${W}" height="${H}">`;
  y.t.forEach(t => { s += `<line class="gl" x1="${pl}" x2="${W - pr}" y1="${sy(t)}" y2="${sy(t)}"/><text class="ax" x="${pl - 8}" y="${sy(t) + 3.5}" text-anchor="end">${fi(t)}</text>`; });
  months.forEach((m, i) => { if (i % step === 0 || months.length <= 12) s += `<text class="ax" x="${sx(i)}" y="${H - 8}" text-anchor="middle">${mLabel(m)}</text>`; });
  series.forEach(sr => {
    const c = parkColor(sr.f), pts = sr.pts.map((p, i) => p && { x: sx(i), y: sy(p.v) }).filter(Boolean);
    s += `<path d="${pts.map((p, i) => `${i ? 'L' : 'M'}${p.x},${p.y}`).join('')}" fill="none" stroke="${c}" stroke-width="1.8" stroke-linejoin="round"/>`;
    pts.forEach(p => { s += `<circle cx="${p.x}" cy="${p.y}" r="3" fill="${c}"/>`; });
  });
  const cw = iw / Math.max(months.length - 1, 1);
  months.forEach((m, i) => {
    const lines = series.filter(sr => sr.pts[i]).map(sr => `${esc(sr.f)}　<b>${fi(sr.pts[i].v)} 萬</b>（${sr.pts[i].n} 位）`);
    if (lines.length) s += `<rect x="${sx(i) - cw / 2}" y="${pt}" width="${cw}" height="${ih}" fill="transparent" data-tip="${esc(`${mLabel(m)}<br>${lines.join('<br>')}`)}"/>`;
  });
  el.innerHTML = s + '</svg>';
  el.insertAdjacentHTML('beforeend', `<div class="gl2">${floors.map(f => `<span><i style="background:${parkColor(f)};height:3px;vertical-align:3px"></i>${esc(f)}</span>`).join('')}<span>${esc(use[0].g)}</span></div>`);
}

function curve(el, raw, hasUnits) {
  const pts = raw.map(p => ({ x: p['距首筆天數'], y: Math.min(p['銷售比例'], 100), d: p['日期'], c: p['累積交易筆數'] }));
  const W = Math.max(el.clientWidth, 260), H = 260, pl = 38, pr = 14, pt = 14, pb = 34;
  const iw = W - pl - pr, ih = H - pt - pb;
  const ymax = 100;
  const xm = Math.max(pts[pts.length - 1].x, 30);
  const sx = v => pl + v / xm * iw, sy = v => pt + ih - v / ymax * ih;
  const xs = Math.ceil(xm / 5 / 30) * 30 || 30;
  let s = `<svg width="${W}" height="${H}">`;
  [0, 20, 40, 60, 80, 100].forEach(t => {
    s += `<line class="gl" x1="${pl}" x2="${W - pr}" y1="${sy(t)}" y2="${sy(t)}"/><text class="ax" x="${pl - 8}" y="${sy(t) + 3.5}" text-anchor="end">${t}%</text>`;
  });
  for (let v = 0; v <= xm; v += xs) s += `<text class="ax" x="${sx(v)}" y="${H - 16}" text-anchor="middle">${v}</text>`;
  s += `<text class="ax" x="${pl + iw / 2}" y="${H}" text-anchor="middle">距首筆交易日（天）</text>`;
  if (hasUnits) {
    [20, 50].forEach(m => {
      const q = pts.find(p => p.y >= m);
      if (!q) return;
      s += `<line x1="${sx(q.x)}" x2="${sx(q.x)}" y1="${sy(q.y)}" y2="${pt + ih}" stroke="var(--acc)" stroke-dasharray="3 3"/>`
        + `<text x="${sx(q.x) + 6}" y="${sy(q.y) + 14}" style="font-size:11px;fill:var(--acc);font-weight:500">${m}% · 第 ${Math.round(q.x)} 天</text>`;
    });
  }
  const d = pts.map((q, i) => `${i ? 'L' : 'M'}${sx(q.x)},${sy(q.y)}`).join('');
  const L = pts[pts.length - 1];
  s += `<path d="M${sx(0)},${pt + ih}L${d.slice(1)}L${sx(L.x)},${pt + ih}Z" fill="var(--ink)" opacity=".05"/>`
    + `<path d="${d}" fill="none" stroke="var(--ink)" stroke-width="1.6"/>`
    + `<circle cx="${sx(L.x)}" cy="${sy(L.y)}" r="3.5" fill="var(--acc)"/>`;
  const step = Math.max(1, Math.floor(pts.length / 60));
  pts.forEach((q, i) => {
    if (i % step && i !== pts.length - 1) return;
    const t = esc(`${q.d}　第 ${Math.round(q.x)} 天<br>累計 ${q.c} 筆 · <b>${f1(q.y)}%</b>`);
    s += `<circle cx="${sx(q.x)}" cy="${sy(q.y)}" r="7" fill="transparent" data-tip="${t}"/>`;
  });
  el.innerHTML = s + '</svg>';
}

// ---------- 樓層單價分析（含各房型均價統計與互動篩選） ----------
function roomTypeOrder(raw) {
  const m = String(raw || '').match(/^(\d+)房$/);
  if (m) {
    const n = Number(m[1]);
    return n === 0 ? 90 : n;
  }
  return 99;
}
const roomTypeLabel = raw => (raw === '0房' ? '毛胚／開放' : raw);

function computeRoomStats(data) {
  const groups = {};
  const wingTypes = data.wingTypes || {};
  data.rows.forEach(r => {
    const raw = (r.roomType && r.roomType !== '—') ? r.roomType : wingTypes[r.wing];
    if (!raw || raw === '—') return;
    const w = r.count || 1;
    const g = groups[raw] = groups[raw] || { raw, label: roomTypeLabel(raw), sumP: 0, sumA: 0, n: 0, nA: 0, minP: Infinity, maxP: -Infinity, wings: new Set() };
    g.sumP += r.unitPriceWan * w;
    if (r.areaPing > 0) { g.sumA += r.areaPing * w; g.nA += w; }
    g.n += w;
    if (r.unitPriceWan < g.minP) g.minP = r.unitPriceWan;
    if (r.unitPriceWan > g.maxP) g.maxP = r.unitPriceWan;
    g.wings.add(r.wing);
  });
  return Object.values(groups)
    .map(g => ({ ...g, avgP: g.sumP / g.n, avgA: g.nA ? g.sumA / g.nA : 0, wingList: [...g.wings] }))
    .sort((a, b) => roomTypeOrder(a.raw) - roomTypeOrder(b.raw));
}

function floorPanel(data) {
  const head = '<div class="ph"><h3>樓層單價分析</h3><small>萬元/坪</small></div>';
  if (!data || !data.rows || !data.rows.length) {
    return `<div class="panel sub-panel">${head}<div class="empty">此建案無樓層分析資料（棟及號格式不支援）</div></div>`;
  }
  const prices = data.rows.map(r => r.unitPriceWan);
  const pl = Math.min(...prices), ph = Math.max(...prices);
  const lookup = {};
  data.rows.forEach(r => { lookup[`${r.wing}|${r.floor}`] = r; });

  // 統計列：樓層價差、房型均價（單坪售價）、戶別價差
  let sum = '';
  const st = data.stats || {};
  const rows = [];
  if (st.floorPremiumWan != null) {
    const yuan = Math.round(st.floorPremiumWan * 10000);
    rows.push(`<div class="fl-row"><span>樓層價差</span><b>每層約 ${yuan > 0 ? '+' : ''}${yuan.toLocaleString()} 元/坪</b></div>`);
  }

  const roomStats = computeRoomStats(data);
  if (roomStats.length) {
    const maxRoomAvg = roomStats.length >= 2 ? Math.max(...roomStats.map(r => r.avgP)) : -1;
    const interactive = roomStats.length >= 2;
    const rtChips = roomStats.map(rt => {
      const isHi = interactive && Math.abs(rt.avgP - maxRoomAvg) < 1e-6;
      const tip = esc(`<b>${esc(rt.label)}</b><br>均價 <b>${f1(rt.avgP)}</b> 萬/坪（${f1(rt.minP)}–${f1(rt.maxP)}）<br>均 ${f1(rt.avgA)} 坪 · ${rt.n} 筆 · ${esc(rt.wingList.map(wingShort).join('、'))}`);
      const inner = `<span class="rt-name">${esc(rt.label)}</span>`
        + `<span class="rt-price">${f1(rt.avgP)}<em>萬/坪</em></span>`
        + `<span class="rt-meta">${rt.avgA > 0 ? `${f1(rt.avgA)}坪 · ` : ''}${rt.n}筆</span>`;
      return interactive
        ? `<button type="button" class="rt-chip${isHi ? ' hi' : ''}" data-rt="${esc(rt.raw)}" data-tip="${tip}">${inner}</button>`
        : `<span class="rt-chip" data-tip="${tip}">${inner}</span>`;
    }).join('');
    rows.push(`<div class="fl-row"><span>房型均價</span><div class="rt-chips" id="rtChips">${rtChips}${interactive ? '<span class="rt-hint">點房型高亮對應欄位</span>' : ''}</div></div>`);
  }

  if (st.wingStats && st.wingStats.diffs && st.wingStats.diffs.length) {
    const ws = st.wingStats, last = ws.diffs.length - 1;
    const chips = ws.diffs.map((d, i) => {
      if (d.wing === ws.baseWing) return `<span class="chip base">${esc(wingShort(d.wing))} 基準</span>`;
      const tag = i === 0 && d.diffWan < 0 ? '<em>最低</em>' : (i === last && d.diffWan > 0 ? '<em>最高</em>' : '');
      return `<span class="chip ${i === last && d.diffWan > 0 ? 'hi' : ''}">${esc(wingShort(d.wing))} ${d.diffWan > 0 ? '+' : ''}${d.diffWan.toFixed(2)}${tag}</span>`;
    }).join('');
    const insuf = (ws.insufficient || []).length
      ? `<span class="chip insuf">${esc(ws.insufficient.map(wingShort).join('、'))} 資料不足</span>` : '';
    rows.push(`<div class="fl-row"><span>戶別價差</span><div class="chips">${chips}${insuf}</div></div>`);
  }
  if (rows.length) sum = `<div class="fl-sum">${rows.join('')}</div>`;

  let grid = `<tr><th class="fl"></th>${data.wings.map(w => {
    const type = (data.wingTypes || {})[w], area = (data.wingAreas || {})[w];
    const dispType = type ? roomTypeLabel(type) : '—';
    return `<th data-rt="${esc(type || '')}">${esc(wingHead(w))}<small>${esc(dispType)} · ${area ? f1(area) : '—'} 坪</small></th>`;
  }).join('')}</tr>`;
  data.floors.forEach(f => {
    grid += `<tr><td class="fl">${f}F</td>`;
    data.wings.forEach(w => {
      const wType = (data.wingTypes || {})[w] || '';
      const u = lookup[`${w}|${f}`];
      if (!u) { grid += `<td class="u" data-rt="${esc(wType)}" data-tip="${esc(`${esc(wingShort(w))} · ${f}F　未登錄`)}">—</td>`; return; }
      const k = (u.unitPriceWan - pl) / ((ph - pl) || 1);
      const extra = [u.count > 1 ? `均 ${u.count} 筆` : '', u.dblCar ? '雙車位' : ''].filter(Boolean).join(' · ');
      const t = `<b>${esc(wingShort(w))} · ${f}F</b>　${esc(u.txDate)}<br>${u.areaPing} 坪 · <b>${f1(u.unitPriceWan)}</b> 萬/坪 · 總價 ${fi(u.total / 10000)} 萬${extra ? '<br>' + extra : ''}`;
      grid += `<td class="${u.dblCar ? 'dbl' : ''}" data-rt="${esc(wType)}" style="background:${ramp(k)};color:${txt(k)}" data-tip="${esc(t)}">${f1(u.unitPriceWan)}</td>`;
    });
    grid += '</tr>';
  });

  return `
    <div class="panel sub-panel">
      ${head}${sum}
      <div class="gridwrap"><table class="fg" id="fgTable">${grid}</table></div>
      <div class="gl2">
        <span><i style="background:var(--lo)"></i>${f1(pl)}</span>
        <span><i style="background:var(--hi)"></i>${f1(ph)} 萬/坪</span>
        <span><i style="background:repeating-linear-gradient(45deg,transparent 0 3px,var(--line) 3px 4px);border:1px solid var(--line)"></i>未登錄</span>
        <span><i style="box-shadow:inset 0 0 0 1.5px var(--warn)"></i>雙車位</span>
        <span>戶別價差已扣除樓層影響</span>
      </div>
      <div class="bd">${[
        `表內 ${data.count} 格（同棟同戶別同樓層多筆合併為一格、顯示均價）`,
        data.cancelledCount ? `已排除解約 ${data.cancelledCount} 筆` : '',
        data.unparsedCount ? `棟號或樓層無法解析 ${data.unparsedCount} 筆未列入` : '',
      ].filter(Boolean).join('；')}</div>
    </div>`;
}

function bindRoomFilter() {
  const wrap = $('rtChips'), tbl = $('fgTable');
  if (!wrap || !tbl) return;
  let active = null;
  wrap.addEventListener('click', e => {
    const btn = e.target.closest('button.rt-chip[data-rt]');
    if (!btn) return;
    const rt = btn.dataset.rt;
    active = active === rt ? null : rt;
    wrap.querySelectorAll('button.rt-chip').forEach(b => b.classList.toggle('on', b.dataset.rt === active));
    tbl.querySelectorAll('[data-rt]').forEach(cell => {
      cell.classList.toggle('rt-dim', !!active && cell.dataset.rt !== active);
    });
  });
}

// ---------- 坪數區間比較 ----------
async function loadAreaCompare() {
  const min = parseFloat($('acMin').value), max = parseFloat($('acMax').value);
  const out = $('acOut');
  if (Number.isNaN(min) || Number.isNaN(max)) { out.innerHTML = '<div class="empty">請輸入最小與最大坪數</div>'; return; }
  const { params, months } = filterParams();
  if (months && !months.length) { out.innerHTML = '<div class="empty">此篩選條件無資料</div>'; return; }
  params.set('min_area', min); params.set('max_area', max);
  out.innerHTML = '<div class="empty">查詢中…</div>';
  try {
    const j = await Api.byArea(params);
    const list = (j.data && j.data.projects) || [];
    if (!list.length) { out.innerHTML = `<div class="empty">${min}～${max} 坪沒有符合的建案成交</div>`; return; }
    const body = list.map((p, i) => {
      const tl = p.timeline || {};
      const tx = p.matchedTransactions || [];
      const avgP = tx.length ? tx.reduce((s, x) => s + x.unitPriceWan, 0) / tx.length : null;
      const m = k => tl[k] != null ? `${tl[k]} 個月` : '—';
      return `<tr data-nm="${esc(p.projectName)}">
        <td class="rk">${i + 1}</td>
        <td class="pn">${esc(p.projectName)}${p.lowConfidence ? '<span class="low">樣本少</span>' : ''}</td>
        <td>${esc(p.city)}</td>
        <td class="num">${p.matchCount} / ${p.totalCount}<span style="color:var(--ink3)">（${f1(p.matchRatio)}%）</span></td>
        <td class="num">${p.paceMonthly != null ? f1(p.paceMonthly) : '—'} 筆/月</td>
        <td class="num">${m('20%耗時月數')}</td>
        <td class="num">${m('50%耗時月數')}</td>
        <td class="num">${avgP != null ? f1(avgP) : '—'}</td>
        <td class="num">${esc(tl['首筆交易日'] || '—')}</td>
      </tr>`;
    }).join('');
    out.innerHTML = `
      <div class="ac-sum">${min}～${max} 坪 · 共 ${list.length} 個建案有成交，依去化速度排序</div>
      <div class="ac-table-wrap"><table class="ac">
        <thead><tr><th></th><th>建案</th><th>區域</th><th class="num">符合筆數 / 總筆數</th><th class="num">去化速度</th><th class="num">20% 耗時</th><th class="num">50% 耗時</th><th class="num">符合戶均價 萬/坪</th><th class="num">首筆交易</th></tr></thead>
        <tbody>${body}</tbody>
      </table></div>`;
  } catch (err) {
    out.innerHTML = `<div class="empty">查詢失敗：${esc(err.message)}</div>`;
  }
}
$('acForm').addEventListener('submit', e => { e.preventDefault(); loadAreaCompare(); });
$('acOut').addEventListener('click', e => {
  const tr = e.target.closest('tr[data-nm]');
  if (tr) selectProject(tr.dataset.nm, true);
});

// ---------- 初始化與事件 ----------
function onFilterChange() {
  loadStats();
  if ($('acOut').innerHTML.trim()) loadAreaCompare();
}
const bind = (id, k) => $(id).addEventListener('change', e => { S[k] = e.target.value; onFilterChange(); });
bind('fYear', 'year'); bind('fRegion', 'region'); bind('fMonth', 'month');
$('fPeriod').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  S.period = b.dataset.v;
  [...$('fPeriod').children].forEach(x => x.classList.toggle('on', x === b));
  onFilterChange();
});
$('q').addEventListener('input', e => {
  S.q = e.target.value;
  const q = S.q.trim();
  const hit = q && ALL_ITEMS.find(x => x.nm.includes(q));
  renderMap();
  if (hit && hit.nm !== S.sel) selectProject(hit.nm, false);
});

async function loadMeta() {
  const [latest, summary] = await Promise.all([Api.latest(), Api.summary()]);
  $('stamp').textContent = fmtStamp(latest);
  const g = summary.groups || {};
  MONTHS = Object.keys(g.by_month || {}).filter(m => /^\d{4}-\d{2}$/.test(m)).sort();
  CITIES = Object.keys(g.by_city || {});
  const years = Object.keys(g.by_year || {}).sort().reverse();
  opt($('fYear'), [['all', '全部'], ...years.map(y => [y, y])]);
  opt($('fMonth'), [['all', '全部'], ...Array.from({ length: 12 }, (_, i) => [String(i + 1), `${i + 1}月`])]);
  buildRegionSelect($('fRegion'), CITIES);
  $('fYear').value = S.year; $('fMonth').value = S.month;
  $('fRegion').value = [...$('fRegion').options].some(o => o.value === S.region) ? S.region : 'all';
  S.region = $('fRegion').value;
}

async function loadPaceIndex() {
  try {
    const data = await Api.pace();
    const list = (data && data.projects) || [];
    PACE_MAP = new Map();
    list.forEach(p => {
      if (!p || !p.name) return;
      PACE_MAP.set(p.name, p);
      const nk = normName(p.name);
      if (nk && !PACE_MAP.has(nk)) PACE_MAP.set(nk, p);
    });
  } catch { /* pace 非必要，失敗時仍可正常顯示基本指標 */ }
}

async function init() {
  try {
    await Promise.all([loadMeta(), loadPaceIndex()]);
  } catch (err) {
    $('stamp').textContent = `讀取失敗：${err.message}`;
  }
  // 從比較分析頁點建案過來：projects.html#p=建案名稱（避免先抓第一案再重抓一次）
  let h = '';
  try { h = decodeURIComponent((location.hash.match(/^#p=(.+)$/) || [])[1] || ''); } catch { h = ''; }
  await loadStats(h || null);
}

$('refresh').addEventListener('click', async () => {
  const b = $('refresh');
  b.classList.add('spin'); b.disabled = true;
  try {
    await fetch(`${API}/refresh_data`, { method: 'POST' });
    Api.reset();
    await init();
  } finally {
    b.classList.remove('spin'); b.disabled = false;
  }
});

let rt;
addEventListener('resize', () => {
  clearTimeout(rt);
  rt = setTimeout(() => {
    const el = $('tm');
    if (ALL_ITEMS.length && (el.clientWidth !== TM.W || el.clientHeight !== TM.H)) renderMap();
    drawDetailCharts();
  }, 120);
});
document.fonts.ready.then(() => {
  drawDetailCharts();
});
init();
