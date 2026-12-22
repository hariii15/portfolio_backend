import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeEntryTotals,
  formatCleanSheetText,
  normalizeFood,
  normalizeSettings,
  sumMacros,
} from '../repositories/tracky.js';

test('normalizeFood preserves base macros, variants, and add-ons cleanly', () => {
  const food = normalizeFood({
    name: '  Eggs  ',
    category: 'protein',
    servingLabel: '1 egg',
    servingSize: 1,
    servingUnit: 'egg',
    calories: 72,
    protein: 6.3,
    carbs: 0.4,
    fat: 4.8,
    options: [
      { label: '2 eggs', mode: 'multiplier', multiplier: 2, servingLabel: '2 eggs' },
      { label: 'Omelette', mode: 'override', calories: 190, protein: 12.6, carbs: 1.5, fat: 14.5 },
      { label: 'Ghee (1 tsp)', mode: 'addon', calories: 45, protein: 0, carbs: 0, fat: 5 },
    ],
  });

  assert.equal(food.name, 'Eggs');
  assert.equal(food.category, 'protein');
  assert.equal(food.options.length, 3);
  assert.equal(food.options[0].multiplier, 2);
  assert.equal(food.options[1].calories, 190);
  assert.equal(food.options[2].mode, 'addon');
});

test('computeEntryTotals handles multiplier, override, add-ons, and quantity accurately', () => {
  const food = normalizeFood({
    name: 'Eggs',
    category: 'protein',
    servingLabel: '1 egg',
    calories: 70,
    protein: 6,
    carbs: 0.5,
    fat: 5,
    options: [
      { id: 'double', label: 'Double', mode: 'multiplier', multiplier: 2, servingLabel: '2 eggs' },
      { id: 'omelette', label: 'Omelette', mode: 'override', calories: 180, protein: 12, carbs: 2, fat: 14 },
      { id: 'ghee', label: '+ Ghee', mode: 'addon', calories: 45, protein: 0, carbs: 0, fat: 5 },
    ],
  });

  const mult = computeEntryTotals(food, { quantity: 1.5, optionId: 'double' });
  assert.equal(mult.calories, 210);
  assert.equal(mult.protein, 18);
  assert.equal(mult.optionLabel, 'Double');
  assert.equal(mult.servingLabel, '2 eggs');

  const withAddon = computeEntryTotals(food, { quantity: 2, optionId: 'omelette', addonCounts: { ghee: 2 } });
  assert.equal(withAddon.calories, 540);
  assert.equal(withAddon.protein, 24);
  assert.equal(withAddon.fat, 48);
  assert.deepEqual(withAddon.addonLabels, ['2× + Ghee']);
});

test('sumMacros and formatCleanSheetText produce a crisp readable sheet', () => {
  const entries = [
    { foodName: 'Oats', quantity: 1, optionLabel: 'Large', addonLabels: ['Whey'], calories: 420, protein: 34, carbs: 50, fat: 8, fiber: 6, sugar: 4, sodium: 120 },
    { foodName: 'Banana', quantity: 1, optionLabel: '', addonLabels: [], calories: 105, protein: 1.3, carbs: 27, fat: 0.4, fiber: 3, sugar: 14, sodium: 1 },
  ];
  const totals = sumMacros(entries);
  assert.equal(totals.calories, 525);
  assert.equal(totals.protein, 35.3);
  assert.equal(totals.fiber, 9);

  const text = formatCleanSheetText({
    date: '2026-12-22',
    entryCount: 2,
    totals,
    targets: normalizeSettings({ caloriesTarget: 2200, proteinTarget: 140, carbsTarget: 240, fatTarget: 70 }),
    meals: [{ key: 'breakfast', label: 'Breakfast', entries, totals }],
    weight: { weight: 72.4, unit: 'kg', note: 'morning' },
  });

  assert.match(text, /TRACKY — 2026-12-22/);
  assert.match(text, /525 \/ 2200 kcal/);
  assert.match(text, /Oats \[Large, Whey\]/);
  assert.match(text, /Weight: 72.4 kg \(morning\)/);
});

test('normalizeFood rejects missing name', () => {
  assert.throws(() => normalizeFood({ name: '   ' }), /name/);
});
