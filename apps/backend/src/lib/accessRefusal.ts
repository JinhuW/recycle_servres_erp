import type { Context } from 'hono';

/**
 * A change to someone's access the caller may not make, with its answer.
 * Thrown inside the transaction, so a refused write leaves nothing behind.
 */
export class AccessRefusal extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'AccessRefusal';
  }
}

export async function answerRefusal(c: Context, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (e) {
    if (!(e instanceof AccessRefusal)) throw e;
    return c.json({ error: e.message, ...(e.code && { code: e.code }) }, e.status);
  }
}

/** The body's fields, unchecked; anything but an object reads as having none. */
export async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  const body: unknown = await c.req.json().catch(() => null);
  return body && typeof body === 'object' ? body as Record<string, unknown> : {};
}
