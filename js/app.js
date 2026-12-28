import { SYSTEMS, FIXTURE_PRESETS, slopeFor, sewerDiameters, uid, newProject, normalizeProject, demoProject, makeFixture, makeSource, makeOutlet, makeCollector } from './model.js';
import { computePlan } from './planner.js';
import { renderScene, el, iconPos, manualRouteLine, laneFn } from './render.js';
import { sidePoint } from './graph.js';
import { MATERIALS, material, sizesOf, convertDiameter } from './materials.js';
import { buildScene } from './scene3d.js';
import { elevationData, elevationSvg, elevationScale, elevationsExport, elevationHeight } from './elevation.js';
import { projectOnSegment, wallA, wallB, wallLength, dist } from './geometry.js';

const STORAGE_KEY = 'flat-planner:project';
const $ = (s) => document.querySelector(s);
const svg = $('#canvas');
const world = $('#world');
const L = {
  background: $('#lBackground'), walls: $('#lWalls'), pipes: $('#lPipes'), fittings: $('#lFittings'),
  points: $('#lPoints'), labels: $('#lLabels'), overlay: $('#lOverlay'),
};

let project = load() || demoProject();
let plan = null;
let view = { scale: 0.12, tx: 40, ty: 40 };
let tool = 'select';
let selection = null;     // {kind:'wall'|'point', id}
let wallStart = null;     // начало текущей стены
let cursor = { x: 0, y: 0 };
let shift = false;
let drag = null;          // {type, ...}
let calib = null;         // точки калибровки подложки
let mode = 'plan';        // 'plan' | 'elev'
let routeStart = null;    // начало текущего ручного участка трассы/запрета
let routeClicks = [];     // клики текущего участка — по ним определяем сторону стены
const undoStack = [], redoStack = [];

// ---------- состояние ----------
function load() {
  try { const s = localStorage.getItem(STORAGE_KEY); return s ? normalizeProject(JSON.parse(s)) : null; } catch { return null; }
}
function save() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(project)); }
  catch { hint('Не удалось сохранить в браузере (слишком большая подложка?) — используйте «Сохранить».'); }
}
function snapshot() {
  undoStack.push(JSON.stringify(project));
  if (undoStack.length > 200) undoStack.shift();
  redoStack.length = 0;
}
function commit(fn) { snapshot(); fn(); changed(); }
function changed({ props = true } = {}) {
  save();
  plan = computePlan(project);
  render();
  if (props) renderProps();
  renderBom();
  renderSlopes();
}

// Поля уклона — по одному на каждый диаметр канализации в проекте.
// Перестраиваем только при смене набора диаметров, чтобы не сбивать фокус ввода.
let slopesKey = '';
function renderSlopes(force = false) {
  const ds = sewerDiameters(project);
  const key = ds.join(',');
  if (key === slopesKey && !force) return;
  slopesKey = key;
  const box = $('#slopes');
  box.replaceChildren();
  for (const d of ds) {
    const l = document.createElement('label');
    l.append(`Уклон канализации Ø${d}, %`);
    const i = document.createElement('input');
    Object.assign(i, { type: 'number', min: 0, step: 0.5, value: slopeFor(project.settings, d) });
    i.addEventListener('change', () => commit(() => { project.settings.sewerSlopes[d] = +i.value; }));
    l.append(i);
    box.append(l);
  }
}
function undo() {
  if (!undoStack.length) return;
  redoStack.push(JSON.stringify(project));
  project = normalizeProject(JSON.parse(undoStack.pop()));
  selection = null; changed(); syncSettings();
}
function redo() {
  if (!redoStack.length) return;
  undoStack.push(JSON.stringify(project));
  project = normalizeProject(JSON.parse(redoStack.pop()));
  selection = null; changed(); syncSettings();
}
function setProject(p) { snapshot(); project = normalizeProject(p); selection = null; wallStart = null; changed(); syncSettings(); fit(); }

// ---------- вид ----------
function render() {
  if (mode === 'elev') { renderElevations(); return; }
  world.setAttribute('transform', `translate(${view.tx} ${view.ty}) scale(${view.scale})`);
  renderScene(L, project, plan, view, selection);
  renderOverlay();
}

// ---------- развертка ----------
function setMode(m, scrollToWall) {
  mode = m;
  $('#modePlan').classList.toggle('active', m === 'plan');
  $('#modeElev').classList.toggle('active', m === 'elev');
  $('#elev').hidden = m !== 'elev';
  $('#stage').classList.toggle('elev-mode', m === 'elev');
  $('#tools').style.visibility = m === 'elev' ? 'hidden' : '';
  wallStart = null;
  render();
  if (m === 'elev' && scrollToWall) document.querySelector(`[id^="elev-${scrollToWall}:"]`)?.scrollIntoView({ block: 'start' });
}

function renderElevations() {
  const box = $('#elev');
  const scroll = box.scrollTop;
  box.replaceChildren();
  const data = elevationData(project, plan);
  if (!data.length) {
    box.innerHTML = '<p class="muted">Нет стен с трубами или точками подключения. Нарисуйте план и расставьте приборы.</p>';
    return;
  }
  const legend = document.createElement('p');
  legend.className = 'legend';
  legend.textContent = 'Развертки стен, на которых есть трубы или приборы. Размеры — от левого угла стены, высоты — от пола, мм. '
    + (Math.abs(project.settings.hotRouteHeight - project.settings.waterRouteHeight) < 1
      ? 'ХВС и ГВС идут на одной высоте рядом в глубину стены и разнесены здесь для наглядности. ' : '')
    + 'У прибора горячая вода показана слева, холодная справа. ◆ — проход трубы сквозь стену (гильза). '
    + 'У стены с трубами с обеих сторон — две развертки. '
    + (Object.values(plan.systems).some((r) => r.branches?.length)
      ? 'Подводки от коллектора идут на одной высоте рядом; здесь они нарисованы «этажами» друг над другом. ' : '')
    + 'Наведите на трубу или фитинг — появится подсказка.';
  box.append(legend);
  const sc = elevationScale(data, box.clientWidth - 48);
  const eview = elevationHeight(data, project);
  for (const d of data) {
    const card = document.createElement('section');
    card.className = `card${selection?.kind === 'wall' && selection.id === d.wall.id ? ' sel' : ''}`;
    card.id = `elev-${d.key}`;
    const head = document.createElement('header');
    const h = document.createElement('h3');
    h.textContent = `Стена ${d.index} · ${Math.round(d.L)} мм · сторона, видимая ${d.side}`;
    h.title = 'Выбрать стену';
    h.addEventListener('click', () => { selection = { kind: 'wall', id: d.wall.id }; renderProps(); render(); });
    head.append(h);
    button(head, 'На плане', () => { selection = { kind: 'wall', id: d.wall.id }; renderProps(); setMode('plan'); });
    card.append(head, elevationSvg(d, project, sc, eview));
    box.append(card);
  }
  box.scrollTop = scroll;
}
function toWorld(ev) {
  const r = svg.getBoundingClientRect();
  return { x: (ev.clientX - r.left - view.tx) / view.scale, y: (ev.clientY - r.top - view.ty) / view.scale };
}
function fit() {
  if (mode !== 'plan') { render(); return; } // холст скрыт — размеров нет
  const xs = [], ys = [];
  for (const w of project.walls) { xs.push(w.x1, w.x2); ys.push(w.y1, w.y2); }
  for (const p of project.points) { const i = iconPos(p); xs.push(p.x, i.x); ys.push(p.y, i.y); }
  const bg = project.background;
  if (bg?.src) { xs.push(bg.x, bg.x + bg.w * bg.scale); ys.push(bg.y, bg.y + bg.h * bg.scale); }
  if (!xs.length) { view = { scale: 0.12, tx: 40, ty: 40 }; render(); return; }
  const r = svg.getBoundingClientRect();
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const pad = project.settings.showDims ? 95 : 40; // место под внешние размерные цепочки
  const scale = Math.min((r.width - 2 * pad) / Math.max(maxX - minX, 500), (r.height - 2 * pad) / Math.max(maxY - minY, 500));
  view = { scale, tx: pad - minX * scale + ((r.width - 2 * pad) - (maxX - minX) * scale) / 2, ty: pad - minY * scale + ((r.height - 2 * pad) - (maxY - minY) * scale) / 2 };
  render();
}
let hintTimer;
function hint(text, ms = 3500) {
  const h = $('#hint'); h.textContent = text; h.classList.add('show');
  clearTimeout(hintTimer); hintTimer = setTimeout(() => h.classList.remove('show'), ms);
}

