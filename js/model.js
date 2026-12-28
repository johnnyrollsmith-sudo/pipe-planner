// Модель проекта, пресеты приборов и демо-пример.

export const SYSTEMS = {
  // lane — на каком расстоянии от поверхности стены рисуется ось трубы на плане, мм; order — порядок от стены
  cold: { label: 'ХВС', title: 'Холодная вода', color: '#1e88e5', lane: 130, order: 1 },
  hot: { label: 'ГВС', title: 'Горячая вода', color: '#e53935', lane: 170, order: 2 },
  sewer: { label: 'КАН', title: 'Канализация', color: '#795548', lane: 60, order: 0 },
};

// Высоты — от чистового пола до оси выхода, мм.
// drainDiameter — свой Ø слива прибора; не задан/0 — общий Ø канализации из настроек.
export const FIXTURE_PRESETS = {
  washbasin: { name: 'Раковина', cold: true, hot: true, drain: true, waterHeight: 550, drainHeight: 500 },
  kitchen_sink: { name: 'Мойка', cold: true, hot: true, drain: true, waterHeight: 550, drainHeight: 500 },
  bath: { name: 'Ванна', cold: true, hot: true, drain: true, waterHeight: 800, drainHeight: 150 },
  shower: { name: 'Душ (поддон/трап)', cold: true, hot: true, drain: true, waterHeight: 1000, drainHeight: 150 },
  shower_bath: { name: 'Душ над ванной', cold: true, hot: true, drain: false, waterHeight: 1100, drainHeight: 0 }, // вода льётся в ванну
  toilet: { name: 'Унитаз', cold: true, hot: false, drain: true, waterHeight: 200, drainHeight: 200, drainDiameter: 110 },
  bidet: { name: 'Биде', cold: true, hot: true, drain: true, waterHeight: 250, drainHeight: 200 },
  washer: { name: 'Стир. машина', cold: true, hot: false, drain: true, waterHeight: 600, drainHeight: 600 },
  dishwasher: { name: 'Посудомойка', cold: true, hot: false, drain: true, waterHeight: 500, drainHeight: 500 },
  boiler: { name: 'Водонагреватель', cold: true, hot: false, drain: false, waterHeight: 1200, drainHeight: 0 },
  custom: { name: 'Прибор', cold: true, hot: true, drain: true, waterHeight: 500, drainHeight: 400 },
};

export const DEFAULT_SETTINGS = {
  waterMaterial: 'ppr',   // тип труб водоснабжения (ключ MATERIALS)
  waterInWall: true,      // водопровод в толще стены, водорозетки заподлицо; false — открыто по стене
  waterDiameter: 20,      // наружный Ø труб водоснабжения, мм
  sewerDiameter: 50,      // Ø канализационных труб, мм
  waterRouteHeight: 300,  // высота трассы ХВС по стенам, мм
  hotRouteHeight: 400,    // высота трассы ГВС по стенам, мм
  sewerOutletHeight: 100, // высота ввода в стояк канализации, мм
  sewerSlopes: {},        // уклон канализации по диаметрам, % ({"110": 2}); нет записи — по норме
  turnPenalty: 500,       // «цена» одного поворота при трассировке, мм
  branchMaterial: 'mlcp', // тип подводок от коллектора
  branchDiameter: 16,     // Ø подводок от коллектора к приборам, мм
  passPenalty: 1500,      // «цена» прохода сквозь стену, мм
  gridStep: 50,
  wallThickness: 120,
  reservePercent: 10,     // запас на трубы, %
  waterPipeLength: 2500,  // длина продаваемой трубы водоснабжения (хлыста) для раскроя, мм; 0 — не считать
  sewerPipeLength: 2500,  // то же для канализации
  showLengths: true,
  showHeights: true,
  showWallNumbers: true,
  showDims: true,         // размеры в свету между параллельными стенами
  ceilingHeight: 0,       // высота листа развертки, мм; 0 — авто по самому высокому выходу
  show: { cold: true, hot: true, sewer: true },
};

/** Нормативный уклон по умолчанию: до Ø50 — 3%, больше — 2%. */
export const defaultSlope = (d) => (d <= 50 ? 3 : 2);

/** Уклон (%) для трубы диаметра d. */
export function slopeFor(settings, d) {
  const v = settings.sewerSlopes?.[d];
  return v === undefined || v === null || v === '' ? defaultSlope(d) : +v;
}

/** Диаметры канализации, которые используются в проекте (по убыванию). */
export function sewerDiameters(project) {
  const ds = new Set([+project.settings.sewerDiameter]);
  for (const p of project.points) if (p.type === 'fixture' && p.drain && +p.drainDiameter > 0) ds.add(+p.drainDiameter);
  return [...ds].sort((a, b) => b - a);
}

let seq = 0;
export const uid = (p) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

