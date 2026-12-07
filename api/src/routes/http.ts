import type { Response } from 'express';
import type { ZodError } from 'zod';
import { DecisionError } from '../services/decisions.js';

/** 400 in the D-035 shape: one message per field, the first one wins. */
export function validationFailed(res: Response, error: ZodError): void {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) fields[String(issue.path[0])] ??= issue.message;
  res.status(400).json({
    error: { code: 'validation_failed', message: 'Check the highlighted fields.', fields },
  });
}

/** Answers a service's DecisionError in the D-035 shape; anything else goes to the error handler. */
export function failed(res: Response, e: unknown): void {
  if (!(e instanceof DecisionError)) throw e;
  res.status(e.status).json({ error: { code: e.code, message: e.message } });
}

export const notFound = (res: Response, what: string) =>
  void res.status(404).json({ error: { code: 'not_found', message: `No such ${what}.` } });
