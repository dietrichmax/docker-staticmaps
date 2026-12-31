import {
  MAX_ACTIVE_PIXELS,
  MAX_WAITING_PIXELS,
  ServerBusyError,
  withRenderSlot,
} from "../../src/utils/renderSlots"

const flush = () => new Promise((resolve) => setImmediate(resolve))

function job(pixels: number) {
  let finish!: () => void
  let fail!: (error: Error) => void
  const state = { started: false }
  const done = withRenderSlot(pixels, () => {
    state.started = true
    return new Promise<void>((resolve, reject) => {
      finish = resolve
      fail = reject
    })
  })
  return { state, done, finish: () => finish(), fail: (e: Error) => fail(e) }
}

describe("withRenderSlot", () => {
  it("runs maps of the maximum size one at a time", async () => {
    const first = job(MAX_ACTIVE_PIXELS)
    const second = job(MAX_ACTIVE_PIXELS)
    await flush()
    expect([first.state.started, second.state.started]).toEqual([true, false])

    first.finish()
    await first.done
    await flush()
    expect(second.state.started).toBe(true)

    second.finish()
    await second.done
  })

  it("runs small maps in parallel", async () => {
    const jobs = Array.from({ length: 20 }, () => job(800 * 600))
    await flush()
    expect(jobs.every((j) => j.state.started)).toBe(true)

    jobs.forEach((j) => j.finish())
    await Promise.all(jobs.map((j) => j.done))
  })

  it("does not let small maps overtake a waiting large one forever", async () => {
    const small = job(800 * 600)
    const large = job(MAX_ACTIVE_PIXELS)
    const late = job(800 * 600)
    await flush()
    expect([large.state.started, late.state.started]).toEqual([false, false])

    small.finish()
    await small.done
    await flush()
    expect([large.state.started, late.state.started]).toEqual([true, false])

    large.finish()
    await large.done
    await flush()
    late.finish()
    await late.done
  })

  it("frees the slot when an operation fails", async () => {
    const broken = job(MAX_ACTIVE_PIXELS)
    await flush()
    broken.fail(new Error("render failed"))
    await expect(broken.done).rejects.toThrow("render failed")

    await expect(
      withRenderSlot(MAX_ACTIVE_PIXELS, async () => "ok")
    ).resolves.toBe("ok")
  })

  it("refuses work once the queue is full and recovers afterwards", async () => {
    const active = job(MAX_ACTIVE_PIXELS)
    const queued = Array.from(
      { length: MAX_WAITING_PIXELS / MAX_ACTIVE_PIXELS },
      () => withRenderSlot(MAX_ACTIVE_PIXELS, async () => "ok")
    )

    await expect(withRenderSlot(1, async () => "never")).rejects.toBeInstanceOf(
      ServerBusyError
    )

    active.finish()
    await active.done
    expect(new Set(await Promise.all(queued))).toEqual(new Set(["ok"]))
    await expect(withRenderSlot(1, async () => "ok")).resolves.toBe("ok")
  })

  it("skips queued work of disconnected clients", async () => {
    const active = job(MAX_ACTIVE_PIXELS)
    const task = jest.fn()
    let gone = false
    const abandoned = withRenderSlot(MAX_ACTIVE_PIXELS, task, () => gone)
    const next = withRenderSlot(MAX_ACTIVE_PIXELS, async () => "ok")

    gone = true
    active.finish()

    await expect(abandoned).rejects.toThrow("Client disconnected")
    expect(task).not.toHaveBeenCalled()
    await expect(next).resolves.toBe("ok")
  })

  it("keeps the limit intact when a size is not a number", async () => {
    await withRenderSlot(NaN, async () => undefined)

    const first = job(MAX_ACTIVE_PIXELS)
    const second = job(MAX_ACTIVE_PIXELS)
    await flush()
    expect([first.state.started, second.state.started]).toEqual([true, false])

    first.finish()
    await first.done
    await flush()
    second.finish()
    await second.done
  })

  it("still runs an operation larger than the whole budget", async () => {
    await expect(
      withRenderSlot(MAX_ACTIVE_PIXELS * 2, async () => "ok")
    ).resolves.toBe("ok")
  })
})
