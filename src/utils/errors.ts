/**
 * Error for invalid client input (bad format, out-of-range dimensions, too many
 * features). Carries an HTTP status so the controller can answer 4xx instead of
 * treating it as an internal failure.
 */
export class ValidationError extends Error {
  readonly status = 422

  constructor(message: string) {
    super(message)
    this.name = "ValidationError"
  }
}
