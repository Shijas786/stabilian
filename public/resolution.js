export function drawingSize(width, height, dpr, reduced = false) {
  const phone = Math.min(width, height) <= 700 && Math.max(width, height) <= 1100;
  const scale = phone ? Math.max(2, dpr * (reduced ? 1 : 1.5)) : Math.min(reduced ? 1.25 : 2, dpr);
  // Cap both texture dimensions and the memory used by a single RGBA surface.
  const ratio = Math.min(scale, 4096 / Math.max(width, height), Math.sqrt(6400000 / (width * height)));
  return [Math.floor(width * ratio), Math.floor(height * ratio)];
}