// ---------- привязки ----------
const px = (n) => n / view.scale;

function snapWallPoint(p) {
  // к концам стен
  let best = null, bd = px(12);
  for (const w of project.walls) for (const e of [wallA(w), wallB(w)]) {
    const d = dist(p, e); if (d < bd) { bd = d; best = { ...e }; }
  }
  if (best) return best;
  const st = +project.settings.gridStep || 1;
  const g = { x: Math.round(p.x / st) * st, y: Math.round(p.y / st) * st };
  if (wallStart && !shift) {
    if (Math.abs(g.x - wallStart.x) > Math.abs(g.y - wallStart.y)) g.y = wallStart.y; else g.x = wallStart.x;
  }
  // на тело стены (примыкание)
  for (const w of project.walls) {
    const pr = projectOnSegment(g, wallA(w), wallB(w));
    if (pr.dist < px(8)) return { x: Math.round(pr.point.x), y: Math.round(pr.point.y) };
  }
  return g;
}

/** Ближайшая стена к курсору: позиция на оси стены (шаг 10 мм) и нормаль в сторону курсора. */
function wallAnchor(p, tolPx = 30) {
  let best = null;
  for (const w of project.walls) {
    const pr = projectOnSegment(p, wallA(w), wallB(w));
    const tol = Math.max(px(tolPx), w.thickness / 2 + px(10));
    if (pr.dist <= tol && (!best || pr.dist < best.pr.dist)) best = { w, pr };
  }
  if (!best) return null;
  return anchorOn(best.w, p);
}
/** Точка на оси стены w ближе всего к p (шаг 10 мм). side: 1/-1 — сторона задана (левая/правая нормаль), иначе — по p. */
function anchorOn(w, p, side = 0) {
  const L = wallLength(w);
  const pr = projectOnSegment(p, wallA(w), wallB(w));
  const along = Math.round((pr.t * L) / 10) * 10;
  const t = L ? along / L : 0;
  const x = w.x1 + (w.x2 - w.x1) * t, y = w.y1 + (w.y2 - w.y1) * t;
  let nx = -(w.y2 - w.y1) / L, ny = (w.x2 - w.x1) / L;
  if (side ? side < 0 : (p.x - x) * nx + (p.y - y) * ny < 0) { nx = -nx; ny = -ny; }
  return { wall: w, along, L, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, nx: +nx.toFixed(6), ny: +ny.toFixed(6) };
}
/** Стена, на которой стоит точка (ось проходит через неё, нормаль точки поперёк стены). */
function wallOfPoint(pt) {
  let best = null;
  for (const w of project.walls) {
    const L = wallLength(w);
    if (!L) continue;
    const d = projectOnSegment(pt, wallA(w), wallB(w)).dist;
    const across = Math.abs(((w.x2 - w.x1) * (pt.nx ?? 0) + (w.y2 - w.y1) * (pt.ny ?? 0)) / L) < 0.01;
    if (d < 1 && (!best || (across && !best.across) || (across === best.across && d < best.d))) best = { w, d, across };
  }
  return best?.w || null;
}
/**
 * Перетаскивание точки вдоль её стены: сторона не меняется. Если курсор ближе к стене, которая
 * сходится с этой (в углу или Т-примыканием), точка переходит на неё, сторону берёт по курсору.
 */
function slideAnchor(st, c) {
  const w = st.wall;
  const on = (q, o) => projectOnSegment(q, wallA(o), wallB(o)).dist < 1;
  const touches = (o) => on(wallA(o), w) || on(wallB(o), w) || on(wallA(w), o) || on(wallB(w), o);
  let best = null;
  for (const o of project.walls) {
    if (o === w || o.allowPipes === false || !wallLength(o) || !touches(o)) continue;
    const d = projectOnSegment(c, wallA(o), wallB(o)).dist;
    if (!best || d < best.d) best = { o, d };
  }
  if (best && best.d < projectOnSegment(c, wallA(w), wallB(w)).dist) {
    st.wall = best.o;
    const a = anchorOn(best.o, c);
    st.side = sideOf(best.o, a);
    return a;
  }
  return anchorOn(w, c, st.side);
}
const sideOf = (w, pt) => (-(w.y2 - w.y1) * (pt.nx ?? 0) + (w.x2 - w.x1) * (pt.ny ?? 0) < 0 ? -1 : 1);

/**
 * Всё, что стоит на стенах, которые сейчас двигаются: точки (приборы, вводы, стояк, коллекторы),
 * концы ручных трасс, запретов и правок участков. Запоминаем положение вдоль стены и сторону.
 * movers: Map стена → двигающийся конец (1|2).
 */
