// Базовая 2D-геометрия. Все координаты — в миллиметрах.

export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

const clamp01 = (t) => Math.max(0, Math.min(1, t));

/** Проекция точки p на отрезок ab. */
export function projectOnSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? clamp01(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2) : 0;
  const point = { x: a.x + t * dx, y: a.y + t * dy };
  return { t, point, dist: dist(p, point) };
}

/** Пересечение отрезков ab и cd (непараллельных). Возвращает параметры t (на ab) и u (на cd). */
export function segmentIntersection(a, b, c, d) {
  const rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-9) return null;
  const qx = c.x - a.x, qy = c.y - a.y;
  const t = (qx * sy - qy * sx) / den;
  const u = (qx * ry - qy * rx) / den;
  const tol = 1e-6;
  if (t < -tol || t > 1 + tol || u < -tol || u > 1 + tol) return null;
  return { t: clamp01(t), u: clamp01(u) };
}

export const wallA = (w) => ({ x: w.x1, y: w.y1 });
export const wallB = (w) => ({ x: w.x2, y: w.y2 });
export const wallLength = (w) => Math.hypot(w.x2 - w.x1, w.y2 - w.y1);

/** Ключ узла: координаты, округлённые до 1 мм. */
export const nodeKey = (x, y) => `${Math.round(x)}:${Math.round(y)}`;

// 3D-векторы для классификации фитингов
export const dot3 = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;

/**
 * Размеры «в свету» между параллельными стенами: для каждой пары параллельных стен, у которых
 * проекции перекрываются, ищем место (ближе к середине перекрытия), где перпендикуляр между ними
 * не пересекает других стен. Возвращает [{ a, b (точки на гранях), clear (мм), wa, wb }].
 */
export function wallDimensions(walls, minOverlap = 200) {
  const out = [];
  const fr = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9];
  for (let i = 0; i < walls.length; i++) {
    const wa = walls[i], La = wallLength(wa);
    if (!La) continue;
    const ux = (wa.x2 - wa.x1) / La, uy = (wa.y2 - wa.y1) / La, nx = -uy, ny = ux;
    for (let j = i + 1; j < walls.length; j++) {
      const wb = walls[j], Lb = wallLength(wb);
      if (!Lb) continue;
      if (Math.abs(ux * (wb.y2 - wb.y1) / Lb - uy * (wb.x2 - wb.x1) / Lb) > 1e-3) continue; // не параллельны
      const d = (wb.x1 - wa.x1) * nx + (wb.y1 - wa.y1) * ny;                    // между осями, со знаком
      const clear = Math.abs(d) - thick(wa) / 2 - thick(wb) / 2;
      if (clear < 50) continue;                                                // соосны или вплотную
      const t1 = (wb.x1 - wa.x1) * ux + (wb.y1 - wa.y1) * uy, t2 = (wb.x2 - wa.x1) * ux + (wb.y2 - wa.y1) * uy;
      const lo = Math.max(0, Math.min(t1, t2)), hi = Math.min(La, Math.max(t1, t2));
      if (hi - lo < minOverlap) continue;
      // сначала ищем место, где размер не пересекает ни стены, ни уже поставленные размеры; не нашли — только стены
      let placed = false;
      for (const avoidDims of [true, false]) for (const f of fr) {
        if (placed) break;
        const t = Math.round(lo + (hi - lo) * f);
        const P = { x: wa.x1 + ux * t, y: wa.y1 + uy * t }, Q = { x: P.x + nx * d, y: P.y + ny * d };
        // перпендикуляр не должен пересекать другие стены (касание в концах — тоже пересечение)
        const blocked = walls.some((w, k) => k !== i && k !== j && wallLength(w) && segmentIntersection(P, Q, wallA(w), wallB(w)))
          || (avoidDims && out.some((o) => segmentIntersection(P, Q, o.a, o.b)));
        if (blocked) continue;
        placed = true;
        const s = Math.sign(d), ha = thick(wa) / 2, hb = thick(wb) / 2;
        out.push({
          a: { x: P.x + nx * s * ha, y: P.y + ny * s * ha }, b: { x: Q.x - nx * s * hb, y: Q.y - ny * s * hb },
          clear: Math.round(clear), wa: wa.id, wb: wb.id,
        });
      }
    }
  }
  return out;
}

/**
 * Внешние размерные цепочки по четырём сторонам плана (учитываются стены, параллельные осям).
 * Для стороны берутся грани перпендикулярных ей стен, лежащих в ближней к ней половине плана:
 * получается цепочка «стена — помещение — перегородка — …». Возвращает
 * { box: {minX,maxX,minY,maxY} — по наружным граням, sides: [{ side, coords: [...] }] }.
 */
export function outerChains(walls) {
  const ws = walls.filter((w) => wallLength(w) > 0);
  if (!ws.length) return null;
  const half = (w) => thick(w) / 2;
  const vert = ws.filter((w) => Math.abs(w.x2 - w.x1) < 1), horiz = ws.filter((w) => Math.abs(w.y2 - w.y1) < 1);
  const box = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const w of ws) {
    const hx = Math.abs(w.y2 - w.y1) > 0 ? half(w) * Math.abs(w.y2 - w.y1) / wallLength(w) : 0;
    const hy = Math.abs(w.x2 - w.x1) > 0 ? half(w) * Math.abs(w.x2 - w.x1) / wallLength(w) : 0;
    box.minX = Math.min(box.minX, w.x1 - hx, w.x2 - hx); box.maxX = Math.max(box.maxX, w.x1 + hx, w.x2 + hx);
    box.minY = Math.min(box.minY, w.y1 - hy, w.y2 - hy); box.maxY = Math.max(box.maxY, w.y1 + hy, w.y2 + hy);
  }
  const midX = (box.minX + box.maxX) / 2, midY = (box.minY + box.maxY) / 2;
  const uniq = (arr) => arr.sort((a, b) => a - b).filter((v, i, a) => i === 0 || v - a[i - 1] > 1).map((v) => Math.round(v));
  const faces = (list, key) => list.flatMap((w) => [w[key] - half(w), w[key] + half(w)]);
  const sides = [
    { side: 'top', coords: uniq(faces(vert.filter((w) => Math.min(w.y1, w.y2) < midY), 'x1')) },
    { side: 'bottom', coords: uniq(faces(vert.filter((w) => Math.max(w.y1, w.y2) > midY), 'x1')) },
    { side: 'left', coords: uniq(faces(horiz.filter((w) => Math.min(w.x1, w.x2) < midX), 'y1')) },
    { side: 'right', coords: uniq(faces(horiz.filter((w) => Math.max(w.x1, w.x2) > midX), 'y1')) },
  ].filter((s) => s.coords.length >= 2);
  return { box, sides };
}

/** Толщина стены; пустая или неположительная считается как 100 мм — одинаково в плане, на чертеже и в 3D. */
export const thick = (w) => (+w.thickness > 0 ? +w.thickness : 100);
