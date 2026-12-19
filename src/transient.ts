export class TransientRequestError extends Error {
  readonly retryAt?: number;
  constructor(message: string, retryAt?: number) {
    super(message);
    this.retryAt = retryAt;
  }
}

class TransientTimeoutError extends TransientRequestError {
  override name = "TimeoutError";
}

export function checkTransientStatus(status: number) {
  if (status === 408 || status === 504) {
    throw new TransientTimeoutError("A service request timed out.");
  }
  if ([429, 500, 502, 503].includes(status)) {
    throw new TransientRequestError("A service is temporarily unavailable.");
  }
}
