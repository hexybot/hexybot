export class TransientRequestError extends Error {}

export function checkTransientStatus(status: number) {
  if ([408, 429, 500, 502, 503, 504].includes(status)) {
    throw new TransientRequestError("A service is temporarily unavailable.");
  }
}
