import assert from "node:assert/strict";
import test from "node:test";
import {
  idempotencyKeyFor,
  runGuardedSubmission,
} from "./guardedSubmission.js";

for (const operation of ["squad", "player", "friendly match"]) {
  test(`rapid repeated ${operation} submissions only run once`, async () => {
    const inFlight = { current: false };
    const pending = [];
    let calls = 0;
    let finish;
    const first = runGuardedSubmission(inFlight, (value) => pending.push(value), () => {
      calls += 1;
      return new Promise((resolve) => {
        finish = resolve;
      });
    });

    const second = runGuardedSubmission(inFlight, (value) => pending.push(value), async () => {
      calls += 1;
    });

    assert.equal(calls, 1);
    assert.deepEqual(pending, [true]);
    assert.equal(await second, undefined);
    finish();
    await first;
    assert.deepEqual(pending, [true, false]);
    assert.equal(inFlight.current, false);
  });
}

test("a failed submission releases its guard so the same action can retry", async () => {
  const inFlight = { current: false };
  const pending = [];
  let calls = 0;

  await assert.rejects(
    runGuardedSubmission(inFlight, (value) => pending.push(value), async () => {
      calls += 1;
      throw new Error("temporary failure");
    }),
    /temporary failure/,
  );
  await runGuardedSubmission(inFlight, (value) => pending.push(value), async () => {
    calls += 1;
  });

  assert.equal(calls, 2);
  assert.equal(inFlight.current, false);
  assert.deepEqual(pending, [true, false, true, false]);
});

test("an idempotency key is reused only while its payload is unchanged", () => {
  const request = { current: null };
  let sequence = 0;
  const createKey = () => `key-${++sequence}`;

  const firstKey = idempotencyKeyFor(request, { name: "Northside" }, createKey);
  const retryKey = idempotencyKeyFor(request, { name: "Northside" }, createKey);
  const changedPayloadKey = idempotencyKeyFor(request, { name: "Eastside" }, createKey);

  assert.equal(firstKey, retryKey);
  assert.notEqual(firstKey, changedPayloadKey);
});

test("friendly-match retries reuse their key and an intentional rematch gets a new key", () => {
  const request = { current: null };
  let sequence = 0;
  const createKey = () => `match-key-${++sequence}`;
  const payload = {
    homeSquadId: "home-squad",
    opponentName: "Rovers",
    kickoffAt: "2026-12-20T15:00",
    venue: "Stadium",
  };

  const firstKey = idempotencyKeyFor(request, payload, createKey);
  const retryKey = idempotencyKeyFor(request, payload, createKey);
  request.current = null;
  const rematchKey = idempotencyKeyFor(request, payload, createKey);

  assert.equal(firstKey, retryKey);
  assert.notEqual(firstKey, rematchKey);
});