function bindPointsToWalls(movers) {
  const binds = [];
  const onWall = (q, w) => projectOnSegment(q, wallA(w), wallB(w));
  const bind = (w, end, q, set, normal) => {
    const L = wallLength(w), pr = onWall(q, w);
    const lx = -(w.y2 - w.y1) / L, ly = (w.x2 - w.x1) / L;           // левая нормаль стены
    const side = normal ? (normal.x * lx + normal.y * ly < 0 ? -1 : 1) : 0;
    binds.push({ w, end, set, side, d: (end === 2 ? pr.t : 1 - pr.t) * L, t: pr.t,
      dir: { x: (w.x2 - w.x1) / L, y: (w.y2 - w.y1) / L } });
  };
  const nearest = (q) => {
    let best = null;
    for (const [w, end] of movers) {
      const d = onWall(q, w).dist;
      if (d < 1 && (!best || d < best.d)) best = { w, end, d };
    }
    return best;
  };
  for (const pt of project.points) {
    const b = nearest(pt);
    if (b) bind(b.w, b.end, pt, (x, y, n) => Object.assign(pt, { x, y }, n ? { nx: n.x, ny: n.y } : {}), { x: pt.nx ?? 0, y: pt.ny ?? 0 });
  }
  // отрезки на стенах: ручные трассы, запреты, правки участков
  for (const seg of [...project.routes, ...(project.sections || [])]) {
    const A = { x: seg.x1, y: seg.y1 }, B = { x: seg.x2, y: seg.y2 };
    const own = [...movers].find(([w]) => onWall(A, w).dist < 1 && onWall(B, w).dist < 1);
    const hasN = seg.nx !== undefined;
    const setEnd = (k, withN) => (x, y, n) => {
      seg[`x${k}`] = x; seg[`y${k}`] = y;
      if (withN && n) { seg.nx = n.x; seg.ny = n.y; }
    };
    if (own) {
      // отрезок лежит на сдвигаемой стене — оба конца едут с ней, сторона сохраняется
      const n = hasN ? { x: seg.nx, y: seg.ny } : null;
      bind(own[0], own[1], A, setEnd(1, hasN), n);
      bind(own[0], own[1], B, setEnd(2, hasN), n);
    } else {
      // отрезок на другой стене, но конец — в примыкании сдвигаемой (например, в углу): конец едет за ней
      for (const [k, q] of [[1, A], [2, B]]) {
        const b = nearest(q);
        if (b) bind(b.w, b.end, q, setEnd(k, false), null);
      }
    }
  }
  return binds;
}
/** Поставить привязанное обратно на свои стены после их перемещения. */
function followWalls(binds) {
  for (const { w, end, d, t, dir, side, set } of binds) {
    const L = wallLength(w);
    if (!L) continue;
    // стену только удлинили/укоротили — на том же расстоянии от неподвижного конца;
    // стену повернули или сдвинули — на той же доле длины (так сдвиг стены за оба конца ничего не смещает)
    const same = Math.abs((w.x2 - w.x1) / L * dir.x + (w.y2 - w.y1) / L * dir.y - 1) < 1e-9;
    const tt = same ? (end === 2 ? Math.min(d, L) / L : 1 - Math.min(d, L) / L) : t;
    const A = wallA(w), B = wallB(w);
    const lx = -(w.y2 - w.y1) / L, ly = (w.x2 - w.x1) / L;
    set(Math.round((A.x + (B.x - A.x) * tt) * 10) / 10, Math.round((A.y + (B.y - A.y) * tt) * 10) / 10,
      side ? { x: +(lx * side).toFixed(6), y: +(ly * side).toFixed(6) } : null);
  }
}

/**
 * Что двигается при переносе стены целиком: оба её конца, концы соседних стен в её углах
 * и концы стен, примыкающих к ней посередине (Т-образно).
 */
function wallMoveRefs(w) {
  const refs = [{ w, k: 1, x: w.x1, y: w.y1 }, { w, k: 2, x: w.x2, y: w.y2 }];
  const movers = new Map([[w, 2]]); // сама стена переносится без поворота — привязки по расстоянию от начала
  for (const o of project.walls) {
    if (o === w) continue;
    for (const k of [1, 2]) {
      const q = { x: o[`x${k}`], y: o[`y${k}`] };
      if (projectOnSegment(q, wallA(w), wallB(w)).dist < 1) {
        refs.push({ w: o, k, x: q.x, y: q.y });
        movers.set(o, k);
      }
    }
  }
  return { refs, binds: bindPointsToWalls(movers) };
}

// ---------- ручная правка трассы ----------
/** Привязка: сначала к узлам графа (углы, примыкания, приборы), иначе — на ось стены. */
function routeSnap(p) {
  let best = null, bd = px(12);
  if (plan) for (const n of plan.graph.nodes.values()) { const d = dist(p, n); if (d < bd) { bd = d; best = n; } }
  if (best) return { x: best.x, y: best.y };
  const a = wallAnchor(p);
  return a ? { x: a.x, y: a.y } : null;
}
/** Стена (с разрешёнными трубами), на которой лежат обе точки — участок должен идти вдоль одной стены. */
function commonWall(a, b) {
  return project.walls.find((w) => w.allowPipes !== false
    && projectOnSegment(a, wallA(w), wallB(w)).dist < 1.5 && projectOnSegment(b, wallA(w), wallB(w)).dist < 1.5);
}
function routeSystem() {
  const v = $('#routeSys').value;
  return tool === 'route' && v === 'all' ? null : v;
}
function routeClick(p) {
  const q = routeSnap(p);
  if (!q) { hint('Кликните на стене или рядом с ней.'); return; }
  if (!routeStart || dist(q, routeStart) < 1) { routeStart = q; routeClicks = [p]; renderOverlay(); return; }
  const sys = routeSystem();
  if (!sys) { hint('Для ручной трассы выберите систему: ХВС, ГВС или КАН.'); return; }
  if (!commonWall(routeStart, q)) {
    hint('Участок должен идти вдоль одной стены, где можно вести трубы. Поставьте промежуточную точку в углу.');
    return;
  }
  const r = { id: uid('r'), kind: tool === 'route' ? 'manual' : 'block', sys,
    x1: routeStart.x, y1: routeStart.y, x2: q.x, y2: q.y };
  if (r.kind === 'manual') {
    // сторона стены — та, с которой кликали (по сумме смещений кликов от оси стены)
    const w = commonWall(routeStart, q);
    const L = wallLength(w);
    let nx = -(w.y2 - w.y1) / L, ny = (w.x2 - w.x1) / L;
    const side = [...routeClicks, p].reduce((acc, c) => acc + (c.x - w.x1) * nx + (c.y - w.y1) * ny, 0);
    if (side < 0) { nx = -nx; ny = -ny; }
    Object.assign(r, { nx: +nx.toFixed(6), ny: +ny.toFixed(6) });
  }
  commit(() => project.routes.push(r));
  routeStart = q; routeClicks = [p]; renderOverlay();
}
function hitRoute(p) {
  for (let i = project.routes.length - 1; i >= 0; i--) {
    const r = project.routes[i];
    const ln = r.kind === 'manual' ? manualRouteLine(project, r) : r;
    const d = projectOnSegment(p, { x: ln.x1, y: ln.y1 }, { x: ln.x2, y: ln.y2 }).dist;
    if (d < px(6)) return r;
  }
  return null;
}

// ---------- участки труб (свой диаметр, у канализации — и уклон) ----------
const DIAMETERS = { sewer: [32, 40, 50, 75, 90, 110, 125, 160], water: [16, 20, 25, 32, 40, 50, 63] };
const sameSeg = (a, b) => (a.sys || 'sewer') === (b.sys || 'sewer')
  && ((a.x1 === b.x1 && a.y1 === b.y1 && a.x2 === b.x2 && a.y2 === b.y2)
  || (a.x1 === b.x2 && a.y1 === b.y2 && a.x2 === b.x1 && a.y2 === b.y1));
const runSeg = (run) => {
  const A = plan.graph.nodes.get(run.a), B = plan.graph.nodes.get(run.b);
  return { x1: A.x, y1: A.y, x2: B.x, y2: B.y };
};
/** Прямой участок трубы под курсором — любой видимой системы (кроме проходов сквозь стену и подводок от коллектора). */
function hitSection(p) {
  if (!plan) return null;
  const lane = laneFn(plan);
  let best = null;
  for (const sys of Object.keys(SYSTEMS)) {
    if (!project.settings.show[sys]) continue;
    for (const run of plan.systems[sys].runs) {
      if (run.strand) continue;
      const seg = runSeg(run);
      if (seg.x1 === seg.x2 && seg.y1 === seg.y2) continue;
      const d = projectOnSegment(p, sidePoint(plan.graph, run.a, lane(sys)), sidePoint(plan.graph, run.b, lane(sys))).dist;
      if (d < Math.max(run.d / 2, px(6)) && (!best || d < best.d)) best = { seg: { ...seg, sys }, d };
    }
  }
  return best && { kind: 'section', ...best.seg };
}
const findRun = (sel) => plan.systems[sel.sys].runs.find((run) => !run.strand && sameSeg({ ...runSeg(run), sys: sel.sys }, sel));
/** Записать ручные параметры участка; пустые значения — авто. Без параметров участок удаляется. */
function setSection(sel, patch) {
  commit(() => {
    let sec = project.sections.find((x) => sameSeg(x, sel));
    if (!sec) { sec = { id: uid('s'), sys: sel.sys, x1: sel.x1, y1: sel.y1, x2: sel.x2, y2: sel.y2 }; project.sections.push(sec); }
    Object.assign(sec, patch);
    for (const k of ['diameter', 'slope']) if (sec[k] === undefined || sec[k] === null || sec[k] === '') delete sec[k];
    if (sec.diameter === undefined && sec.slope === undefined) project.sections = project.sections.filter((x) => x !== sec);
  });
}

