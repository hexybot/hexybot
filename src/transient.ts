export class TransientRequestError extends Error {
  readonly retryAt?: number;
  constructor(message: string, retryAt?: number) {
    super(message);
    this.retryAt = retryAt;
  }
}

export class TransientStatusError extends TransientRequestError {
  readonly status: number;
  constructor(status: number) {
    super(`Service returned HTTP ${status}.`);
    this.status = status;
    if (status === 408 || status === 504) this.name = "TimeoutError";
  }
}

export function checkTransientStatus(status: number) {
  if ([408, 429, 500, 502, 503, 504].includes(status)) throw new TransientStatusError(status);
}
export class ConnectionFailure extends TransientRequestError {}
