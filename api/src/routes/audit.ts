import { desc, eq, sql } from 'drizzle-orm';
import { Router } from 'express';
import { requireRole } from '../auth/middleware.js';
import { db } from '../db/client.js';
import { auditEntries, users } from '../db/schema.js';

// PRD F13: commanders and the Admin can read the log; nothing here writes it. Snapshots are
// built without phone numbers or coordinates (AC20), so they are returned as stored.
// ponytail: newest 200 only, no paging or filters. Add a before-id cursor if the log outgrows it.
export const auditRouter = Router();

auditRouter.get(
  '/audit',
  requireRole('onsite_commander', 'office_commander', 'admin'),
  async (_req, res) => {
    const entries = await db
      .select({
        id: auditEntries.id,
        at: auditEntries.createdAt,
        actor: users.name,
        role: users.role,
        action: auditEntries.action,
        targetType: auditEntries.targetType,
        targetId: auditEntries.targetId,
        // Selections and assignments are keyed by UUID; show the request they belong to.
        request: sql<string | null>`case ${auditEntries.targetType}
          when 'request' then ${auditEntries.targetId}
          when 'selection' then (select 'RQ-' || r.seq from selections s join rescue_requests r on r.id = s.request_id where s.id::text = ${auditEntries.targetId})
          when 'assignment' then (select 'RQ-' || r.seq from assignments a join rescue_requests r on r.id = a.request_id where a.id::text = ${auditEntries.targetId})
        end`,
        snapshot: auditEntries.snapshot,
      })
      .from(auditEntries)
      .innerJoin(users, eq(users.id, auditEntries.actorId))
      .orderBy(desc(auditEntries.id))
      .limit(200);
    res.json({ entries });
  },
);
