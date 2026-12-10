import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../auth/middleware.js';
import { phoneField } from '../auth/phone.js';
import {
  COMMANDER_ROLES,
  createCommander,
  listCommanders,
  listUsers,
  resetPassword,
  setCommanderActive,
} from '../services/admin.js';
import { getWeights, setWeights } from '../services/settings.js';
import { validationFailed } from './http.js';

const createBody = z.object({
  name: z
    .string({ error: 'Enter the commander’s name.' })
    .trim()
    .min(1, 'Enter the commander’s name.')
    .max(100, 'Use at most 100 characters.'),
  phone: phoneField,
  role: z.enum(COMMANDER_ROLES, { error: 'Choose on-site or office commander.' }),
});

const patchBody = z.object({ active: z.boolean({ error: 'Say whether the account is active.' }) });

const notFound = { error: { code: 'not_found', message: 'No such commander.' } };

// Admin only (PRD Target Users, AC18).
export const adminCommandersRouter = Router();
adminCommandersRouter.use(requireRole('admin'));

adminCommandersRouter.get('/', async (_req, res) => {
  res.json({ commanders: await listCommanders() });
});

adminCommandersRouter.post('/', async (req, res) => {
  const parsed = createBody.safeParse(req.body);
  if (!parsed.success) {
    validationFailed(res, parsed.error);
    return;
  }
  const created = await createCommander(parsed.data);
  if (!created) {
    res.status(409).json({
      error: {
        code: 'phone_taken',
        message: 'That mobile number already has an account.',
        fields: { phone: 'That mobile number already has an account.' },
      },
    });
    return;
  }
  res.status(201).json(created);
});

adminCommandersRouter.patch('/:id', async (req, res) => {
  const id = z.uuid().safeParse(req.params.id);
  if (!id.success) {
    res.status(404).json(notFound);
    return;
  }
  const parsed = patchBody.safeParse(req.body);
  if (!parsed.success) {
    validationFailed(res, parsed.error);
    return;
  }
  const user = await setCommanderActive(id.data, parsed.data.active);
  if (!user) {
    res.status(404).json(notFound);
    return;
  }
  res.json({ user });
});

// PRD F7 / AC10 / D-054. Each group sums to 1 (within 0.001, as the web form checks), and
// w1 + w2 > 0 because the team score divides by it.
const weight = z
  .number({ error: 'Enter a number between 0 and 1.' })
  .min(0, 'Enter a number between 0 and 1.')
  .max(1, 'Enter a number between 0 and 1.');
const sumsToOne = (...v: number[]) => Math.abs(v.reduce((a, b) => a + b, 0) - 1) <= 0.001;

const weightsBody = z
  .object({
    w1: weight,
    w2: weight,
    w3: weight,
    w4: weight,
    alpha: weight,
    beta: weight,
    gamma: weight,
    freshnessMinutes: z
      .number({ error: 'Enter a whole number of minutes, 1 or more.' })
      .int('Enter a whole number of minutes, 1 or more.')
      .min(1, 'Enter a whole number of minutes, 1 or more.')
      .max(10_080, 'Use at most 10080 minutes (one week).'),
  })
  .refine((b) => sumsToOne(b.w1, b.w2, b.w3, b.w4), {
    path: ['w1'],
    message: 'w1 to w4 must add up to 1.',
  })
  .refine((b) => sumsToOne(b.alpha, b.beta, b.gamma), {
    path: ['alpha'],
    message: 'α, β and γ must add up to 1.',
  })
  .refine((b) => b.w1 + b.w2 > 0, {
    path: ['w2'],
    message: 'w1 and w2 cannot both be 0: the team score divides by w1 + w2.',
  });

// Admin only: AC18 "only the Admin can change weights".
export const adminWeightsRouter = Router();
adminWeightsRouter.use(requireRole('admin'));

adminWeightsRouter.get('/', async (_req, res) => {
  res.json({ weights: await getWeights() });
});

adminWeightsRouter.put('/', async (req, res) => {
  const parsed = weightsBody.safeParse(req.body);
  if (!parsed.success) {
    validationFailed(res, parsed.error);
    return;
  }
  res.json({ weights: await setWeights(parsed.data) });
});

// AC25 / D-051: the Admin resets any other user's password; the temporary one is shown once.
export const adminUsersRouter = Router();
adminUsersRouter.use(requireRole('admin'));

adminUsersRouter.get('/', async (_req, res) => {
  res.json({ users: await listUsers() });
});

adminUsersRouter.post('/:id/reset-password', async (req, res) => {
  const id = z.uuid().safeParse(req.params.id);
  if (!id.success) {
    res.status(404).json({ error: { code: 'not_found', message: 'No such user.' } });
    return;
  }
  if (id.data === res.locals.user!.id) {
    res.status(400).json({
      error: { code: 'self_reset', message: 'Ask another Admin, or change it after signing in.' },
    });
    return;
  }
  const result = await resetPassword(res.locals.user!.id, id.data);
  if (!result) {
    res.status(404).json({ error: { code: 'not_found', message: 'No such user.' } });
    return;
  }
  res.json(result);
});
