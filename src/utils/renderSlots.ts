/** One map of the maximum size, or several smaller ones. */
export const MAX_ACTIVE_PIXELS = 25_000_000

/** Waiting maps keep their tiles in memory, so the queue needs a limit too. */
export const MAX_WAITING_PIXELS = 10 * MAX_ACTIVE_PIXELS

/** Thrown when too many renders are already waiting. */
export class ServerBusyError extends Error {
  readonly status = 503

  constructor() {
    super("Server is busy, please try again later.")
    this.name = "ServerBusyError"
  }
}

let activePixels = 0
let waitingPixels = 0
const waiting: { pixels: number; start: () => void }[] = []

/**
 * Runs an image operation once enough pixels are free, first come first served.
 * Hold a slot only while compositing or encoding. Waiting for a tile server
 * inside one would let a slow server block every other request.
 *
 * @param {number} pixels - Canvas size of the operation.
 * @param {() => Promise<T>} task - The operation. Must not request another slot.
 * @param {() => boolean} [isCancelled] - Checked before the operation starts, to skip work nobody waits for.
 * @returns {Promise<T>} The result of the operation.
 * @throws {ServerBusyError} If too many operations are waiting already.
 */
export async function withRenderSlot<T>(
  pixels: number,
  task: () => Promise<T>,
  isCancelled?: () => boolean
): Promise<T> {
  const size = Math.min(pixels || MAX_ACTIVE_PIXELS, MAX_ACTIVE_PIXELS)

  if (waiting.length > 0 || activePixels + size > MAX_ACTIVE_PIXELS) {
    if (waitingPixels + size > MAX_WAITING_PIXELS) throw new ServerBusyError()
    waitingPixels += size
    await new Promise<void>((start) => waiting.push({ pixels: size, start }))
  } else {
    activePixels += size
  }

  try {
    if (isCancelled?.()) throw new Error("Client disconnected")
    return await task()
  } finally {
    activePixels -= size
    while (
      waiting.length > 0 &&
      activePixels + waiting[0].pixels <= MAX_ACTIVE_PIXELS
    ) {
      const next = waiting.shift()!
      waitingPixels -= next.pixels
      activePixels += next.pixels
      next.start()
    }
  }
}
