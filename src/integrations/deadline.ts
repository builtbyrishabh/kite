// Keep the abort listener through body consumption, even if the transport stops listening after headers.
export async function withDeadline<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([operation(), cancelled.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
