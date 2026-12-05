import { Router, type Response } from 'express';
import { z } from 'zod';
import { requireRole } from '../auth/middleware.js';
import { SKILLS } from '../scoring/responder.js';
import {
  approveSelection,
  DecisionError,
  rejectRecommendation,
  selectResponders,
  sendBackSelection,
} from '../services/decisions.js';
import { seqOf } from '../services/requests.js';
import { validationFailed } from './http.js';

// PRD F9 two-level decision. Level 1 is the on-site commander only, level 2 the office
// commander only; the roles are exclusive both ways (AC22, D-050).

const unique = <T>(v: T[]) => [...new Set(v)];
const skills = z
  .array(z.enum(SKILLS, { error: 'Unknown skill.' }))
  .min(1, 'Choose at least one skill.')
  .transform(unique);

const selectBody = z
  .object({
    requiredSkills: skills,
    volunteerIds: z.array(z.uuid()).default([]).transform(unique),
    teamIds: z.array(z.uuid()).default([]).transform(unique),
  })
  .refine((b) => b.volunteerIds.length + b.teamIds.length > 0, {
    message: 'Choose at least one responder.',
    path: ['responders'],
  });

const rejectBody = z.object({
  requiredSkills: skills.optional(),
  reason: z.string().trim().max(500).optional(),
});

// Strict and empty: approval is all-or-nothing, so no body can name responders (AC22).
const approveBody = z.strictObject({});

const sendBackBody = z.object({
  reason: z.string({ error: 'Give a reason.' }).trim().min(1, 'Give a reason.').max(500),
});

function failed(res: Response, e: unknown): void {
  if (!(e instanceof DecisionError)) throw e;
  res.status(e.status).json({ error: { code: e.code, message: e.message } });
}

const notFound = (res: Response, what: string) =>
  res.status(404).json({ error: { code: 'not_found', message: `No such ${what}.` } });

export const decisionsRouter = Router();

decisionsRouter.post(
  '/requests/:ref/selections',
  requireRole('onsite_commander'),
  async (req, res) => {
    const body = selectBody.safeParse(req.body);
    if (!body.success) return validationFailed(res, body.error);
    const seq = seqOf(String(req.params.ref));
    if (seq === null) return void notFound(res, 'request');
    try {
      res.status(201).json(await selectResponders(res.locals.user!, seq, body.data, new Date()));
    } catch (e) {
      failed(res, e);
    }
  },
);

decisionsRouter.post(
  '/requests/:ref/rejections',
  requireRole('onsite_commander'),
  async (req, res) => {
    const body = rejectBody.safeParse(req.body ?? {});
    if (!body.success) return validationFailed(res, body.error);
    const seq = seqOf(String(req.params.ref));
    if (seq === null) return void notFound(res, 'request');
    try {
      await rejectRecommendation(res.locals.user!, seq, body.data, new Date());
      res.status(204).end();
    } catch (e) {
      failed(res, e);
    }
  },
);

decisionsRouter.post(
  '/selections/:id/approve',
  requireRole('office_commander'),
  async (req, res) => {
    const body = approveBody.safeParse(req.body ?? {});
    if (!body.success) return validationFailed(res, body.error);
    const id = z.uuid().safeParse(req.params.id);
    if (!id.success) return void notFound(res, 'selection');
    try {
      res.json(await approveSelection(res.locals.user!, id.data, new Date()));
    } catch (e) {
      failed(res, e);
    }
  },
);

decisionsRouter.post(
  '/selections/:id/send-back',
  requireRole('office_commander'),
  async (req, res) => {
    const body = sendBackBody.safeParse(req.body);
    if (!body.success) return validationFailed(res, body.error);
    const id = z.uuid().safeParse(req.params.id);
    if (!id.success) return void notFound(res, 'selection');
    try {
      await sendBackSelection(res.locals.user!, id.data, body.data.reason, new Date());
      res.status(204).end();
    } catch (e) {
      failed(res, e);
    }
  },
);
