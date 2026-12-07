import { Router, type RequestHandler } from 'express';
import type { PublicUser } from '../auth/sessions.js';
import { z } from 'zod';
import { requireRole } from '../auth/middleware.js';
import {
  closeRequest,
  complete,
  myAssignment,
  respond,
  withdraw,
} from '../services/assignments.js';
import { seqOf } from '../services/requests.js';
import { failed, notFound, validationFailed } from './http.js';

// PRD F10. Volunteers act only on their own assignments (ownership is checked in the service);
// commanders withdraw offers, complete team deployments and close requests.

const COMMANDERS = ['onsite_commander', 'office_commander'] as const;

export const assignmentsRouter = Router();

// The volunteer's own latest assignment. Never the citizen's phone (AC14, AC18).
assignmentsRouter.get('/me/assignment', requireRole('volunteer'), async (_req, res) => {
  res.json({ assignment: await myAssignment(res.locals.user!.id) });
});

/** POST /assignments/:id/<action>: 204, or the service's 404/409. */
const byId =
  (act: (user: PublicUser, id: string) => Promise<unknown>): RequestHandler =>
  async (req, res) => {
    const id = z.uuid().safeParse(req.params.id);
    if (!id.success) return notFound(res, 'assignment');
    try {
      await act(res.locals.user!, id.data);
      res.status(204).end();
    } catch (e) {
      failed(res, e);
    }
  };

assignmentsRouter.post(
  '/assignments/:id/accept',
  requireRole('volunteer'),
  byId((u, id) => respond(u, id, 'accept', new Date())),
);
assignmentsRouter.post(
  '/assignments/:id/decline',
  requireRole('volunteer'),
  byId((u, id) => respond(u, id, 'decline', new Date())),
);
// A volunteer completes their own task; a commander completes a team's deployment.
assignmentsRouter.post(
  '/assignments/:id/complete',
  requireRole('volunteer', ...COMMANDERS),
  byId((u, id) => complete(u, id, new Date())),
);
assignmentsRouter.post('/assignments/:id/withdraw', requireRole(...COMMANDERS), byId(withdraw));

const closeBody = z.object({
  status: z.enum(['resolved', 'cancelled'], { error: 'Choose resolved or cancelled.' }),
});

// AC16: only a commander sets Resolved or Cancelled.
assignmentsRouter.post('/requests/:ref/close', requireRole(...COMMANDERS), async (req, res) => {
  const body = closeBody.safeParse(req.body);
  if (!body.success) return validationFailed(res, body.error);
  const seq = seqOf(String(req.params.ref));
  if (seq === null) return notFound(res, 'request');
  try {
    await closeRequest(res.locals.user!, seq, body.data.status);
    res.status(204).end();
  } catch (e) {
    failed(res, e);
  }
});
