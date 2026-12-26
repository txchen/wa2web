import type { Direction } from "./gamepad";
export type Tile = { left: number; top: number; width: number; height: number; disabled?: boolean };
const x = (a: Tile) => a.left + a.width / 2;
const y = (a: Tile) => a.top + a.height / 2;
export function gridMove<T extends Tile>(tiles: T[], from: T, dir: Direction, column = x(from)) {
  const rows: T[][] = [];
  for (const tile of [...tiles].sort((a, b) => a.top - b.top || x(a) - x(b))) {
    const row = rows[rows.length - 1],
      first = row?.[0];
    if (row && first && first.top + first.height - tile.top >= Math.min(first.height, tile.height) / 2)
      row.push(tile);
    else rows.push([tile]);
  }
  const i = rows.findIndex((row) => row.includes(from));
  if (i < 0) return;
  const delta = dir === "up" || dir === "left" ? -1 : 1;
  if (dir === "left" || dir === "right") {
    const row = rows[i].sort((a, b) => x(a) - x(b));
    for (let j = row.indexOf(from) + delta; row[j]; j += delta) if (!row[j].disabled) return row[j];
  } else {
    for (let j = i + delta; rows[j]; j += delta) {
      const best = rows[j]
        .filter((t) => !t.disabled)
        .sort((a, b) => Math.abs(x(a) - column) - Math.abs(x(b) - column) || x(a) - x(b))[0];
      if (best) return best;
    }
  }
}
export function spatialMove<T extends Tile>(tiles: T[], from: T, dir: Direction) {
  const horizontal = dir === "left" || dir === "right";
  const delta = dir === "up" || dir === "left" ? -1 : 1;
  let best: T | undefined,
    rank: number[] = [];
  for (const tile of tiles) {
    if (tile.disabled) continue;
    const dx = x(tile) - x(from),
      dy = y(tile) - y(from);
    const forward = delta * (horizontal ? dx : dy),
      cross = Math.abs(horizontal ? dy : dx);
    const w = (tile.width + from.width) / 2,
      h = (tile.height + from.height) / 2;
    const overlaps = cross < (horizontal ? h : w);
    if (forward <= 1 || (!overlaps && cross > forward)) continue;
    const next = [overlaps ? 0 : 1, Math.max(0, forward - (horizontal ? w : h)), cross, forward];
    const i = next.findIndex((v, k) => v !== rank[k]);
    if (!best || next[i] < rank[i]) {
      best = tile;
      rank = next;
    }
  }
  return best;
}
