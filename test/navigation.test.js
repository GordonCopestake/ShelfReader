import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyPageGesture } from '../public/navigation.js';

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