// ---------- попадания ----------
function hitPoint(p) {
  for (let i = project.points.length - 1; i >= 0; i--) {
    const pt = project.points[i];
    if (dist(p, iconPos(pt)) < Math.max(130, px(8)) || dist(p, pt) < px(6)) return pt;
  }
  return null;
}
function hitWallEnd(p) {
  for (const w of project.walls) {
    if (dist(p, wallA(w)) < px(8)) return { x: w.x1, y: w.y1 };
    if (dist(p, wallB(w)) < px(8)) return { x: w.x2, y: w.y2 };
  }
  return null;
}
function hitWall(p) {
  let best = null;
  for (const w of project.walls) {
    const d = projectOnSegment(p, wallA(w), wallB(w)).dist;
    if (d < Math.max(w.thickness / 2, px(6)) && (!best || d < best.d)) best = { w, d };
  }
  return best?.w || null;
}

// ---------- инструменты ----------
function setTool(t) {
  tool = t; wallStart = null; calib = null; routeStart = null;
  document.querySelectorAll('#tools [data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
  const hints = {
    wall: 'Клик — точка стены. Esc или правый клик — закончить цепочку. Shift — произвольный угол.',
    fixture: 'Кликните у стены со стороны помещения, где стоит прибор.',
    'source-cold': 'Кликните у стены в месте ввода холодной воды.',
    'source-hot': 'Кликните у стены в месте ввода горячей воды.',
    outlet: 'Кликните у стены в месте подключения к стояку канализации.',
    collector: 'Коллектор: кликните у стены. Первый — ХВС, второй — ГВС. С коллектором к каждому прибору идёт своя труба.',
    route: 'Ручная трасса: кликайте по узлам вдоль стен с той стороны стены, где пойдёт труба. Систему выберите в списке. Esc — закончить.',
    block: 'Запрет: отметьте кликами участок стены, где трубу вести нельзя. «все» — для всех систем. Esc — закончить.',
  };
  if (hints[t]) hint(hints[t]);
  renderOverlay();
}

function renderOverlay() {
  L.overlay.replaceChildren();
  if (tool === 'wall') {
    const p = snapWallPoint(cursor);
    el('circle', { cx: p.x, cy: p.y, r: px(4), fill: '#2563eb' }, L.overlay);
    if (wallStart) {
      el('line', { x1: wallStart.x, y1: wallStart.y, x2: p.x, y2: p.y, stroke: '#2563eb88',
        'stroke-width': project.settings.wallThickness }, L.overlay);
      el('text', { x: (wallStart.x + p.x) / 2, y: (wallStart.y + p.y) / 2 - px(10), 'font-size': px(12), fill: '#2563eb',
        'text-anchor': 'middle', class: 'lbl', 'stroke-width': px(3) }, L.overlay, Math.round(dist(wallStart, p)));
    }
  } else if (['fixture', 'source-cold', 'source-hot', 'outlet', 'collector'].includes(tool)) {
    const a = wallAnchor(cursor);
    if (a) {
      el('circle', { cx: a.x, cy: a.y, r: px(4), fill: '#2563eb' }, L.overlay);
      el('line', { x1: a.x, y1: a.y, x2: a.x + a.nx * 260, y2: a.y + a.ny * 260, stroke: '#2563eb', 'stroke-width': px(1.5) }, L.overlay);
    }
  } else if (tool === 'route' || tool === 'block') {
    const q = routeSnap(cursor);
    if (q) el('circle', { cx: q.x, cy: q.y, r: px(4), fill: '#2563eb' }, L.overlay);
    if (routeStart) {
      el('circle', { cx: routeStart.x, cy: routeStart.y, r: px(4), fill: '#16a34a' }, L.overlay);
      if (q) {
        const ok = commonWall(routeStart, q) && routeSystem();
        el('line', { x1: routeStart.x, y1: routeStart.y, x2: q.x, y2: q.y, stroke: ok ? '#16a34a' : '#dc2626',
          'stroke-width': px(3), 'stroke-dasharray': ok ? null : `${px(6)} ${px(4)}` }, L.overlay);
        el('text', { x: (routeStart.x + q.x) / 2, y: (routeStart.y + q.y) / 2 - px(10), 'font-size': px(12),
          fill: ok ? '#16a34a' : '#dc2626', 'text-anchor': 'middle', class: 'lbl', 'stroke-width': px(3) },
        L.overlay, Math.round(dist(routeStart, q)));
      }
    }
  } else if (tool === 'calibrate' && calib?.length === 1) {
    el('line', { x1: calib[0].x, y1: calib[0].y, x2: cursor.x, y2: cursor.y, stroke: '#d97706', 'stroke-width': px(2) }, L.overlay);
  }
}

function placePoint(p) {
  const a = wallAnchor(p);
  if (!a) { hint('Кликните ближе к стене — точки ставятся только на стены.'); return; }
  let pt;
  if (tool === 'fixture') pt = makeFixture($('#fixturePreset').value, a.x, a.y, a.nx, a.ny);
  else if (tool === 'outlet') pt = makeOutlet(a.x, a.y, a.nx, a.ny, +project.settings.sewerOutletHeight);
  else if (tool === 'collector') {
    // первый коллектор — ХВС, второй — ГВС (систему можно поменять в свойствах)
    const has = (sys) => project.points.some((q) => q.type === 'collector' && q.system === sys);
    pt = makeCollector(has('cold') && !has('hot') ? 'hot' : 'cold', a.x, a.y, a.nx, a.ny);
  }
  else {
    const sys = tool === 'source-cold' ? 'cold' : 'hot';
    // ввод по умолчанию — на высоте своей трассы, без лишнего подъёма
    pt = makeSource(sys, a.x, a.y, a.nx, a.ny, +project.settings[sys === 'hot' ? 'hotRouteHeight' : 'waterRouteHeight']);
  }
  const same = project.points.filter((q) => q.type === 'fixture' && q.preset === pt.preset).length;
  if (pt.type === 'fixture' && same) pt.name += ` ${same + 1}`;
  commit(() => project.points.push(pt));
  selection = { kind: 'point', id: pt.id }; renderProps(); render();
}

svg.addEventListener('contextmenu', (e) => e.preventDefault());

svg.addEventListener('pointerdown', (ev) => {
  svg.setPointerCapture(ev.pointerId);
  const p = toWorld(ev);
  if (ev.button === 1 || ev.button === 2 || (ev.button === 0 && ev.altKey)) {
    if (ev.button === 2 && tool === 'wall' && wallStart) { wallStart = null; renderOverlay(); return; }
    if (ev.button === 2 && routeStart) { routeStart = null; renderOverlay(); return; }
    drag = { type: 'pan', sx: ev.clientX, sy: ev.clientY, tx: view.tx, ty: view.ty };
    return;
  }
  if (ev.button !== 0) return;

  if (tool === 'wall') {
    const q = snapWallPoint(p);
    if (wallStart && dist(q, wallStart) > 1) {
      const w = { id: uid('w'), x1: wallStart.x, y1: wallStart.y, x2: q.x, y2: q.y,
        thickness: +project.settings.wallThickness, allowPipes: true };
      commit(() => project.walls.push(w));
    }
    wallStart = q; renderOverlay();
    return;
  }
  if (['fixture', 'source-cold', 'source-hot', 'outlet', 'collector'].includes(tool)) { placePoint(p); return; }
  if (tool === 'route' || tool === 'block') { routeClick(p); return; }
  if (tool === 'calibrate') {
    calib = [...(calib || []), p];
    if (calib.length === 2) finishCalibration();
    return;
  }
  if (tool === 'bgmove') {
    if (!project.background) return;
    snapshot();
    drag = { type: 'bg', start: p, x: project.background.x, y: project.background.y };
    return;
  }

  // выбор; у выбранной стены её концы — в первую очередь (иначе их перекроют трассы и точки в углу)
  const end = selection?.kind === 'wall' ? hitWallEnd(p) : null;
  if (end) {
    snapshot();
    const refs = [];
    for (const w of project.walls) {
      if (w.x1 === end.x && w.y1 === end.y) refs.push([w, 1]);
      if (w.x2 === end.x && w.y2 === end.y) refs.push([w, 2]);
    }
    drag = { type: 'wallEnd', refs, moved: false, binds: bindPointsToWalls(new Map(refs)) };
    return;
  }
  const pt = hitPoint(p);
  // выбранную стену тянем целиком: соседние стены, примыкающие к ней концами, растягиваются следом
  if (!pt && selection?.kind === 'wall') {
    const w = project.walls.find((x) => x.id === selection.id);
    if (w && hitWall(p) === w) {
      snapshot();
      drag = { type: 'wallMove', start: p, ...wallMoveRefs(w), moved: false };
      return;
    }
  }
  if (pt) {
    selection = { kind: 'point', id: pt.id };
    snapshot();
    const pw = wallOfPoint(pt);
    drag = { type: 'point', id: pt.id, moved: false, wall: pw, side: pw ? sideOf(pw, pt) : 0 };
    renderProps(); render(); return;
  }
  const rt = hitRoute(p);
  if (rt) { selection = { kind: 'route', id: rt.id }; renderProps(); render(); return; }
  const sc = hitSection(p);
  if (sc) { selection = sc; renderProps(); render(); return; }
  const w = hitWall(p);
  selection = w ? { kind: 'wall', id: w.id } : null;
  renderProps(); render();
});

svg.addEventListener('pointermove', (ev) => {
  cursor = toWorld(ev);
  $('#status').textContent = `x ${Math.round(cursor.x)}  y ${Math.round(cursor.y)} мм · масштаб ${(view.scale * 1000).toFixed(0)} px/м`;
  if (drag?.type === 'pan') {
    view.tx = drag.tx + ev.clientX - drag.sx; view.ty = drag.ty + ev.clientY - drag.sy;
    world.setAttribute('transform', `translate(${view.tx} ${view.ty}) scale(${view.scale})`);
    return;
  }
  if (drag?.type === 'point') {
    const pt = project.points.find((q) => q.id === drag.id);
    // вдоль своей стены; Alt — свободно, на любую стену (как при установке); точка не на стене — тоже свободно
    const a = drag.wall && !ev.altKey ? slideAnchor(drag, cursor) : wallAnchor(cursor);
    if (pt && a) {
      if (ev.altKey && a.wall) { drag.wall = a.wall; drag.side = sideOf(a.wall, a); }
      Object.assign(pt, { x: a.x, y: a.y, nx: a.nx, ny: a.ny }); drag.moved = true; changed({ props: false });
      $('#status').textContent += ` · «${pt.name}»: ${Math.round(a.along)} / ${Math.round(a.L - a.along)} мм до концов стены`;
    }
    return;
  }
  if (drag?.type === 'wallEnd') {
    const st = +project.settings.gridStep || 1;
    const q = { x: Math.round(cursor.x / st) * st, y: Math.round(cursor.y / st) * st };
    for (const [w, i] of drag.refs) { w[`x${i}`] = q.x; w[`y${i}`] = q.y; }
    followWalls(drag.binds); // приборы, вводы и ручные трассы на этих стенах едут вместе со стеной
    drag.moved = true; changed({ props: false });
    return;
  }
  if (drag?.type === 'wallMove') {
    const st = +project.settings.gridStep || 1;
    const dx = Math.round((cursor.x - drag.start.x) / st) * st, dy = Math.round((cursor.y - drag.start.y) / st) * st;
    for (const r of drag.refs) { r.w[`x${r.k}`] = r.x + dx; r.w[`y${r.k}`] = r.y + dy; }
    followWalls(drag.binds);
    drag.moved = dx !== 0 || dy !== 0 || drag.moved; changed({ props: false });
    return;
  }
  if (drag?.type === 'bg') {
    project.background.x = drag.x + cursor.x - drag.start.x;
    project.background.y = drag.y + cursor.y - drag.start.y;
    render(); return;
  }
  renderOverlay();
});

svg.addEventListener('pointerup', () => {
  if (drag && 'moved' in drag && !drag.moved) undoStack.pop(); // клик без перемещения — не засоряем историю
  if (drag?.type === 'bg') save();
  if (drag && drag.type !== 'pan') renderProps();
  drag = null;
});

svg.addEventListener('wheel', (ev) => {
  ev.preventDefault();
  const r = svg.getBoundingClientRect();
  const mx = ev.clientX - r.left, my = ev.clientY - r.top;
  const k = Math.exp(-ev.deltaY * 0.0015);
  const scale = Math.min(5, Math.max(0.01, view.scale * k));
  view.tx = mx - (mx - view.tx) * (scale / view.scale);
  view.ty = my - (my - view.ty) * (scale / view.scale);
  view.scale = scale;
  render();
}, { passive: false });

window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Shift') shift = true;
  if (ev.target.matches('input, select, textarea')) return;
  if ((ev.ctrlKey || ev.metaKey) && ev.code === 'KeyZ') { ev.preventDefault(); ev.shiftKey ? redo() : undo(); return; }
  if ((ev.ctrlKey || ev.metaKey) && ev.code === 'KeyY') { ev.preventDefault(); redo(); return; }
  if (ev.key === 'Escape') {
    if (wallStart || routeStart) { wallStart = null; routeStart = null; renderOverlay(); } else setTool('select');
  }
  if (ev.code === 'KeyR' && mode === 'plan' && !ev.ctrlKey && !ev.metaKey) setTool('route');
  if (ev.code === 'KeyB' && mode === 'plan') setTool('block');
  if (ev.key === 'Delete' || ev.key === 'Backspace') deleteSelection();
  if (ev.code === 'KeyV' && mode === 'plan') setTool('select');
  if (ev.code === 'KeyW' && mode === 'plan') setTool('wall');
  if (ev.code === 'KeyF' && mode === 'plan') fit();
  if (ev.code === 'KeyP') setMode('plan');
  if (ev.code === 'KeyE') setMode('elev');
});
window.addEventListener('keyup', (ev) => { if (ev.key === 'Shift') shift = false; });
window.addEventListener('resize', render);

