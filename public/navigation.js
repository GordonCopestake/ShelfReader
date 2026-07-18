export function classifyPageGesture({ startX, startY, endX, endY, width, durationMs }) {
  if (![startX, startY, endX, endY, width, durationMs].every(Number.isFinite) || width <= 0) return null;

  const deltaX = endX - startX;
  const deltaY = endY - startY;
  const horizontalDistance = Math.abs(deltaX);
  const verticalDistance = Math.abs(deltaY);
  const swipeThreshold = Math.max(45, width * 0.12);

  if (durationMs <= 1200 && horizontalDistance >= swipeThreshold && horizontalDistance > verticalDistance * 1.25) {
    return deltaX < 0 ? 'next' : 'previous';
  }

  if (durationMs <= 600 && horizontalDistance <= 12 && verticalDistance <= 12) {
    if (startX <= width * 0.35) return 'previous';
    if (startX >= width * 0.65) return 'next';
  }

  return null;
}
