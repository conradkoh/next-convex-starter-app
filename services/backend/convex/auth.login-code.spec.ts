import type { SessionId } from 'convex-helpers/server/sessions';
import { beforeEach, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import * as authModule from './auth';

const CODE = 'ABCD2345';
const WRONG_CODE = 'WXYZ6789';
const MAX_FAILED_ATTEMPTS = 10;
const WINDOW_MS = 60_000;

/**
 * Clears the tables used by the login code flow. The shared test instance keeps
 * one deployment-wide throttle row, so each test starts from an empty state.
 */
async function resetLoginCodeState(): Promise<void> {
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query('loginCodes').collect()) {
      await ctx.db.delete('loginCodes', row._id);
    }
    for (const row of await ctx.db.query('loginCodeThrottle').collect()) {
      await ctx.db.delete('loginCodeThrottle', row._id);
    }
    for (const row of await ctx.db.query('loginAttempts').collect()) {
      await ctx.db.delete('loginAttempts', row._id);
    }
  });
}

beforeEach(resetLoginCodeState);

async function seedCode(opts: { expiresAt?: number } = {}): Promise<Id<'users'>> {
  return await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      type: 'anonymous',
      name: `LoginCode-${Math.random().toString(36).slice(2)}`,
      accessLevel: 'user',
    });
    await ctx.db.insert('loginCodes', {
      code: CODE,
      userId,
      createdAt: Date.now(),
      expiresAt: opts.expiresAt ?? Date.now() + WINDOW_MS,
    });
    return userId;
  });
}

function newSessionId(label: string): SessionId {
  return `${label}-${Math.random().toString(36).slice(2)}` as SessionId;
}

async function verify(code: string, label: string) {
  const sessionId = newSessionId(label);
  const result = await t.mutation(api.auth.verifyLoginCode, {
    sessionId,
    code,
  });
  return { result, sessionId };
}

async function readThrottleRows(): Promise<Doc<'loginCodeThrottle'>[]> {
  return await t.run(async (ctx) => await ctx.db.query('loginCodeThrottle').collect());
}

async function readSessionsFor(sessionId: SessionId): Promise<Doc<'sessions'>[]> {
  return await t.run(
    async (ctx) =>
      await ctx.db
        .query('sessions')
        .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
        .collect()
  );
}

test('failed attempts from different sessions share one throttle and block a valid code', async () => {
  await seedCode();

  for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) {
    const { result } = await verify(WRONG_CODE, `fail-${i}`);
    expect(result).toMatchObject({ success: false, reason: 'invalid_code' });
  }

  const { result: limited } = await verify(WRONG_CODE, 'limited');
  expect(limited).toMatchObject({ success: false, reason: 'rate_limited' });
  if (!('retryAfter' in limited)) {
    throw new Error('Expected retryAfter on the rate_limited result');
  }
  expect(Number.isInteger(limited.retryAfter)).toBe(true);
  expect(limited.retryAfter).toBeGreaterThan(0);
  expect(limited.retryAfter).toBeLessThanOrEqual(60);
  expect(limited.message).toBe(
    `Too many failed attempts. Please try again in ${limited.retryAfter} seconds.`
  );

  const { result: validBlocked, sessionId: blockedSessionId } = await verify(CODE, 'valid-blocked');
  expect(validBlocked).toMatchObject({ success: false, reason: 'rate_limited' });

  // A blocked caller is not logged in: the valid code stays and no session binds the caller.
  const remainingCodes = await t.run(async (ctx) => await ctx.db.query('loginCodes').collect());
  expect(remainingCodes.map((row) => row.code)).toEqual([CODE]);
  const blockedSessions = await readSessionsFor(blockedSessionId);
  expect(blockedSessions).toEqual([]);

  const attemptRows = await t.run(async (ctx) => await ctx.db.query('loginAttempts').collect());
  expect(attemptRows).toHaveLength(0);
});

test('a successful verification does not reset the shared failure budget', async () => {
  await seedCode();

  for (let i = 0; i < 3; i++) {
    const { result } = await verify(WRONG_CODE, `before-${i}`);
    expect(result).toMatchObject({
      success: false,
      reason: 'invalid_code',
    });
  }
  expect((await verify(CODE, 'success')).result.success).toBe(true);

  for (let i = 0; i < MAX_FAILED_ATTEMPTS - 3; i++) {
    const { result } = await verify(WRONG_CODE, `after-${i}`);
    expect(result).toMatchObject({
      success: false,
      reason: 'invalid_code',
    });
  }
  expect((await verify(WRONG_CODE, 'limited')).result).toMatchObject({
    success: false,
    reason: 'rate_limited',
  });
});

test('the window resets after 60 seconds and a new failure starts a new window', async () => {
  await seedCode();
  for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) {
    const { result } = await verify(WRONG_CODE, `fill-${i}`);
    expect(result).toMatchObject({ success: false, reason: 'invalid_code' });
  }
  const staleWindowStartedAt = Date.now() - WINDOW_MS - 1_000;
  const rows = await readThrottleRows();
  expect(rows).toHaveLength(1);
  await t.run(async (ctx) => {
    await ctx.db.patch('loginCodeThrottle', rows[0]._id, {
      windowStartedAt: staleWindowStartedAt,
    });
  });

  const { result: afterWindow } = await verify(CODE, 'after-window');
  expect(afterWindow.success).toBe(true);

  const { result: reset } = await verify(WRONG_CODE, 'reset');
  expect(reset).toMatchObject({ success: false, reason: 'invalid_code' });

  const rowsAfterReset = await readThrottleRows();
  expect(rowsAfterReset).toHaveLength(1);
  const [rowAfterReset] = rowsAfterReset;
  expect(rowAfterReset.failedCount).toBe(1);
  // The expired window start moved forward to the reset failure time.
  expect(rowAfterReset.windowStartedAt).toBeGreaterThan(staleWindowStartedAt + WINDOW_MS);
});

test('invite loginAttempts rows neither block nor change during login code verification', async () => {
  await seedCode();
  const sessionId = newSessionId('invite-locked');
  const lockedUntil = Date.now() + 15 * 60 * 1000;
  const attemptId = await t.run(async (ctx) => {
    return await ctx.db.insert('loginAttempts', {
      sessionId,
      attemptCount: 5,
      lastAttemptAt: Date.now(),
      lockedUntil,
    });
  });

  const result = await t.mutation(api.auth.verifyLoginCode, { sessionId, code: CODE });
  expect(result.success).toBe(true);

  const rowAfterLogin = await t.run(async (ctx) => await ctx.db.get('loginAttempts', attemptId));
  expect(rowAfterLogin).toMatchObject({ attemptCount: 5, lockedUntil });
});

test('an expired code is rejected and counts as a failed attempt', async () => {
  await seedCode({ expiresAt: Date.now() - 1_000 });

  const { result } = await verify(CODE, 'expired');
  expect(result).toMatchObject({ success: false, reason: 'code_expired' });

  const rows = await readThrottleRows();
  expect(rows).toHaveLength(1);
  expect(rows[0].failedCount).toBe(1);
  const codes = await t.run(async (ctx) => await ctx.db.query('loginCodes').collect());
  expect(codes).toHaveLength(0);
});

test('a valid code authenticates once', async () => {
  await seedCode();
  expect((await verify(CODE, 'first')).result.success).toBe(true);
  expect((await verify(CODE, 'second')).result).toMatchObject({
    success: false,
    reason: 'invalid_code',
  });
});

test('checkCodeValidity is not exported', () => {
  expect('checkCodeValidity' in authModule).toBe(false);
  expect('verifyLoginCode' in authModule).toBe(true);
});
