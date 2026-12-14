export async function runGuardedSubmission(inFlightRef, setPending, submit) {
  if (inFlightRef.current) return;

  inFlightRef.current = true;
  setPending(true);
  try {
    return await submit();
  } finally {
    inFlightRef.current = false;
    setPending(false);
  }
}

export function idempotencyKeyFor(payloadRef, payload, createKey = () => globalThis.crypto.randomUUID()) {
  const serializedPayload = JSON.stringify(payload);
  if (payloadRef.current?.payload !== serializedPayload) {
    payloadRef.current = {
      key: createKey(),
      payload: serializedPayload,
    };
  }
  return payloadRef.current.key;
}
