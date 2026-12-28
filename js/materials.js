// Типы водопроводных труб: сортамент, названия фитингов в спецификации, вид соединения в 3D.

// sizes: наружный Ø → внутренний Ø, мм. По внутреннему подбирается замена при смене материала.
export const MATERIALS = {
  ppr: { title: 'Полипропилен PP-R, сварка', short: 'PP-R', joint: 'ppr', sizes: { 16: 10.6, 20: 13.2, 25: 16.6, 32: 21.2, 40: 26.6, 50: 33.2, 63: 42 } },
  copper: { title: 'Медь, пайка', short: 'медь', joint: 'solder', sizes: { 12: 10, 15: 13, 18: 16, 22: 20, 28: 26, 35: 32, 42: 39 } },
  mlcp: { title: 'Металлопластик, пресс-фитинги', short: 'металлопластик', joint: 'press', sizes: { 16: 12, 20: 16, 26: 20, 32: 26, 40: 33 } },
  pex: { title: 'Сшитый полиэтилен PEX, надвижная гильза', short: 'PEX', joint: 'axial', sizes: { 16: 11.6, 20: 14.4, 25: 18, 32: 23.2, 40: 29 } },
};

export const material = (key) => MATERIALS[key] || MATERIALS.ppr;
export const sizesOf = (key) => Object.keys(material(key).sizes).map(Number);

const SEWER_SIZES = [32, 40, 50, 75, 90, 110, 125, 160];
/** Диаметры, которые можно задать участку трубы: у воды — из сортамента выбранного материала. */
export const sectionSizes = (settings, sys) => (sys === 'sewer' ? SEWER_SIZES : sizesOf(settings.waterMaterial));

const nearest = (list, value, of = (x) => x) => list.reduce((a, b) => (Math.abs(of(b) - value) < Math.abs(of(a) - value) ? b : a));

/** Наружный Ø трубы другого материала с ближайшим внутренним Ø (чтобы не потерять напор). */
export function convertDiameter(d, from, to) {
  const src = material(from).sizes, dst = material(to).sizes;
  const bore = src[nearest(sizesOf(from), +d)];
  return nearest(sizesOf(to), bore, (x) => dst[x]);
}

const TERMS = {
  copper: { m: 'под пайку', f: 'под пайку', thread: 'муфта пайка × внутренняя резьба', cone: 'Евроконус для медной трубы', join: 'Муфта под пайку (стык труб)' },
  mlcp: { m: 'пресс', f: 'пресс', thread: 'муфта пресс × внутренняя резьба', cone: 'Евроконус для металлопластика', join: 'Муфта пресс (стык труб)' },
  pex: { m: 'аксиальный', f: 'аксиальная', thread: 'муфта аксиальная × внутренняя резьба', cone: 'Евроконус для PEX', join: 'Муфта аксиальная (стык труб)' },
};
const upper = (s) => s[0].toUpperCase() + s.slice(1);

/** Название фитинга для материала. Исходные названия относятся к PP-R. */
export function fittingName(mat, name) {
  const t = TERMS[mat];
  if (!t || /^(Гильза|Коллектор)/.test(name)) return name;
  return name
    .replace(/^Фитинг подключения к коллектору \(евроконус\)/, t.cone)
    .replace(/^Муфта соединительная \(стык труб\)/, t.join)
    .replace(/^Муфта комбинированная/, upper(t.thread)).replace('муфта комбинированная', t.thread)
    .replace(/^Водорозетка/, `Водорозетка ${t.f}`)
    .replace(/^(Крестовина|Заглушка)/, `$1 ${t.f}`)
    .replace(/^((?:Уголок|Отвод|Тройник)[^Ø]*?)( Ø|$)/, `$1 ${t.m}$2`)
    .replace(/^Переход /, `Переход ${t.m} `);
}
