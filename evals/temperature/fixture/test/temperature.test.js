import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toFahrenheit, toCelsius } from '../src/temperature.js';

test('converts freezing and boiling points', () => {
  assert.equal(toFahrenheit(0), 32);
  assert.equal(toFahrenheit(100), 212);
  assert.equal(toCelsius(212), 100);
});