function deleteSelection() {
  if (!selection) return;
  const { kind, id } = selection;
  commit(() => {
    if (kind === 'wall') project.walls = project.walls.filter((w) => w.id !== id);
    else if (kind === 'route') project.routes = project.routes.filter((r) => r.id !== id);
    else if (kind === 'section') project.sections = project.sections.filter((x) => !sameSeg(x, selection));
    else project.points = project.points.filter((p) => p.id !== id);
  });
  selection = null; renderProps(); render();
}

// ---------- панель свойств ----------
function field(parent, label, value, onChange, type = 'number', attrs = {}) {
  const l = document.createElement('label');
  l.append(label);
  const i = document.createElement('input');
  i.type = type;
  Object.assign(i, attrs);
  if (type === 'checkbox') i.checked = !!value; else i.value = value;
  i.addEventListener('change', () => commit(() => onChange(type === 'checkbox' ? i.checked : type === 'number' ? +i.value : i.value)));
  l.append(i);
  parent.append(l);
  return i;
}
function button(parent, text, fn, cls) {
  const b = document.createElement('button'); b.textContent = text; if (cls) b.className = cls;
  b.addEventListener('click', fn); parent.append(b); return b;
}

function renderProps() {
  const box = $('#props');
  box.replaceChildren();
  box.className = 'panel form';
  if (!selection) {
    box.innerHTML = '<p class="muted">Выберите стену, точку или участок трубы (у участка можно поменять диаметр, '
      + 'у канализации — и уклон). Колесо — масштаб, правая/средняя кнопка — сдвиг.</p>';
    return;
  }
  if (selection.kind === 'wall') {
    const w = project.walls.find((x) => x.id === selection.id);
    if (!w) { selection = null; return renderProps(); }
    const h = document.createElement('p'); h.innerHTML = '<b>Стена</b>'; box.append(h);
    const tip = document.createElement('p'); tip.className = 'muted';
    tip.textContent = 'Тяните стену мышкой — она переносится целиком, соседние стены растягиваются следом; '
      + 'тяните за кружок на конце — меняется только этот конец.';
    box.append(tip);
    field(box, 'Длина, мм', Math.round(wallLength(w)), (v) => {
      const L0 = wallLength(w); if (!L0 || v <= 0) return;
      const binds = bindPointsToWalls(new Map([[w, 2]]));
      w.x2 = Math.round(w.x1 + (w.x2 - w.x1) * v / L0); w.y2 = Math.round(w.y1 + (w.y2 - w.y1) * v / L0);
      followWalls(binds);
    }, 'number', { min: 1, step: 10 });
    field(box, 'Толщина, мм', w.thickness, (v) => { w.thickness = v; }, 'number', { min: 10, step: 10 });
    field(box, 'Можно вести трубы', w.allowPipes !== false, (v) => { w.allowPipes = v; }, 'checkbox');
    const row = document.createElement('div'); row.className = 'row'; box.append(row);
    button(row, 'Развертка стены', () => setMode('elev', w.id));
    button(row, 'Удалить стену', deleteSelection, 'danger');
    return;
  }
  if (selection.kind === 'section') {
    const run = plan && findRun(selection);
    if (!run) { selection = null; return renderProps(); }
    const sec = project.sections.find((x) => sameSeg(x, selection));
    const sewer = selection.sys === 'sewer';
    const r = plan.systems[selection.sys];
    const h = document.createElement('p');
    h.innerHTML = `<b>Участок: ${SYSTEMS[selection.sys].title.toLowerCase()}</b>`;
    box.append(h);
    const sizes = DIAMETERS[sewer ? 'sewer' : 'water'];

    const ld = document.createElement('label'); ld.append('Диаметр, мм');
    const sd = document.createElement('select');
    sd.add(new Option(sec?.diameter ? 'авто' : `авто (Ø${run.d})`, ''));
    for (const d of sizes) sd.add(new Option(`Ø${d}`, d, false, +sec?.diameter === d));
    if (sec?.diameter && !sizes.includes(+sec.diameter)) sd.add(new Option(`Ø${sec.diameter}`, sec.diameter, false, true));
    sd.addEventListener('change', () => setSection(selection, { diameter: sd.value ? +sd.value : undefined }));
    ld.append(sd); box.append(ld);

    if (sewer) {
      const ls = document.createElement('label'); ls.append('Уклон, %');
      const si = document.createElement('input');
      Object.assign(si, { type: 'number', min: 0, step: 0.5, value: sec?.slope ?? '',
        placeholder: `по Ø (${slopeFor(project.settings, run.d)})`, title: 'Пусто — уклон по диаметру из «Параметров труб»' });
      si.addEventListener('change', () => setSection(selection, { slope: si.value === '' ? undefined : +si.value }));
      ls.append(si); box.append(ls);
    }

    const ha = r.heights.get(run.a), hb = r.heights.get(run.b);
    const info = document.createElement('p'); info.className = 'muted';
    info.textContent = `Длина ${Math.round(run.len)} мм, сейчас Ø${run.d}. `
      + (sewer
        ? `Высота оси: ${Math.round(Math.min(ha, hb))} → ${Math.round(Math.max(ha, hb))} мм. Увеличенный диаметр тянется вниз по течению до стояка.`
        : `Высота оси: ${Math.round(ha)} мм. Увеличенный диаметр тянется к вводу; концевой отвод к прибору можно сделать тоньше.`);
    box.append(info);
    const row = document.createElement('div'); row.className = 'row'; box.append(row);
    if (sec) button(row, 'Сбросить к авто', deleteSelection);
    return;
  }
  if (selection.kind === 'route') {
    const r = project.routes.find((x) => x.id === selection.id);
    if (!r) { selection = null; return renderProps(); }
    const h = document.createElement('p');
    h.innerHTML = r.kind === 'manual' ? '<b>Ручной участок трассы</b>' : '<b>Запрет трассы</b>';
    box.append(h);
    const l = document.createElement('label'); l.append('Система');
    const sel = document.createElement('select');
    for (const k of Object.keys(SYSTEMS)) sel.add(new Option(SYSTEMS[k].title, k, false, r.sys === k));
    if (r.kind === 'block') sel.add(new Option('Все системы', 'all', false, r.sys === 'all'));
    sel.addEventListener('change', () => commit(() => { r.sys = sel.value; }));
    l.append(sel); box.append(l);
    const info = document.createElement('p'); info.className = 'muted';
    info.textContent = `Длина ${Math.round(Math.hypot(r.x2 - r.x1, r.y2 - r.y1))} мм. `
      + (r.kind === 'manual' ? 'Труба обязательно проходит здесь, остальные приборы могут подключаться к ней.'
        : 'Трасса обходит этот участок стены.');
    box.append(info);
    const row = document.createElement('div'); row.className = 'row'; box.append(row);
    button(row, 'Удалить', deleteSelection, 'danger');
    return;
  }
  const p = project.points.find((x) => x.id === selection.id);
  if (!p) { selection = null; return renderProps(); }
  const kinds = { fixture: 'Точка разбора', source: `Ввод ${SYSTEMS[p.system]?.title || ''}`, outlet: 'Выпуск в стояк канализации',
    collector: `Коллектор ${SYSTEMS[p.system]?.title || ''}` };
  const h = document.createElement('p'); h.innerHTML = `<b>${kinds[p.type]}</b>`; box.append(h);
  field(box, 'Название', p.name, (v) => { p.name = v; }, 'text');
  if (p.type === 'fixture') {
    field(box, 'Холодная вода', p.cold, (v) => { p.cold = v; }, 'checkbox');
    field(box, 'Горячая вода', p.hot, (v) => { p.hot = v; }, 'checkbox');
    field(box, 'Слив в канализацию', p.drain, (v) => { p.drain = v; }, 'checkbox');
    field(box, 'Высота выхода воды, мм', p.waterHeight, (v) => { p.waterHeight = v; }, 'number', { step: 10 });
    field(box, 'Высота слива, мм', p.drainHeight, (v) => { p.drainHeight = v; }, 'number', { step: 10 });
    field(box, 'Ø слива, мм', +p.drainDiameter > 0 ? p.drainDiameter : '', (v) => { p.drainDiameter = v > 0 ? v : 0; },
      'number', { min: 0, step: 1, placeholder: `общий (${project.settings.sewerDiameter})`,
        title: 'Пусто — общий диаметр канализации. Трасса от прибора до стояка будет не тоньше этого диаметра.' });
  } else {
    if (p.type === 'source' || p.type === 'collector') {
      const l = document.createElement('label'); l.append('Система');
      const s = document.createElement('select');
      for (const k of ['cold', 'hot']) s.add(new Option(SYSTEMS[k].title, k, false, p.system === k));
      s.addEventListener('change', () => commit(() => { p.system = s.value; }));
      l.append(s); box.append(l);
    }
    field(box, 'Высота подключения, мм', p.height, (v) => { p.height = v; }, 'number', { step: 10 });
  }
  const info = document.createElement('p'); info.className = 'muted';
  info.textContent = `Положение: x ${Math.round(p.x)}, y ${Math.round(p.y)} мм`;
  box.append(info);
  if (p.type === 'collector' && plan) {
    const r = plan.systems[p.system];
    const list = r.collectorOutlets?.get(p.id) || [];
    const c = document.createElement('p'); c.className = 'muted';
    c.textContent = list.length ? `Выходов: ${list.length} — ${list.join(', ')}. Подводки Ø${r.branchDiameter}.`
      : 'К коллектору пока не подключено ни одного прибора.';
    box.append(c);
  }
  const conn = plan && Object.values(plan.systems).flatMap((r) => r.connections.filter((c) => c.point.id === p.id && !c.outlet)
    .map((c) => `${SYSTEMS[r.sys].label}: труба h=${Math.round(c.hp)} мм${c.vertical ? `, вертикаль ${Math.round(c.vertical)} мм` : ''}`));
  if (conn?.length) { const c = document.createElement('p'); c.className = 'muted'; c.innerHTML = conn.join('<br>'); box.append(c); }
  const row = document.createElement('div'); row.className = 'row'; box.append(row);
  button(row, 'Другая сторона стены', () => commit(() => { p.nx = -p.nx; p.ny = -p.ny; }));
  button(row, 'Удалить', deleteSelection, 'danger');
}

