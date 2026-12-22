import crypto from 'node:crypto';
import { Router } from 'express';
import { checkAdmin } from '../auth.js';
import { isFirestoreEnabled } from '../firebase.js';
import {
  createEntry,
  createFood,
  deleteEntry,
  deleteFood,
  deleteWeight,
  getDailySheet,
  getFood,
  getSettings,
  getSummary,
  listEntries,
  listFoods,
  listWeights,
  saveSettings,
  todayDate,
  updateEntry,
  updateFood,
  upsertWeight,
} from '../repositories/tracky.js';

const router = Router();

// Protect Tracky endpoints with either:
//  1. A timing-safe `x-tracky-key` header matching TRACKY_ACCESS_KEY (when configured), OR
//  2. The existing strict Firebase `checkAdmin` middleware.
function requireTrackyAuth(req, res, next) {
  const configuredKey = process.env.TRACKY_ACCESS_KEY;
  const suppliedKey = req.headers['x-tracky-key'];
  if (configuredKey && typeof suppliedKey === 'string' && suppliedKey.length > 0) {
    const expectedBuf = Buffer.from(configuredKey);
    const suppliedBuf = Buffer.from(suppliedKey);
    if (expectedBuf.length === suppliedBuf.length && crypto.timingSafeEqual(expectedBuf, suppliedBuf)) {
      req.user = { uid: process.env.ADMIN_UID || 'tracky-owner' };
      return next();
    }
    return res.status(401).json({ error: 'Invalid Tracky access key.' });
  }
  return checkAdmin(req, res, next);
}

router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
router.use(requireTrackyAuth);

const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (!error.status) console.error('Tracky API:', error.message);
    res.status(error.status || 500).json({
      error: error.status ? error.message : 'Tracky storage error. Please try again.',
    });
  }
};

router.get('/ping', (req, res) => {
  res.json({
    ok: true,
    storage: isFirestoreEnabled() ? 'firestore' : 'json',
    today: todayDate(),
  });
});

// Settings / daily targets
router.get('/settings', handle(async (req, res) => {
  res.json(await getSettings(req.user?.uid));
}));

router.put('/settings', handle(async (req, res) => {
  res.json(await saveSettings(req.user?.uid, req.body || {}));
}));

// Foods CRUD
router.get('/foods', handle(async (req, res) => {
  res.json(await listFoods({ q: req.query.q, category: req.query.category }));
}));

router.get('/foods/:id', handle(async (req, res) => {
  const food = await getFood(req.params.id);
  if (!food) return res.status(404).json({ error: 'Food not found.' });
  res.json(food);
}));

router.post('/foods', handle(async (req, res) => {
  res.status(201).json(await createFood(req.body || {}));
}));

router.put('/foods/:id', handle(async (req, res) => {
  res.json(await updateFood(req.params.id, req.body || {}));
}));

router.delete('/foods/:id', handle(async (req, res) => {
  res.json(await deleteFood(req.params.id));
}));

// Daily food entries CRUD
router.get('/entries', handle(async (req, res) => {
  res.json(await listEntries({
    date: req.query.date,
    from: req.query.from,
    to: req.query.to,
  }));
}));

router.post('/entries', handle(async (req, res) => {
  res.status(201).json(await createEntry(req.body || {}));
}));

router.put('/entries/:id', handle(async (req, res) => {
  res.json(await updateEntry(req.params.id, req.body || {}));
}));

router.delete('/entries/:id', handle(async (req, res) => {
  res.json(await deleteEntry(req.params.id));
}));

// Clean daily sheet
router.get('/sheet', handle(async (req, res) => {
  res.json(await getDailySheet(req.query.date, req.user?.uid));
}));

// Daily weight log (separate input)
router.get('/weights', handle(async (req, res) => {
  res.json(await listWeights({ from: req.query.from, to: req.query.to }));
}));

router.post('/weights', handle(async (req, res) => {
  const date = req.body?.date || todayDate();
  res.status(201).json(await upsertWeight(date, req.body || {}));
}));

router.put('/weights/:date', handle(async (req, res) => {
  res.json(await upsertWeight(req.params.date, req.body || {}));
}));

router.delete('/weights/:date', handle(async (req, res) => {
  res.json(await deleteWeight(req.params.date));
}));

// Aggregated trend summary
router.get('/summary', handle(async (req, res) => {
  res.json(await getSummary(req.query.days, req.query.endDate));
}));

export default router;
