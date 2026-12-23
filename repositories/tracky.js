import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getFirestore } from '../firebase.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LOCAL_FALLBACK_PATH = path.resolve(__dirname, '..', 'tracky-local.json');

export const COLLECTIONS = {
  foods: 'tracky_foods',
  entries: 'tracky_entries',
  weights: 'tracky_weights',
  settings: 'tracky_settings',
};

export const MEAL_SLOTS = ['breakfast', 'mid_morning', 'lunch', 'evening_snack', 'evening_meal', 'dinner', 'snack'];
export const FOOD_CATEGORIES = ['breakfast', 'protein', 'carb', 'meal', 'snack', 'drink', 'dairy', 'fruit', 'custom'];
export const OPTION_MODES = ['multiplier', 'override', 'addon'];
export const WEIGHT_UNITS = ['kg', 'lb'];

export const DEFAULT_SETTINGS = {
  caloriesTarget: 2430,
  proteinTarget: 90,
  carbsTarget: 340,
  fatTarget: 70,
  fiberTarget: 30,
  startWeightKg: 50,
  targetWeightKg: 60,
  weightUnit: 'kg',
  name: 'Hari',
};

const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status });
};

export const isValidId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id);
export const isValidDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T12:00:00Z`));
export const todayDate = () => new Date().toISOString().slice(0, 10);

const num = (value, { min = 0, max = 50000, fallback = 0, round = 1 } = {}) => {
  if (value === '' || value === null || value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const clamped = Math.min(max, Math.max(min, parsed));
  const factor = 10 ** round;
  return Math.round(clamped * factor) / factor;
};

const str = (value, max = 120) => String(value ?? '').trim().slice(0, max);

const round1 = (value) => Math.round((Number(value) || 0) * 10) / 10;
const round0 = (value) => Math.round(Number(value) || 0);

// ---------- Local JSON fallback (only used when Firestore credentials are unavailable) ----------
async function readLocalStore() {
  try {
    const raw = await fs.readFile(LOCAL_FALLBACK_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      foods: parsed.foods || {},
      entries: parsed.entries || {},
      weights: parsed.weights || {},
      settings: parsed.settings || {},
    };
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { foods: {}, entries: {}, weights: {}, settings: {} };
    }
    throw error;
  }
}

async function writeLocalStore(store) {
  await fs.writeFile(LOCAL_FALLBACK_PATH, JSON.stringify(store, null, 2), 'utf8');
}

// ---------- Normalization & validation ----------
export function normalizeNutrients(input = {}) {
  return {
    calories: num(input.calories, { max: 20000, round: 0 }),
    protein: num(input.protein, { max: 2000, round: 1 }),
    carbs: num(input.carbs, { max: 3000, round: 1 }),
    fat: num(input.fat, { max: 2000, round: 1 }),
    fiber: num(input.fiber, { max: 500, round: 1 }),
    sugar: num(input.sugar, { max: 1000, round: 1 }),
    sodium: num(input.sodium, { max: 50000, round: 0 }),
  };
}

export function normalizeOption(option, index = 0) {
  if (!option || typeof option !== 'object') fail('Each option must be an object.');
  const label = str(option.label, 80);
  if (!label) fail('Every food option needs a label.');
  const mode = OPTION_MODES.includes(option.mode) ? option.mode : 'multiplier';
  const id = isValidId(option.id) ? option.id : `opt_${index}_${randomUUID().slice(0, 8)}`;

  if (mode === 'multiplier') {
    const multiplier = num(option.multiplier, { min: 0.05, max: 50, fallback: 1, round: 2 });
    return {
      id,
      label,
      mode,
      multiplier,
      servingLabel: str(option.servingLabel, 40),
    };
  }

  return {
    id,
    label,
    mode,
    servingLabel: str(option.servingLabel, 40),
    ...normalizeNutrients(option),
  };
}

export function normalizeFood(input, existing = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Food details are required.');
  const name = str(input.name, 100);
  if (!name) fail('Give the food a name.');
  const category = FOOD_CATEGORIES.includes(input.category) ? input.category : 'custom';
  const servingLabel = str(input.servingLabel, 40) || '1 serving';
  const servingSize = num(input.servingSize, { min: 0.01, max: 10000, fallback: 1, round: 2 });
  const servingUnit = str(input.servingUnit, 24) || 'serving';

  const rawOptions = Array.isArray(input.options) ? input.options : [];
  if (rawOptions.length > 30) fail('A food can have up to 30 options.');
  const seenIds = new Set();
  const options = rawOptions.map((opt, idx) => {
    const clean = normalizeOption(opt, idx);
    if (seenIds.has(clean.id)) clean.id = `${clean.id}_${idx}`;
    seenIds.add(clean.id);
    return clean;
  });

  const now = new Date().toISOString();
  return {
    id: existing?.id || randomUUID(),
    name,
    category,
    brand: str(input.brand, 60),
    servingLabel,
    servingSize,
    servingUnit,
    ...normalizeNutrients(input),
    options,
    defaultOptionId: options.some((o) => o.id === input.defaultOptionId) ? input.defaultOptionId : '',
    favorite: Boolean(input.favorite),
    notes: str(input.notes, 300),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

export function computeEntryTotals(food, { quantity = 1, optionId = '', addonIds = [], addonCounts = null } = {}) {
  const qty = num(quantity, { min: 0.05, max: 100, fallback: 1, round: 2 });
  const options = Array.isArray(food.options) ? food.options : [];
  const selectedVariant = optionId
    ? options.find((opt) => opt.id === optionId && opt.mode !== 'addon') || null
    : null;

  let base = {
    calories: Number(food.calories) || 0,
    protein: Number(food.protein) || 0,
    carbs: Number(food.carbs) || 0,
    fat: Number(food.fat) || 0,
    fiber: Number(food.fiber) || 0,
    sugar: Number(food.sugar) || 0,
    sodium: Number(food.sodium) || 0,
  };

  let optionLabel = '';
  let servingLabel = food.servingLabel || `${food.servingSize || 1} ${food.servingUnit || 'serving'}`;

  if (selectedVariant) {
    optionLabel = selectedVariant.label;
    if (selectedVariant.servingLabel) servingLabel = selectedVariant.servingLabel;
    if (selectedVariant.mode === 'multiplier') {
      const m = Number(selectedVariant.multiplier) || 1;
      base = {
        calories: base.calories * m,
        protein: base.protein * m,
        carbs: base.carbs * m,
        fat: base.fat * m,
        fiber: base.fiber * m,
        sugar: base.sugar * m,
        sodium: base.sodium * m,
      };
    } else if (selectedVariant.mode === 'override') {
      base = normalizeNutrients(selectedVariant);
    }
  }

  const normalizedCounts = {};
  if (addonCounts && typeof addonCounts === 'object') {
    for (const [k, v] of Object.entries(addonCounts)) {
      const count = num(v, { min: 0, max: 50, fallback: 0, round: 2 });
      if (count > 0) normalizedCounts[k] = count;
    }
  } else if (Array.isArray(addonIds)) {
    for (const id of addonIds) {
      normalizedCounts[id] = (normalizedCounts[id] || 0) + 1;
    }
  }

  const selectedAddons = options
    .filter((opt) => opt.mode === 'addon' && normalizedCounts[opt.id] > 0)
    .map((opt) => ({ opt, count: normalizedCounts[opt.id] }));

  const addonTotals = selectedAddons.reduce(
    (acc, { opt: addon, count }) => ({
      calories: acc.calories + (Number(addon.calories) || 0) * count,
      protein: acc.protein + (Number(addon.protein) || 0) * count,
      carbs: acc.carbs + (Number(addon.carbs) || 0) * count,
      fat: acc.fat + (Number(addon.fat) || 0) * count,
      fiber: acc.fiber + (Number(addon.fiber) || 0) * count,
      sugar: acc.sugar + (Number(addon.sugar) || 0) * count,
      sodium: acc.sodium + (Number(addon.sodium) || 0) * count,
    }),
    { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0, sugar: 0, sodium: 0 }
  );

  // Add-ons scale with their own count and the parent entry quantity.
  return {
    quantity: qty,
    optionId: selectedVariant?.id || '',
    optionLabel,
    addonIds: selectedAddons.map(({ opt }) => opt.id),
    addonCounts: Object.fromEntries(selectedAddons.map(({ opt, count }) => [opt.id, count])),
    addonLabels: selectedAddons.map(({ opt, count }) => (count > 1 ? `${count}× ${opt.label}` : opt.label)),
    servingLabel,
    calories: round0((base.calories + addonTotals.calories) * qty),
    protein: round1((base.protein + addonTotals.protein) * qty),
    carbs: round1((base.carbs + addonTotals.carbs) * qty),
    fat: round1((base.fat + addonTotals.fat) * qty),
    fiber: round1((base.fiber + addonTotals.fiber) * qty),
    sugar: round1((base.sugar + addonTotals.sugar) * qty),
    sodium: round0((base.sodium + addonTotals.sodium) * qty),
  };
}

export function sumMacros(entries = []) {
  return entries.reduce(
    (acc, item) => ({
      calories: round0(acc.calories + (Number(item.calories) || 0)),
      protein: round1(acc.protein + (Number(item.protein) || 0)),
      carbs: round1(acc.carbs + (Number(item.carbs) || 0)),
      fat: round1(acc.fat + (Number(item.fat) || 0)),
      fiber: round1(acc.fiber + (Number(item.fiber) || 0)),
      sugar: round1(acc.sugar + (Number(item.sugar) || 0)),
      sodium: round0(acc.sodium + (Number(item.sodium) || 0)),
    }),
    { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0, sugar: 0, sodium: 0 }
  );
}

export function normalizeSettings(input = {}, existing = {}) {
  const merged = { ...DEFAULT_SETTINGS, ...existing, ...input };
  return {
    name: str(merged.name, 40) || 'Hari',
    caloriesTarget: num(merged.caloriesTarget, { min: 500, max: 12000, fallback: 2430, round: 0 }),
    proteinTarget: num(merged.proteinTarget, { min: 20, max: 600, fallback: 90, round: 0 }),
    carbsTarget: num(merged.carbsTarget, { min: 0, max: 1200, fallback: 340, round: 0 }),
    fatTarget: num(merged.fatTarget, { min: 10, max: 400, fallback: 70, round: 0 }),
    fiberTarget: num(merged.fiberTarget, { min: 0, max: 150, fallback: 30, round: 0 }),
    startWeightKg: num(merged.startWeightKg, { min: 20, max: 300, fallback: 50, round: 1 }),
    targetWeightKg: num(merged.targetWeightKg, { min: 20, max: 300, fallback: 60, round: 1 }),
    weightUnit: WEIGHT_UNITS.includes(merged.weightUnit) ? merged.weightUnit : 'kg',
    updatedAt: new Date().toISOString(),
  };
}

export function formatCleanSheetText(sheet) {
  const lines = [];
  lines.push(`TRACKY — ${sheet.date}`);
  lines.push('================================');
  lines.push(
    `Total: ${sheet.totals.calories} / ${sheet.targets.caloriesTarget} kcal`
  );
  lines.push(
    `P ${sheet.totals.protein}g / ${sheet.targets.proteinTarget}g  |  ` +
    `C ${sheet.totals.carbs}g / ${sheet.targets.carbsTarget}g  |  ` +
    `F ${sheet.totals.fat}g / ${sheet.targets.fatTarget}g`
  );
  if (sheet.totals.fiber > 0 || sheet.totals.sugar > 0 || sheet.totals.sodium > 0) {
    lines.push(
      `Fiber ${sheet.totals.fiber}g  |  Sugar ${sheet.totals.sugar}g  |  Sodium ${sheet.totals.sodium}mg`
    );
  }
  if (sheet.weight) {
    lines.push(`Weight: ${sheet.weight.weight} ${sheet.weight.unit}${sheet.weight.note ? ` (${sheet.weight.note})` : ''}`);
  }
  lines.push('');

  for (const meal of sheet.meals) {
    if (!meal.entries.length) continue;
    lines.push(`${meal.label.toUpperCase()} (${meal.totals.calories} kcal · P ${meal.totals.protein}g · C ${meal.totals.carbs}g · F ${meal.totals.fat}g)`);
    for (const item of meal.entries) {
      const extras = [item.optionLabel, ...(item.addonLabels || [])].filter(Boolean).join(', ');
      const label = extras ? `${item.foodName} [${extras}]` : item.foodName;
      lines.push(`  • ${item.quantity}× ${label} — ${item.calories} kcal (P ${item.protein}g / C ${item.carbs}g / F ${item.fat}g)`);
    }
    lines.push('');
  }

  if (!sheet.entryCount) {
    lines.push('No food logged yet.');
  }

  return lines.join('\n').trim();
}

// ---------- Scope helper ----------
const ownerKey = (owner = 'default') => (typeof owner === 'string' && owner.trim() ? owner.trim() : 'default');

// ---------- Settings ----------
export async function getSettings(owner) {
  const key = ownerKey(owner);
  const db = getFirestore();
  if (db) {
    const snap = await db.collection(COLLECTIONS.settings).doc(key).get();
    return snap.exists ? normalizeSettings(snap.data()) : { ...DEFAULT_SETTINGS };
  }
  const store = await readLocalStore();
  return store.settings[key] ? normalizeSettings(store.settings[key]) : { ...DEFAULT_SETTINGS };
}

export async function saveSettings(owner, input) {
  const key = ownerKey(owner);
  const current = await getSettings(key);
  const next = normalizeSettings(input, current);
  const db = getFirestore();
  if (db) {
    await db.collection(COLLECTIONS.settings).doc(key).set(next);
    return next;
  }
  const store = await readLocalStore();
  store.settings[key] = next;
  await writeLocalStore(store);
  return next;
}

// ---------- Foods ----------
export async function listFoods({ q = '', category = '' } = {}) {
  const db = getFirestore();
  let items = [];
  if (db) {
    const snap = await db.collection(COLLECTIONS.foods).get();
    items = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  } else {
    const store = await readLocalStore();
    items = Object.values(store.foods);
  }

  const query = str(q, 80).toLowerCase();
  const cat = str(category, 30).toLowerCase();
  return items
    .filter((food) => {
      if (cat && cat !== 'all' && food.category !== cat) return false;
      if (!query) return true;
      return (
        String(food.name || '').toLowerCase().includes(query) ||
        String(food.brand || '').toLowerCase().includes(query) ||
        (food.options || []).some((opt) => String(opt.label || '').toLowerCase().includes(query))
      );
    })
    .sort((a, b) => {
      if (Boolean(b.favorite) !== Boolean(a.favorite)) return Number(Boolean(b.favorite)) - Number(Boolean(a.favorite));
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
}

export async function getFood(id) {
  if (!isValidId(id)) fail('Invalid food ID.');
  const db = getFirestore();
  if (db) {
    const snap = await db.collection(COLLECTIONS.foods).doc(id).get();
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  }
  const store = await readLocalStore();
  return store.foods[id] || null;
}

export async function createFood(input) {
  const food = normalizeFood(input);
  const db = getFirestore();
  if (db) {
    await db.collection(COLLECTIONS.foods).doc(food.id).set(food);
    return food;
  }
  const store = await readLocalStore();
  store.foods[food.id] = food;
  await writeLocalStore(store);
  return food;
}

export async function updateFood(id, input) {
  if (!isValidId(id)) fail('Invalid food ID.');
  const existing = await getFood(id);
  const base = existing || { id, createdAt: new Date().toISOString(), options: [] };
  const next = normalizeFood(
    { ...base, ...input, options: input.options ?? base.options },
    base
  );
  next.id = id;
  const db = getFirestore();
  if (db) {
    await db.collection(COLLECTIONS.foods).doc(id).set(next);
    return next;
  }
  const store = await readLocalStore();
  store.foods[id] = next;
  await writeLocalStore(store);
  return next;
}

export async function deleteFood(id) {
  const existing = await getFood(id);
  if (!existing) fail('Food not found.', 404);
  const db = getFirestore();
  if (db) {
    await db.collection(COLLECTIONS.foods).doc(id).delete();
    return { deleted: true, id };
  }
  const store = await readLocalStore();
  delete store.foods[id];
  await writeLocalStore(store);
  return { deleted: true, id };
}

// ---------- Entries ----------
export async function listEntries({ date = '', from = '', to = '' } = {}) {
  const db = getFirestore();
  let items = [];
  if (db) {
    let ref = db.collection(COLLECTIONS.entries);
    if (date && isValidDate(date)) {
      ref = ref.where('date', '==', date);
    } else if (from && to && isValidDate(from) && isValidDate(to)) {
      ref = ref.where('date', '>=', from).where('date', '<=', to);
    }
    const snap = await ref.get();
    items = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  } else {
    const store = await readLocalStore();
    items = Object.values(store.entries);
    if (date && isValidDate(date)) {
      items = items.filter((e) => e.date === date);
    } else if (from && to && isValidDate(from) && isValidDate(to)) {
      items = items.filter((e) => e.date >= from && e.date <= to);
    }
  }

  return items.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}

export async function getEntry(id) {
  if (!isValidId(id)) fail('Invalid entry ID.');
  const db = getFirestore();
  if (db) {
    const snap = await db.collection(COLLECTIONS.entries).doc(id).get();
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  }
  const store = await readLocalStore();
  return store.entries[id] || null;
}

export async function createEntry(input) {
  if (!input || typeof input !== 'object') fail('Entry data is required.');
  const date = isValidDate(input.date) ? input.date : todayDate();
  const meal = MEAL_SLOTS.includes(input.meal) ? input.meal : 'snack';
  const now = new Date().toISOString();
  const entryId = isValidId(input.id) ? input.id : randomUUID();

  let entry;
  // Look up food in Firestore if foodId is supplied; if a default food (def_*) isn't
  // in Firestore yet, fall back cleanly to foodSnapshot so logging NEVER fails with 404.
  const storedFood = input.foodId && isValidId(input.foodId) ? await getFood(input.foodId) : null;
  const sourceFood = storedFood || (input.foodSnapshot && typeof input.foodSnapshot === 'object' ? input.foodSnapshot : null);

  if (sourceFood && sourceFood.calories !== undefined) {
    const computed = computeEntryTotals(sourceFood, {
      quantity: input.quantity,
      optionId: input.optionId,
      addonIds: input.addonIds,
      addonCounts: input.addonCounts,
    });
    const foodName = str(sourceFood.name || input.foodName, 100);
    if (!foodName) fail('Provide a food name.');
    entry = {
      id: entryId,
      date,
      meal,
      foodId: str(storedFood?.id || input.foodId, 80),
      foodName,
      category: str(storedFood?.category || sourceFood.category || input.category, 30) || 'custom',
      ...computed,
      foodSnapshot: {
        name: foodName,
        category: str(sourceFood.category || input.category, 30) || 'custom',
        servingLabel: str(sourceFood.servingLabel, 40) || '1 serving',
        calories: Number(sourceFood.calories) || 0,
        protein: Number(sourceFood.protein) || 0,
        carbs: Number(sourceFood.carbs) || 0,
        fat: Number(sourceFood.fat) || 0,
        fiber: Number(sourceFood.fiber) || 0,
        sugar: Number(sourceFood.sugar) || 0,
        sodium: Number(sourceFood.sodium) || 0,
        options: Array.isArray(sourceFood.options) ? sourceFood.options : [],
      },
      oatmealState: input.oatmealState && typeof input.oatmealState === 'object' ? input.oatmealState : null,
      notes: str(input.notes, 300),
      createdAt: now,
      updatedAt: now,
    };
  } else {
    // Allow quick one-off manual log & Oat Meal bowl entries without polluting the food library.
    const foodName = str(input.foodName, 100);
    if (!foodName) fail('Provide a food or quick-log name.');
    const nutrients = normalizeNutrients(input);
    entry = {
      id: entryId,
      date,
      meal,
      foodId: str(input.foodId, 80),
      foodName,
      category: str(input.category, 30) || 'custom',
      quantity: num(input.quantity, { min: 0.05, max: 100, fallback: 1, round: 2 }),
      optionId: str(input.optionId, 80),
      optionLabel: str(input.optionLabel, 80),
      addonIds: Array.isArray(input.addonIds) ? input.addonIds.slice(0, 20) : [],
      addonCounts: input.addonCounts && typeof input.addonCounts === 'object' ? input.addonCounts : {},
      addonLabels: Array.isArray(input.addonLabels)
        ? input.addonLabels.map((l) => str(l, 60)).filter(Boolean).slice(0, 20)
        : [],
      servingLabel: str(input.servingLabel, 40) || '1 serving',
      ...nutrients,
      foodSnapshot: null,
      oatmealState: input.oatmealState && typeof input.oatmealState === 'object' ? input.oatmealState : null,
      notes: str(input.notes, 300),
      createdAt: now,
      updatedAt: now,
    };
  }

  const db = getFirestore();
  if (db) {
    await db.collection(COLLECTIONS.entries).doc(entry.id).set(entry);
    return entry;
  }
  const store = await readLocalStore();
  store.entries[entry.id] = entry;
  await writeLocalStore(store);
  return entry;
}

export async function updateEntry(id, input) {
  const existing = await getEntry(id);
  if (!existing) {
    // If client edited an offline entry that hasn't synced yet, create it cleanly instead of 404.
    if (input && (input.foodName || input.foodSnapshot || input.calories !== undefined)) {
      return createEntry({ ...input, id });
    }
    fail('Entry not found.', 404);
  }
  const date = input.date && isValidDate(input.date) ? input.date : existing.date;
  const meal = input.meal && MEAL_SLOTS.includes(input.meal) ? input.meal : existing.meal;
  const now = new Date().toISOString();

  let next;
  const sourceFood =
    input.foodSnapshot ||
    existing.foodSnapshot ||
    (existing.foodId ? await getFood(existing.foodId) : null);

  if (
    sourceFood &&
    !input.oatmealState &&
    input.calories === undefined &&
    (input.quantity !== undefined || input.optionId !== undefined || input.addonIds !== undefined || input.addonCounts !== undefined)
  ) {
    const computed = computeEntryTotals(sourceFood, {
      quantity: input.quantity ?? existing.quantity,
      optionId: input.optionId ?? existing.optionId,
      addonIds: input.addonIds ?? existing.addonIds,
      addonCounts: input.addonCounts !== undefined ? input.addonCounts : existing.addonCounts,
    });
    next = {
      ...existing,
      date,
      meal,
      ...computed,
      notes: input.notes !== undefined ? str(input.notes, 300) : existing.notes,
      updatedAt: now,
    };
  } else {
    const hasMacros =
      input.calories !== undefined ||
      input.protein !== undefined ||
      input.carbs !== undefined ||
      input.fat !== undefined;
    const nutrients = hasMacros ? normalizeNutrients({ ...existing, ...input }) : {};
    next = {
      ...existing,
      date,
      meal,
      foodName: input.foodName !== undefined ? str(input.foodName, 100) || existing.foodName : existing.foodName,
      quantity: input.quantity !== undefined ? num(input.quantity, { min: 0.05, max: 100, fallback: existing.quantity, round: 2 }) : existing.quantity,
      ...(Array.isArray(input.addonLabels)
        ? { addonLabels: input.addonLabels.map((l) => str(l, 60)).filter(Boolean).slice(0, 20) }
        : null),
      ...(input.oatmealState && typeof input.oatmealState === 'object'
        ? { oatmealState: input.oatmealState }
        : null),
      ...nutrients,
      notes: input.notes !== undefined ? str(input.notes, 300) : existing.notes,
      updatedAt: now,
    };
  }

  const db = getFirestore();
  if (db) {
    await db.collection(COLLECTIONS.entries).doc(id).set(next);
    return next;
  }
  const store = await readLocalStore();
  store.entries[id] = next;
  await writeLocalStore(store);
  return next;
}

export async function deleteEntry(id) {
  const existing = await getEntry(id);
  if (!existing) fail('Entry not found.', 404);
  const db = getFirestore();
  if (db) {
    await db.collection(COLLECTIONS.entries).doc(id).delete();
    return { deleted: true, id };
  }
  const store = await readLocalStore();
  delete store.entries[id];
  await writeLocalStore(store);
  return { deleted: true, id };
}

// ---------- Weights ----------
export async function listWeights({ from = '', to = '' } = {}) {
  const db = getFirestore();
  let items = [];
  if (db) {
    let ref = db.collection(COLLECTIONS.weights);
    if (from && to && isValidDate(from) && isValidDate(to)) {
      ref = ref.where('date', '>=', from).where('date', '<=', to);
    }
    const snap = await ref.get();
    items = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  } else {
    const store = await readLocalStore();
    items = Object.values(store.weights);
    if (from && to && isValidDate(from) && isValidDate(to)) {
      items = items.filter((w) => w.date >= from && w.date <= to);
    }
  }
  return items.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
}

export async function getWeight(date) {
  if (!isValidDate(date)) return null;
  const db = getFirestore();
  if (db) {
    const snap = await db.collection(COLLECTIONS.weights).doc(date).get();
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  }
  const store = await readLocalStore();
  return store.weights[date] || null;
}

export async function upsertWeight(date, input = {}) {
  if (!isValidDate(date)) fail('Provide a valid date (YYYY-MM-DD).');
  const weight = num(input.weight, { min: 15, max: 500, fallback: NaN, round: 2 });
  if (!Number.isFinite(weight)) fail('Enter a valid weight.');
  const unit = WEIGHT_UNITS.includes(input.unit) ? input.unit : 'kg';
  const existing = await getWeight(date);
  const now = new Date().toISOString();
  const record = {
    id: date,
    date,
    weight,
    unit,
    note: str(input.note, 160),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };

  const db = getFirestore();
  if (db) {
    await db.collection(COLLECTIONS.weights).doc(date).set(record);
    return record;
  }
  const store = await readLocalStore();
  store.weights[date] = record;
  await writeLocalStore(store);
  return record;
}

export async function deleteWeight(date) {
  if (!isValidDate(date)) fail('Provide a valid date (YYYY-MM-DD).');
  const existing = await getWeight(date);
  if (!existing) fail('Weight log not found.', 404);
  const db = getFirestore();
  if (db) {
    await db.collection(COLLECTIONS.weights).doc(date).delete();
    return { deleted: true, date };
  }
  const store = await readLocalStore();
  delete store.weights[date];
  await writeLocalStore(store);
  return { deleted: true, date };
}

// ---------- Daily Sheet & Summary ----------
const MEAL_LABELS = {
  breakfast: 'Breakfast',
  mid_morning: 'Mid-morning',
  lunch: 'Lunch',
  evening_snack: 'Evening snack',
  evening_meal: 'Evening meal',
  dinner: 'Dinner',
  snack: 'Snack',
};

export async function getDailySheet(dateInput, owner) {
  const date = isValidDate(dateInput) ? dateInput : todayDate();
  const [entries, weight, targets] = await Promise.all([
    listEntries({ date }),
    getWeight(date),
    getSettings(owner),
  ]);

  const meals = MEAL_SLOTS.map((slot) => {
    const mealEntries = entries.filter((item) => item.meal === slot);
    return {
      key: slot,
      label: MEAL_LABELS[slot],
      entries: mealEntries,
      totals: sumMacros(mealEntries),
    };
  });

  const totals = sumMacros(entries);
  const remaining = {
    calories: round0(targets.caloriesTarget - totals.calories),
    protein: round1(targets.proteinTarget - totals.protein),
    carbs: round1(targets.carbsTarget - totals.carbs),
    fat: round1(targets.fatTarget - totals.fat),
    fiber: round1(targets.fiberTarget - totals.fiber),
  };

  const sheet = {
    date,
    entryCount: entries.length,
    totals,
    targets,
    remaining,
    meals,
    weight,
  };
  sheet.text = formatCleanSheetText(sheet);
  return sheet;
}

export async function getSummary(daysInput = 14, endDateInput = '') {
  const days = Math.min(365, Math.max(1, Math.round(Number(daysInput) || 14)));
  const endDate = isValidDate(endDateInput) ? endDateInput : todayDate();
  const end = new Date(`${endDate}T12:00:00Z`);
  const dates = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(end);
    d.setUTCDate(end.getUTCDate() - i);
    dates.push(d.toISOString().slice(0, 10));
  }
  const from = dates[0];
  const [entries, weights] = await Promise.all([
    listEntries({ from, to: endDate }),
    listWeights({ from, to: endDate }),
  ]);

  const entryMap = new Map();
  for (const e of entries) {
    if (!entryMap.has(e.date)) entryMap.set(e.date, []);
    entryMap.get(e.date).push(e);
  }
  const weightMap = new Map(weights.map((w) => [w.date, w]));

  const series = dates.map((date) => {
    const dayEntries = entryMap.get(date) || [];
    const totals = sumMacros(dayEntries);
    const weight = weightMap.get(date) || null;
    return {
      date,
      entryCount: dayEntries.length,
      ...totals,
      weight: weight ? weight.weight : null,
      weightUnit: weight ? weight.unit : null,
    };
  });

  return { from, to: endDate, days, series };
}
