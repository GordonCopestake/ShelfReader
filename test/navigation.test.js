import assert from 'node:assert/strict';
import test from 'node:test';
import { bookIdFromHash, classifyPageGesture, classifyReaderKey, isInteractiveTarget, isSingleTouchStart, nextProgressRevisionValue, shouldOfferFurthestPosition } from '../public/navigation.js';

const gesture = (overrides = {}) => ({
  startX: 160,
  startY: 300,
  endX: 160,
  endY: 300,
  width: 320,
  durationMs: 120,
  ...overrides
});

test('edge taps turn pages and center taps remain neutral', () => {
  assert.equal(classifyPageGesture(gesture({ startX: 30, endX: 31 })), 'previous');
  assert.equal(classifyPageGesture(gesture({ startX: 290, endX: 291 })), 'next');
  assert.equal(classifyPageGesture(gesture()), null);
});

test('horizontal swipes turn in the expected direction', () => {
  assert.equal(classifyPageGesture(gesture({ startX: 280, endX: 70, endY: 315 })), 'next');
  assert.equal(classifyPageGesture(gesture({ startX: 40, endX: 270, endY: 285 })), 'previous');
});

test('vertical, short, slow, and malformed gestures are ignored', () => {
  assert.equal(classifyPageGesture(gesture({ startX: 160, startY: 100, endX: 175, endY: 450 })), null);
  assert.equal(classifyPageGesture(gesture({ startX: 180, endX: 150 })), null);
  assert.equal(classifyPageGesture(gesture({ startX: 280, endX: 50, durationMs: 1500 })), null);
  assert.equal(classifyPageGesture(gesture({ width: 0 })), null);
});

test('interactive targets are excluded from global reader shortcuts', () => {
  assert.equal(isInteractiveTarget({ closest: () => ({}) }), true);
  assert.equal(isInteractiveTarget({ closest: () => null }), false);
  assert.equal(isInteractiveTarget(null), false);
  let selector;
  isInteractiveTarget({ closest: (value) => { selector = value; return null; } });
  assert.match(selector, /audio, video/);
});

test('reader keyboard commands preserve Escape for interactive controls', () => {
  assert.equal(classifyReaderKey(' ', false), 'next');
  assert.equal(classifyReaderKey(' ', true), null);
  assert.equal(classifyReaderKey('ArrowLeft', true), null);
  assert.equal(classifyReaderKey('Escape', true), 'escape');
  assert.equal(classifyReaderKey('a', false), null);
});

test('book routes are recognized without treating the library as a book route', () => {
  assert.equal(bookIdFromHash('#/book/abcdef1234'), 'abcdef1234');
  assert.equal(bookIdFromHash(''), null);
  assert.equal(bookIdFromHash('#/settings'), null);
});

test('progress revisions are monotonic and use writer slots to avoid cross-tab collisions', () => {
  assert.equal(nextProgressRevisionValue(10, 1000, 20), 1000020);
  assert.equal(nextProgressRevisionValue(1000020, 1000, 20), 1000021);
  assert.notEqual(nextProgressRevisionValue(0, 1000, 20), nextProgressRevisionValue(0, 1000, 21));
});

test('page gestures start only when exactly one touch is active', () => {
  assert.equal(isSingleTouchStart({ touches: [{}], changedTouches: [{}] }), true);
  assert.equal(isSingleTouchStart({ touches: [{}, {}], changedTouches: [{}] }), false);
  assert.equal(isSingleTouchStart({ touches: [{}, {}], changedTouches: [{}, {}] }), false);
});

test('furthest-position offers require a meaningful backward gap', () => {
  assert.equal(shouldOfferFurthestPosition({
    cfi: 'current', percentage: 20, furthestCfi: 'furthest', furthestPercentage: 35
  }), true);
  assert.equal(shouldOfferFurthestPosition({
    cfi: 'same', percentage: 20, furthestCfi: 'same', furthestPercentage: 35
  }), false);
  assert.equal(shouldOfferFurthestPosition({
    cfi: 'current', percentage: 34.8, furthestCfi: 'furthest', furthestPercentage: 35
  }), false);
  assert.equal(shouldOfferFurthestPosition({ cfi: 'current', percentage: 20 }), false);
});
