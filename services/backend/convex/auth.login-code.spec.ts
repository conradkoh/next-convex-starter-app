import type { SessionId } from 'convex-helpers/server/sessions';
import { expect, test } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import * as authModule from './auth';

const CODE = 'ABCD2345';
const WRONG_CODE = 'WXYZ6789';
const MAX_FAILED_ATTEMPTS = 10;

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

async function seedCode(): Promise<Id<'users'>> {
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
      expiresAt: Date.now() + 60_000,
    });
    return userId;
  });
}

function newSessionId(label: string): SessionId {
  return `${label}-${Math.random().toString(36).slice(2)}` as SessionId;
}

async function verify(code: string, label: string) {
  return await t.mutation(api.auth.verifyLoginCode, {
    sessionId: newSessionId(label),
    code,
  });
}

async function readThrottleRows(): Promise<Doc<'loginCodeThrottle'>[]> {
  return await t.run(async (ctx) => await ctx.db.query('loginCodeThrottle').collect());
}

test('failed attempts from different sessions share one throttle and block a valid code', async () => {
  await resetLoginCodeState();
  await seedCode();

  for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) {
    const result = await verify(WRONG_CODE, `fail-${i}`);
    expect(result).toMatchObject({ success: false, reason: 'invalid_code' });
  }

  const limited = await verify(WRONG_CODE, 'limited');
  expect(limited).toMatchObject({ success: false, reason: 'rate_limited' });
  if (!('retryAfter' in limited)) {
    throw new Error('Expected retryAfter on the rate_limited result');
  }
  expect(limited.retryAfter).toBeGreaterThan(0);
  expect(limited.retryAfter).toBeLessThanOrEqual(60);
  expect(limited.message).toMatch(/^Too many failed attempts\. Please try again in \d+ seconds\.$/);

  const validBlocked = await verify(CODE, 'valid-blocked');
  expect(validBlocked).toMatchObject({ success: false, reason: 'rate_limited' });

  const attemptRows = await t.run(async (ctx) => await ctx.db.query('loginAttempts').collect());
  expect(attemptRows).toHaveLength(0);
});

test('a successful verification does not reset the shared failure budget', async () => {
  await resetLoginCodeState();
  await seedCode();

  for (let i = 0; i < 3; i++) {
    expect(await verify(WRONG_CODE, `before-${i}`)).toMatchObject({
      success: false,
      reason: 'invalid_code',
    });
  }
  expect((await verify(CODE, 'success')).success).toBe(true);

  for (let i = 0; i < MAX_FAILED_ATTEMPTS - 3; i++) {
    expect(await verify(WRONG_CODE, `after-${i}`)).toMatchObject({
      success: false,
      reason: 'invalid_code',
    });
  }
  expect(await verify(WRONG_CODE, 'limited')).toMatchObject({
    success: false,
    reason: 'rate_limited',
  });
});

test('the window resets after 60 seconds and a new failure starts a new window', async () => {
  await resetLoginCodeState();
  await seedCode();
  for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) {
    await verify(WRONG_CODE, `fill-${i}`);
  }
  const rows = await readThrottleRows();
  expect(rows).toHaveLength(1);
  await t.run(async (ctx) => {
    await ctx.db.patch('loginCodeThrottle', rows[0]._id, {
      windowStartedAt: Date.now() - 61_000,
    });
  });

  const afterWindow = await verify(CODE, 'after-window');
  expect(afterWindow.success).toBe(true);

  const reset = await verify(WRONG_CODE, 'reset');
  expect(reset).toMatchObject({ success: false, reason: 'invalid_code' });
  const [rowAfterReset] = await readThrottleRows();
  expect(rowAfterReset.failedCount).toBe(1);
  expect(rowAfterReset.windowStartedAt).toBeGreaterThan(Date.now() - 5_000);
});

test('invite loginAttempts rows do not block login code verification', async () => {
  await resetLoginCodeState();
  await seedCode();
  const sessionId = newSessionId('invite-locked');
  await t.run(async (ctx) => {
    await ctx.db.insert('loginAttempts', {
      sessionId,
      attemptCount: 5,
      lastAttemptAt: Date.now(),
      lockedUntil: Date.now() + 15 * 60 * 1000,
    });
  });

  const result = await t.mutation(api.auth.verifyLoginCode, { sessionId, code: CODE });
  expect(result.success).toBe(true);
});

test('a valid code authenticates once', async () => {
  await resetLoginCodeState();
  await seedCode();
  expect((await verify(CODE, 'first')).success).toBe(true);
  expect(await verify(CODE, 'second')).toMatchObject({
    success: false,
    reason: 'invalid_code',
  });
});

test('checkCodeValidity is not exported', () => {
  expect('checkCodeValidity' in authModule).toBe(false);
  expect('verifyLoginCode' in authModule).toBe(true);
});
