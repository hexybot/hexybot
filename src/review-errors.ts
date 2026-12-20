export class ReviewFailure extends Error {
  constructor(message: string) {
    super(message);
  }
}

export class OutputLimitError extends ReviewFailure {}
