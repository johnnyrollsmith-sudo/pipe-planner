// Скрытая прокладка водопровода: водорозетки заподлицо со стеной, трубы — за ними, в толще стены.
//
// Два слоя по глубине. В ближнем (на оси водорозеток) идут подъёмы к приборам, в дальнем — магистрали,
// которые эти подъёмы пересекают: верхняя из двух (обычно ГВС), а при коллекторе — все горизонтальные трубы.
// Из дальнего слоя к водорозетке труба выходит двумя поворотами, то есть нужен лишний уголок.

import { material } from './materials.js';
import { elbowLength, plateFront } from './fittings3d.js';

/** Глубина оси водорозетки от поверхности стены: её торец — в плоскости стены. */
export const tapDepth = (mat, d) => plateFront(material(mat).joint, d);

/** Расстояние между слоями: столько занимают два уголка подряд. */
export const layerGap = (mat, d) => Math.ceil(2 * elbowLength(material(mat).joint, d)) + 2;

/** Системы, чьи магистрали идут в дальнем слое. */
export function deepSystems(settings, systems) {
  const active = ['cold', 'hot'].filter((s) => systems[s].nodes.size);
  if (active.some((s) => systems[s].collectorMode)) return new Set(active);
  if (active.length < 2) return new Set();
  return new Set([+settings.hotRouteHeight >= +settings.waterRouteHeight ? 'hot' : 'cold']);
}