export function newProject() {
  // routes — ручная правка трассы: {id, kind:'manual'|'block', sys:'cold'|'hot'|'sewer'|'all', x1,y1,x2,y2}
  // id — по нему Fusion 360 находит модель этого проекта, чтобы обновить её
  return { version: 1, id: uid('prj'), walls: [], points: [], routes: [], sections: [], settings: structuredClone(DEFAULT_SETTINGS), background: null };
}

export function normalizeProject(p) {
  const base = newProject();
  const out = { ...base, ...p };
  out.settings = { ...base.settings, ...(p.settings || {}) };
  out.settings.show = { ...base.settings.show, ...(p.settings?.show || {}) };
  out.settings.sewerSlopes = { ...(p.settings?.sewerSlopes || {}) };
  // старый формат: ГВС шла на высоте ХВС — поднимаем на 100 мм, чтобы трубы не совпадали
  if (p.settings && p.settings.hotRouteHeight === undefined) out.settings.hotRouteHeight = +out.settings.waterRouteHeight + 100;
  // старый формат: воду считали открытой, с гильзами — не меняем чужую спецификацию молча
  if (p.settings?.waterInWall === undefined) out.settings.waterInWall = false;
  // старый формат: один уклон на всё — переносим на основной диаметр
  if (p.settings?.sewerSlope !== undefined && !(out.settings.sewerDiameter in out.settings.sewerSlopes)) {
    out.settings.sewerSlopes[out.settings.sewerDiameter] = +p.settings.sewerSlope;
  }
  delete out.settings.sewerSlope;
  out.routes = p.routes || [];
  // ручные параметры участков: {id,sys,x1,y1,x2,y2,diameter?,slope?}; старые без sys — канализация
  out.sections = (p.sections || []).map((s) => ({ sys: 'sewer', ...s }));
  out.walls = (p.walls || []).map((w) => ({ allowPipes: true, thickness: out.settings.wallThickness, ...w }));
  out.points = (p.points || []).map((pt) => (pt.type === 'fixture' && pt.drainDiameter === undefined
    ? { ...pt, drainDiameter: FIXTURE_PRESETS[pt.preset]?.drainDiameter ?? 0 } : pt));
  return out;
}

export function makeFixture(presetKey, x, y, nx, ny) {
  const pr = FIXTURE_PRESETS[presetKey] || FIXTURE_PRESETS.custom;
  return { id: uid('p'), type: 'fixture', preset: presetKey, x, y, nx, ny, drainDiameter: 0, ...structuredClone(pr) };
}

export function makeSource(system, x, y, nx, ny, height = 300) {
  return { id: uid('p'), type: 'source', system, name: `Ввод ${SYSTEMS[system].label}`, height, x, y, nx, ny };
}

export function makeCollector(system, x, y, nx, ny, height = 500) {
  return { id: uid('p'), type: 'collector', system, name: `Коллектор ${SYSTEMS[system].label}`, height, x, y, nx, ny };
}

export function makeOutlet(x, y, nx, ny, height = 100) {
  return { id: uid('p'), type: 'outlet', name: 'Стояк канализации', height, x, y, nx, ny };
}

/**
 * Пример по реальному обмеру: ванная 208 × 180, туалет 208 × 145 и кухня у общей левой стены.
 * Стены 100 мм; ноль — пересечение осей левой стены и перегородки кухни, Y вниз. Дверные проёмы — разрывы стен.
 */
export function demoProject() {
  const p = newProject();
  const W = (x1, y1, x2, y2) => p.walls.push({ id: uid('w'), x1, y1, x2, y2, thickness: 100, allowPipes: true });
  W(0, -2900, 0, 3450); W(0, 3450, 2470, 3450);                              // наружные: левая и нижняя
  W(0, 0, 2180, 0); W(0, 1900, 2180, 1900);                                  // кухня | ванная | туалет
  W(2180, 0, 2180, 720); W(2180, 1420, 2180, 2240); W(2180, 2940, 2180, 3450); // правая, с двумя дверями по 700
  const S = (pt) => p.points.push(pt);
  S(makeSource('hot', 1650, 3450, 0, -1, p.settings.hotRouteHeight));
  S(makeSource('cold', 1760, 3450, 0, -1));
  S(makeOutlet(2030, 3450, 0, -1, 60)); // в правом углу туалета у нижней стены; ниже 60 мм Ø110 ляжет в пол
  const F = (k, x, y, nx, ny, name) => S({ ...makeFixture(k, x, y, nx, ny), ...(name && { name }) });
  F('toilet', 0, 2690, 1, 0);
  p.points.at(-1).drainHeight = 220; // подвесной, на инсталляции
  F('washbasin', 1200, 3450, 0, -1, 'Раковина в туалете');
  F('bath', 0, 1500, 1, 0);
  p.points.at(-1).drainHeight = 160; // до стояка далеко: из-за уклона труба здесь уже на 155 мм
  F('washbasin', 1130, 1900, 0, -1, 'Раковина в ванной');
  F('washer', 1780, 0, 0, 1);
  F('kitchen_sink', 0, -830, 1, 0);
  p.settings.wallThickness = 100;
  return p;
}