// ---------- спецификация ----------
const fmtM = (mm) => (mm / 1000).toFixed(2);
function renderBom() {
  const w = $('#warnings');
  w.replaceChildren();
  for (const t of plan.warnings) { const d = document.createElement('div'); d.className = 'warn'; d.textContent = t; w.append(d); }
  w.style.display = plan.warnings.length ? '' : 'none';

  const box = $('#bom');
  if (!plan.bom.length) { box.innerHTML = '<p class="muted">Нарисуйте стены, поставьте вводы, стояк и приборы — трассы и спецификация появятся автоматически.</p>'; return; }
  let html = '';
  const pipeRows = (pipes) => pipes.map((p) => `<tr><td>Труба Ø${p.d}: по стенам</td><td class="n">${fmtM(p.horiz)} м</td></tr>`
    + `<tr><td>вертикальные отводы</td><td class="n">${fmtM(p.vert)} м</td></tr>`
    + `<tr><td>Ø${p.d} итого с запасом ${project.settings.reservePercent}%</td><td class="n">${fmtM(p.withReserve)} м</td></tr>`
    + (p.cutting ? `<tr><td><b>Труба Ø${p.d} по ${fmtM(p.cutting.stock)} м — по раскрою</b></td>`
      + `<td class="n"><b>${p.cutting.count} шт</b></td></tr>` : '')).join('');
  // раскрой: что из какой трубы резать
  const cuts = (pipes) => pipes.map((p) => {
    if (!p.cutting) return `<div class="cuts">Отрезки Ø${p.d}, мм: ${p.cuts.join(', ')}</div>`;
    const c = p.cutting;
    const rows = c.bars.map((b, i) => `<li>${b.whole ? `${b.pieces[0]} — целая (на стык)` : b.pieces.join(' + ')}`
      + `${b.rest ? ` <span class="rest">ост. ${b.rest}</span>` : ''}</li>`).join('');
    return `<details class="cuts"><summary>Раскрой Ø${p.d}: ${c.count} × ${c.stock} мм, отходы ${fmtM(c.waste)} м `
      + `(${Math.round(c.waste / (c.count * c.stock) * 100)}%)${c.joints ? `, стыков ${c.joints}` : ''}</summary><ol>${rows}</ol></details>`;
  }).join('');
  // водоснабжение — трубы и фитинги одной суммой, без деления на ХВС и ГВС
  const water = plan.waterPipes;
  if (water.length || plan.waterFittings.length) {
    const dots = ['cold', 'hot'].filter((s) => plan.bom.some((b) => b.sys === s))
      .map((s) => `<span class="dot" style="background:${SYSTEMS[s].color}"></span>`).join('');
    html += `<h4>${dots}Водоснабжение (ХВС + ГВС)</h4>`;
    for (const g of plan.waterGroups) {
      html += `<h5>${material(g.mat).title}${g.pipes.length ? `, ${g.pipes.map((p) => `Ø${p.d}`).join(' / ')} мм` : ''}</h5><table>${pipeRows(g.pipes)}`;
      for (const [name, n] of g.fittings) html += `<tr><td>${name}</td><td class="n">${n} шт</td></tr>`;
      html += `</table>${cuts(g.pipes)}`;
    }
  }
  for (const b of plan.bom.filter((x) => x.sys === 'sewer')) {
    const m = SYSTEMS[b.sys];
    html += `<h4><span class="dot" style="background:${m.color}"></span>${m.title}, ${b.pipes.map((p) => `Ø${p.d}`).join(' / ')} мм</h4><table>`;
    html += pipeRows(b.pipes);
    for (const [name, n] of b.fittings) html += `<tr><td>${name}</td><td class="n">${n} шт</td></tr>`;
    html += `</table>${cuts(b.pipes)}`;
  }
  box.innerHTML = html;
}

