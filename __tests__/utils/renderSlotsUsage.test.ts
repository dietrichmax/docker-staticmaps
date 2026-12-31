import { generateMap } from "../../src/generate/generateMap"
import Image from "../../src/staticmaps/image"
import StaticMaps from "../../src/staticmaps/staticmaps"
import { MAX_ACTIVE_PIXELS, withRenderSlot } from "../../src/utils/renderSlots"

jest.mock("../../src/utils/logger")

const size = { width: 10, height: 10 }

async function expectToWait(
  run: () => Promise<unknown>,
  work: jest.SpyInstance
) {
  let release!: () => void
  const blocker = withRenderSlot(
    MAX_ACTIVE_PIXELS,
    () => new Promise<void>((resolve) => (release = resolve))
  )
  const running = run()
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(work).not.toHaveBeenCalled()

  release()
  await blocker
  await running
  expect(work).toHaveBeenCalledTimes(1)
}

describe("render slots", () => {
  afterEach(() => jest.restoreAllMocks())

  it("are used for drawing tiles", async () => {
    const image = new Image(size)
    await expectToWait(
      () => image.draw([]),
      jest.spyOn(image as any, "drawTiles").mockResolvedValue(true)
    )
  })

  it("are used for drawing features", async () => {
    const map = new StaticMaps(size)
    jest.spyOn(map, "drawLayer").mockResolvedValue([])
    await expectToWait(
      () => map.render([0, 0], 1),
      jest.spyOn(map, "drawFeatures").mockResolvedValue()
    )
  })

  it("are used for encoding", async () => {
    const buffer = jest.fn().mockResolvedValue(Buffer.from("map"))
    jest
      .spyOn(StaticMaps.prototype, "render")
      .mockImplementation(async function (this: StaticMaps) {
        this.image = { buffer }
      })
    await expectToWait(() => generateMap(size), buffer as any)
  })
})
