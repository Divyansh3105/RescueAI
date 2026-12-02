import { Router } from 'express';
import { z } from 'zod';
import { phoneField } from '../auth/phone.js';
import { requireRole } from '../auth/middleware.js';
import { rateLimit } from '../rate-limit.js';
import { SKILLS } from '../scoring/responder.js';
import { recommend } from '../services/recommendations.js';
import { createRequest, FLAGS, listQueue } from '../services/requests.js';
import { validationFailed } from './http.js';

const count = z
  .number({ error: 'Enter a whole number.' })
  .int('Enter a whole number.')
  .min(0)
  .max(100_000);

const newRequest = z.object({
  lat: z
    .number({ error: 'Choose your location.' })
    .min(-90, 'Choose your location.')
    .max(90, 'Choose your location.'),
  lon: z
    .number({ error: 'Choose your location.' })
    .min(-180, 'Choose your location.')
    .max(180, 'Choose your location.'),
  hazard: z.enum(['flood', 'landslide'], { error: 'Choose flood or landslide.' }),
  phone: phoneField,
  contactName: z.string().trim().max(100).optional(),
  affected: count.optional(),
  trapped: count.optional(),
  injured: count.optional(),
  flags: z.array(z.enum(FLAGS)).default([]),
  description: z.string().trim().max(2000).optional(),
});

export const requestsRouter = Router();

// Public: the only unauthenticated write besides login (RULES.md -> API Rules). D-036: 30 per 10 minutes per IP.
requestsRouter.post('/', rateLimit({ max: 30, windowMs: 10 * 60_000 }), async (req, res) => {
  const parsed = newRequest.safeParse(req.body);
  if (!parsed.success) {
    validationFailed(res, parsed.error);
    return;
  }
  res.status(201).json({ ref: await createRequest(parsed.data) });
});

// PRD F7: required skills default from the hazard; the commander may pass others as
// ?skills=first_aid,swimming (at least one).
const recommendQuery = z.object({
  skills: z
    .string()
    .transform((v) => [...new Set(v.split(','))])
    .pipe(z.array(z.enum(SKILLS, { error: 'Unknown skill.' })).min(1, 'Choose at least one skill.'))
    .optional(),
});

// PRD F7/F8. Commanders only: names and distances of volunteers (AC18).
requestsRouter.get(
  '/:ref/recommendations',
  requireRole('onsite_commander', 'office_commander'),
  async (req, res) => {
    const query = recommendQuery.safeParse(req.query);
    if (!query.success) {
      validationFailed(res, query.error);
      return;
    }
    const seq = /^RQ-(\d{1,9})$/.exec(String(req.params.ref))?.[1];
    const result = seq && (await recommend(Number(seq), query.data.skills, new Date()));
    if (!result) {
      res.status(404).json({ error: { code: 'not_found', message: 'No such request.' } });
      return;
    }
    res.json(result);
  },
);

export const queueRouter = Router();

// On-site and office commanders only: the rows carry the citizen's phone number (AC14, AC18).
queueRouter.get('/', requireRole('onsite_commander', 'office_commander'), async (_req, res) => {
  res.json({ requests: await listQueue(new Date()) });
});