// ---------- настройки ----------
function syncSettings() {
  const s = project.settings;
  document.querySelectorAll('#settings [data-key]').forEach((i) => {
    if (i.type === 'checkbox') i.checked = !!s[i.dataset.key]; else i.value = s[i.dataset.key];
  });
  document.querySelectorAll('#settings [data-show]').forEach((i) => { i.checked = !!s.show[i.dataset.show]; });
  $('#bgOpacity').value = project.background?.opacity ?? 0.5;
  for (const [id, mat] of [['#sizesWater', s.waterMaterial], ['#sizesBranch', s.branchMaterial]]) $(id).replaceChildren(...sizesOf(mat).map((d) => new Option('', d)));
  renderSlopes(true);
}
for (const sel of document.querySelectorAll('#settings select')) for (const [k, m] of Object.entries(MATERIALS)) sel.add(new Option(m.title, k));
document.querySelectorAll('#settings [data-key]').forEach((i) => i.addEventListener('change', () => {
  if (i.tagName === 'SELECT') return setMaterial(i.dataset.key, i.value);
  commit(() => { project.settings[i.dataset.key] = i.type === 'checkbox' ? i.checked : +i.value; });
}));

/** Сменить тип труб: диаметры (и заданные вручную на участках) — с ближайшим внутренним сечением. */
function setMaterial(key, to) {
  const s = project.settings, from = s[key], dKey = key === 'waterMaterial' ? 'waterDiameter' : 'branchDiameter', was = s[dKey];
  commit(() => {
    s[key] = to;
    s[dKey] = convertDiameter(was, from, to);
    if (key === 'waterMaterial') for (const x of project.sections) if (x.sys !== 'sewer' && +x.diameter) x.diameter = convertDiameter(x.diameter, from, to);
  });
  syncSettings();
  hint(`${material(to).title}: Ø${was} → Ø${s[dKey]}`);
}
document.querySelectorAll('#settings [data-show]').forEach((i) => i.addEventListener('change', () => commit(() => {
  project.settings.show[i.dataset.show] = i.checked;
})));
$('#clearRoutes').addEventListener('click', () => {
  if (!project.routes.length) return hint('Ручных правок трассы нет.');
  if (confirm(`Удалить все ручные правки трассы (${project.routes.length})? Можно вернуть через «Отменить».`)) {
    commit(() => { project.routes = []; });
    if (selection?.kind === 'route') { selection = null; renderProps(); }
  }
});
$('#applyOutletHeight').addEventListener('click', () => commit(() => {
  for (const p of project.points) if (p.type === 'outlet') p.height = +project.settings.sewerOutletHeight;
}));

