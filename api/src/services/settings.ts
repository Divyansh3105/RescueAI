import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { scoringWeights } from '../db/schema.js';
import type { Db } from './recommendations.js';

/** The single settings row (D-056): weights, Freshness window, latest location request. */
export async function getSettings(q: Db = db) {
  const [row] = await q.select().from(scoringWeights);
  if (!row) throw new Error('scoring_weights row is missing; migration 0002 inserts it.');
  return row;
}

/** What the Admin sees and edits (PRD F7, AC10, D-054). Built explicitly, never the raw row. */
export interface Weights {
  w1: number;
  w2: number;
  w3: number;
  w4: number;
  alpha: number;
  beta: number;
  gamma: number;
  freshnessMinutes: number;
}

const weightsOf = (r: Weights & { updatedAt: Date }) => ({
  w1: r.w1,
  w2: r.w2,
  w3: r.w3,
  w4: r.w4,
  alpha: r.alpha,
  beta: r.beta,
  gamma: r.gamma,
  freshnessMinutes: r.freshnessMinutes,
  updatedAt: r.updatedAt,
});

export async function getWeights() {
  return weightsOf(await getSettings());
}

/**
 * Replaces the weights. The next queue or recommendation read uses them (AC10). Not audited:
 * weight changes are not an F13 event, like commander creation (MEMORY 2026-11-14).
 */
export async function setWeights(w: Weights) {
  const [row] = await db
    .update(scoringWeights)
    .set({ ...w, updatedAt: new Date() })
    .where(eq(scoringWeights.id, 1))
    .returning();
  return weightsOf(row!);
}
