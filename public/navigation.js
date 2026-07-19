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

export function isInteractiveTarget(target) {
  return Boolean(target?.closest?.('a[href], button, input, select, textarea, summary, audio, video, [role="button"], [contenteditable]:not([contenteditable="false"])'));
}

export function isSingleTouchStart(event) {
  return event?.touches?.length === 1 && event.changedTouches?.length === 1;
}

export function classifyReaderKey(key, interactive = false) {
  if (key === 'Escape') return 'escape';
  if (interactive) return null;
  if (key === 'ArrowLeft' || key === 'PageUp') return 'previous';
  if (key === 'ArrowRight' || key === 'PageDown' || key === ' ') return 'next';
  return null;
}

export function nextProgressRevisionValue(previous, now, slot) {
  const previousRevision = Number.isSafeInteger(previous) && previous >= 0 ? previous : 0;
  const timestamp = Number.isSafeInteger(now) && now >= 0 ? now : Date.now();
  const writerSlot = Number.isInteger(slot) ? Math.max(0, Math.min(999, slot)) : 0;
  return Math.max(previousRevision + 1, (timestamp * 1000) + writerSlot);
}

export function bookIdFromHash(hash) {
  return typeof hash === 'string' ? hash.match(/^#\/book\/([a-f0-9]+)$/)?.[1] ?? null : null;
}

export function shouldOfferFurthestPosition(progress, minimumGap = 0.5) {
  const currentPercentage = Number(progress?.percentage);
  const furthestPercentage = Number(progress?.furthestPercentage);
  return typeof progress?.cfi === 'string'
    && typeof progress?.furthestCfi === 'string'
    && progress.cfi !== progress.furthestCfi
    && Number.isFinite(currentPercentage)
    && Number.isFinite(furthestPercentage)
    && furthestPercentage >= currentPercentage + minimumGap;
}
