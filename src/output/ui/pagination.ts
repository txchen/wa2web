export function pageStep(height: number, row: number, fragments: { top: number; bottom: number }[]) {
  const step = Math.max(1, Math.floor(height / row)) * row;
  const next = fragments.filter((r) => r.bottom > height + 1).sort((a, b) => a.top - b.top)[0];
  if (!next) return step;
  const top = Math.min(
    ...fragments.filter((r) => Math.abs(r.bottom - next.bottom) < row * 0.25).map((r) => r.top),
  );
  const inset = Math.max(0, (row - (next.bottom - top)) / 2);
  return top - inset > 1 ? top - inset : Math.min(height, step);
}
