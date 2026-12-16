import { createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';

export function safeCodeEqual(expected: string, actual: string): boolean {
  const left = createHash('sha256').update(expected).digest();
  const right = createHash('sha256').update(actual).digest();
  return timingSafeEqual(left, right);
}

export function requireAccessCode(code: string): RequestHandler {
  return (request, response, next) => {
    const provided = request.header('x-access-code') ?? '';
    if (safeCodeEqual(code, provided)) {
      next();
      return;
    }
    response.status(401).json({ error: 'Access code required.' });
  };
}
