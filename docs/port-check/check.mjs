/*
 * Browser side of the port check.
 *
 *   python3 docs/port-check/check.py    # writes python_stats.json
 *   node    docs/port-check/check.mjs   # rebuilds the same cases with docs/geometry.js
 *
 * Exits non-zero if any case differs in vertex count, triangle count, extents,
 * surface area, volume, watertightness or body count.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const statsPath = path.join(here, 'python_stats.json');
if (!fs.existsSync(statsPath)) {
  console.error('python_stats.json missing — run: python3 docs/port-check/check.py');
  process.exit(2);
}

const { buildShape, stats } = await import(path.join(here, '..', 'geometry.js'));
const cases = JSON.parse(fs.readFileSync(statsPath, 'utf8'));

let bad = 0;
for (const c of cases) {
  const mesh = buildShape(c.name, c.params, c.res);
  const s = stats(mesh);
  const issues = [];
  if (s.vertices !== c.v) issues.push(`vertices py=${c.v} js=${s.vertices}`);
  if (s.faces !== c.f) issues.push(`faces py=${c.f} js=${s.faces}`);
  if (Math.max(...s.extents.map((e, i) => Math.abs(e - c.ext[i]))) > 1e-3) {
    issues.push(`extents py=${c.ext} js=${s.extents.map((x) => +x.toFixed(3))}`);
  }
  if (Math.abs(s.area - c.area) > 1e-2) issues.push(`area py=${c.area} js=${s.area.toFixed(3)}`);
  if (c.water && Math.abs(s.volume - c.vol) > 1e-2 * Math.max(1, Math.abs(c.vol))) {
    issues.push(`volume py=${c.vol} js=${s.volume.toFixed(2)}`);
  }
  if (s.isWatertight !== c.water) issues.push(`watertight py=${c.water} js=${s.isWatertight}`);
  if (c.bodies !== undefined && s.bodyCount !== c.bodies) issues.push(`bodies py=${c.bodies} js=${s.bodyCount}`);

  const label = `${c.name}${Object.keys(c.params).length ? ' ' + JSON.stringify(c.params) : ''}`;
  if (issues.length) {
    bad++;
    console.log(`MISMATCH ${label}\n    ${issues.join('\n    ')}`);
  } else {
    console.log(`ok  ${label}  (${c.v} verts, ${c.f} faces)`);
  }
}
console.log(bad ? `\n${bad} of ${cases.length} cases differ` : `\nall ${cases.length} cases match`);
process.exit(bad ? 1 : 0);
