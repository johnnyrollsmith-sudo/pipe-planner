// Макет для тестов: санузел + кухня, стояки в углу санузла.
import { newProject, uid, makeSource, makeOutlet, makeFixture } from '../js/model.js';

export function demoProject() {
  const p = newProject();
  const W = (x1, y1, x2, y2, t = 120) => p.walls.push({ id: uid('w'), x1, y1, x2, y2, thickness: t, allowPipes: true });
  W(0, 0, 6000, 0, 200); W(6000, 0, 6000, 4000, 200); W(6000, 4000, 0, 4000, 200); W(0, 4000, 0, 0, 200);
  W(2000, 0, 2000, 2500); W(0, 2500, 2000, 2500);
  W(3500, 0, 3500, 2000);
  const S = (pt) => p.points.push(pt);
  S(makeSource('cold', 300, 0, 0, 1));
  S(makeSource('hot', 650, 0, 0, 1, p.settings.hotRouteHeight));
  S(makeOutlet(1000, 0, 0, 1, 100));
  const F = (k, x, y, nx, ny) => S(makeFixture(k, x, y, nx, ny));
  F('toilet', 0, 1200, 1, 0);
  F('washbasin', 2000, 800, -1, 0);
  F('washer', 2000, 1800, -1, 0);
  F('bath', 1000, 2500, 0, -1);
  F('kitchen_sink', 5000, 0, 0, 1);
  F('dishwasher', 5600, 0, 0, 1);
  return p;
}
