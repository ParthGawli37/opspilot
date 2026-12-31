import assert from 'node:assert/strict';
import { test } from 'node:test';
import { move, tidy } from '../web/layout.ts';
const p = (id: string, wide = false) => ({ id, w: wide ? 12 : 6, h: null });
const start = { screen: [p('a', true), p('b'), p('c')], nav: ['x', 'y'] };
test('panels move within the dashboard and to and from the navigation bar', () => {
  assert.deepEqual(move(start, 'a', { zone: 'screen', index: 3 }, 12).screen.map((s) => s.id), ['b', 'c', 'a']);
  assert.deepEqual(move(start, 'c', { zone: 'screen', index: 0 }, 6).screen.map((s) => s.id), ['c', 'a', 'b']);
  assert.deepEqual(move(start, 'b', { zone: 'nav', index: 1 }, 6), { screen: [p('a', true), p('c')], small: [], nav: ['x', 'b', 'y'] });
  assert.deepEqual(move(start, 'y', { zone: 'screen', index: 1 }, 12), { screen: [p('a', true), p('y', true), p('b'), p('c')], small: [], nav: ['x'] });
  assert.deepEqual(move(start, 'b', { zone: 'screen', index: 1 }, 6), { ...start, small: [] });
});
test('a saved layout never loses, repeats or invents a panel', () => {
  assert.deepEqual(tidy({ screen: [p('x'), p('gone'), p('x')], nav: ['a', 'x'] }, start), { screen: [p('x')], small: [], nav: ['a', 'b', 'c', 'y'] });
});
test('a collapsed panel keeps its size and opens where it was', () => {
  const sized = { ...start, screen: [p('a', true), { id: 'b', w: 4, h: 300 }, p('c')] };
  const l = move(sized, 'b', { zone: 'small', index: 0 }, 6);
  assert.deepEqual(l, { screen: [p('a', true), p('c')], small: [{ id: 'b', w: 4, h: 300, at: 1 }], nav: ['x', 'y'] });
  assert.deepEqual(tidy(l, start), l);
  assert.deepEqual(move(l, 'b', { zone: 'screen', index: l.small[0].at }, 6), { ...sized, small: [] });
  assert.deepEqual(move(l, 'b', { zone: 'nav', index: 0 }, 6).nav, ['b', 'x', 'y']);
});
test('collapsing gives the space to its neighbour, and opening gives it back', () => {
  const row = { screen: [{ id: 'a', w: 7, h: null }, { id: 'b', w: 5, h: null }, p('c')], nav: [] }; const w = (l: { screen: { w: number }[] }) => l.screen.map((s) => s.w);
  const l = move(row, 'b', { zone: 'small', index: 0 }, 5); assert.deepEqual(w(l), [12, 6]);
  assert.deepEqual(move(l, 'b', { zone: 'screen', index: 1 }, 5), { ...row, small: [] });
  const resized = { ...l, screen: [{ id: 'a', w: 4, h: null }, p('c')] }; assert.deepEqual(w(move(resized, 'b', { zone: 'screen', index: 1 }, 5)), [4, 5, 6]);
  const fits = { screen: [p('a'), p('b'), p('c')], nav: [] }; assert.deepEqual(w(move(fits, 'b', { zone: 'small', index: 0 }, 6)), [6, 6]);
});