// ---------- подложка ----------
$('#bgLoad').addEventListener('click', () => $('#bgInput').click());
$('#bgInput').addEventListener('change', (ev) => {
  const f = ev.target.files[0]; if (!f) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      commit(() => { project.background = { src: reader.result, w: img.width, h: img.height, x: 0, y: 0, scale: 10, opacity: 0.5 }; });
      syncSettings(); fit();
      hint('Подложка загружена. Задайте масштаб: «Масштаб по 2 точкам».');
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(f);
  ev.target.value = '';
});
$('#bgOpacity').addEventListener('input', (ev) => { if (project.background) { project.background.opacity = +ev.target.value; render(); save(); } });
$('#bgCalibrate').addEventListener('click', () => {
  if (!project.background) return hint('Сначала загрузите изображение плана.');
  setTool('calibrate'); calib = [];
  hint('Кликните две точки на плане с известным расстоянием (например, концы размерной линии).');
});
$('#bgMove').addEventListener('click', () => {
  if (!project.background) return hint('Сначала загрузите изображение плана.');
  setTool('bgmove'); hint('Перетащите подложку мышью. Esc — закончить.');
});
$('#bgRemove').addEventListener('click', () => commit(() => { project.background = null; }));

function finishCalibration() {
  const [a, b] = calib;
  const measured = dist(a, b);
  calib = null;
  const real = parseFloat(prompt('Реальное расстояние между точками, мм:', Math.round(measured)));
  if (real > 0 && measured > 0) {
    commit(() => {
      const k = real / measured, bg = project.background;
      // масштабируем относительно первой точки, чтобы она осталась на месте
      bg.x = a.x - (a.x - bg.x) * k; bg.y = a.y - (a.y - bg.y) * k; bg.scale *= k;
    });
    fit();
  }
  setTool('select');
}

// ---------- файлы ----------
function download(name, data, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$('#save').addEventListener('click', () => download('разводка.json', JSON.stringify(project, null, 1), 'application/json'));
$('#open').addEventListener('click', () => $('#fileInput').click());
$('#fileInput').addEventListener('change', async (ev) => {
  const f = ev.target.files[0]; if (!f) return;
  try { setProject(JSON.parse(await f.text())); } catch (e) { alert(`Не удалось открыть файл: ${e.message}`); }
  ev.target.value = '';
});
$('#new').addEventListener('click', () => { if (confirm('Начать новый проект? Текущий можно вернуть через «Отменить».')) setProject(newProject()); });
$('#demo').addEventListener('click', () => setProject(demoProject()));
$('#exportSvg').addEventListener('click', () => {
  if (mode === 'elev') {
    const data = elevationData(project, plan);
    if (!data.length) return hint('Нет стен для развертки.');
    const root = elevationsExport(data, project, elevationScale(data, 1400));
    download('развертка.svg', new XMLSerializer().serializeToString(root), 'image/svg+xml');
    return;
  }
  const clone = svg.cloneNode(true);
  const r = svg.getBoundingClientRect();
  clone.setAttribute('width', r.width); clone.setAttribute('height', r.height);
  const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  style.textContent = '.wall{stroke:#5b6672}.wall.nopipes{stroke:#b8c0c8;stroke-dasharray:60 40}.pipe{fill:none;stroke-linecap:round;stroke-linejoin:round}.lbl{font-family:sans-serif;paint-order:stroke;stroke:#fff}';
  clone.prepend(style);
  download('разводка.svg', new XMLSerializer().serializeToString(clone), 'image/svg+xml');
});
$('#print').addEventListener('click', () => window.print());
$('#fusion').addEventListener('click', async (ev) => {
  if (!project.walls.length) return hint('Сначала нарисуйте стены.');
  const b = ev.currentTarget;
  b.disabled = true;
  hint('Строю модель в Fusion 360…', 200000);
  try {
    const scene = buildScene(project, plan);
    const res = await fetch('/api/fusion', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(scene) });
    const out = await res.json().catch(() => ({ error: 'Перезапустите сервер планировщика (npm start).' }));
    if (!res.ok) throw Object.assign(new Error(out.error), { code: out.code });
    const done = out.updated ? 'Модель в Fusion 360 обновлена.' : 'Модель построена в новом документе Fusion 360.';
    const { issues } = scene, more = issues.length > 3 ? ` и ещё ${issues.length - 3}` : '';
    hint(issues.length ? `${done} Фитингам не хватает места: ${issues.slice(0, 3).join('; ')}${more}.` : done, issues.length ? 15000 : 6000);
  } catch (e) {
    hint(e.code === 'offline'
      ? 'Нет связи с Fusion 360: запустите его и включите Preferences → General → API → «Fusion MCP Server».'
      : `Fusion 360: ${e.message}`, 15000);
  } finally { b.disabled = false; }
});
$('#undo').addEventListener('click', undo);
$('#redo').addEventListener('click', redo);
$('#fit').addEventListener('click', () => { if (mode === 'plan') fit(); });
$('#modePlan').addEventListener('click', () => setMode('plan'));
$('#modeElev').addEventListener('click', () => setMode('elev', selection?.kind === 'wall' ? selection.id : null));
document.querySelectorAll('#tools [data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
for (const [k, v] of Object.entries(FIXTURE_PRESETS)) $('#fixturePreset').add(new Option(v.name, k));
$('#fixturePreset').addEventListener('change', () => setTool('fixture'));

// ---------- старт ----------
syncSettings();
setTool('select');
changed();
requestAnimationFrame(fit);
