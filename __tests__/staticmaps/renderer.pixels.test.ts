import sharp from "sharp"
import Image from "../../src/staticmaps/image"
import StaticMaps from "../../src/staticmaps/staticmaps"
import { IconMarker, Polyline } from "../../src/staticmaps/features"
import {
  drawLayer,
  drawMarkers,
  lineToSVG,
  loadMarkers,
} from "../../src/staticmaps/renderer"
import { safeFetch } from "../../src/utils/safeFetch"
import logger from "../../src/utils/logger"

jest.mock("../../src/utils/logger")
jest.mock("../../src/utils/safeFetch", () => ({ safeFetch: jest.fn() }))

const RED = [255, 0, 0, 255]
const BLUE = [0, 0, 255, 255]
const EMPTY = [0, 0, 0, 0]

const png = (width: number, height: number, background: string) =>
  sharp({ create: { width, height, channels: 4, background } })
    .png()
    .toBuffer()

const pixel = async (image: Buffer, left: number, top: number) => [
  ...(await sharp(image)
    .extract({ left, top, width: 1, height: 1 })
    .ensureAlpha()
    .raw()
    .toBuffer()),
]

const marker = (options: Record<string, any>): any =>
  new IconMarker({ coord: [0, 0], width: 10, height: 10, ...options } as any)

const serveImage = (body: Buffer) =>
  (safeFetch as jest.Mock).mockImplementation(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "image/png" },
    arrayBuffer: async () => new Uint8Array(body).buffer,
  }))

const identity = (n: number) => n

beforeEach(() => jest.clearAllMocks())

describe("markers", () => {
  it("draws later markers on top of earlier ones", async () => {
    const markers = await Promise.all(
      ["red", "blue"].map(async (color) => {
        const m = marker({})
        m.set(await png(10, 10, color))
        return m
      })
    )

    const map = await drawMarkers(await png(20, 20, "white"), markers, 20, 20)

    expect(await pixel(map, 5, 5)).toEqual(BLUE)
  })

  it("keeps default pins of different colors apart", async () => {
    const markers = [
      marker({ color: "#ff0000", width: 24, height: 24 }),
      marker({ color: "#0000ff", width: 24, height: 24 }),
    ]

    await loadMarkers(markers, 1, identity, identity)

    expect(await pixel(markers[0].imgData, 12, 3)).toEqual(RED)
    expect(await pixel(markers[1].imgData, 12, 3)).toEqual(BLUE)
  })

  it.each([
    ["a string", () => "https://example.com/a.png"],
    ["an array", () => ["https://example.com/a.png"]],
  ])(
    "loads one remote image once for any color when img is %s",
    async (_, img) => {
      serveImage(await png(10, 10, "red"))
      const markers = ["#111111", "#222222", "#333333"].map((color) =>
        marker({ img: img(), color })
      )

      await loadMarkers(markers, 1, identity, identity)

      expect(safeFetch).toHaveBeenCalledTimes(1)
      expect(markers[2].imgData).toBe(markers[0].imgData)
    }
  )

  it("rejects a marker image with too many pixels", async () => {
    serveImage(await png(4097, 4096, "red"))

    await expect(
      loadMarkers(
        [marker({ img: "https://example.com/bomb.png" })],
        1,
        identity,
        identity
      )
    ).rejects.toThrow(/pixel limit/)
  })
})

describe("tiles", () => {
  const drawTiles = async (left: Buffer, right: Buffer, config = {}) => {
    const image = new Image({ width: 128, height: 64 })
    await drawLayer({
      centerX: 1,
      centerY: 0.5,
      width: 128,
      height: 64,
      tileSize: 64,
      zoom: 1,
      reverseY: false,
      xToPx: (x) => x * 64,
      yToPx: (y) => y * 64,
      tileManager: {
        getTiles: async (tiles) =>
          tiles.map((tile, i) => ({
            success: true,
            tile: { ...tile, body: i === 0 ? left : right },
          })),
      },
      image: image as any,
      config: { tileUrl: "https://example.com/{z}/{x}/{y}.png", ...config },
    })
    return image["image"]!
  }

  it.each([1, 0.99])(
    "skips a tile with too many pixels and logs it at opacity %d",
    async (opacity) => {
      const map = await drawTiles(
        await png(2049, 2048, "red"),
        await png(64, 64, "blue"),
        { opacity }
      )

      expect(await pixel(map, 32, 32)).toEqual(EMPTY)
      expect((await pixel(map, 96, 32))[2]).toBeGreaterThan(250)
      expect(logger.warn).toHaveBeenCalledWith("Skipped 1 of 2 tiles", {
        reason: expect.stringMatching(/pixel limit/),
      })
    }
  )

  it("drops a tile with too many pixels before applying opacity", async () => {
    const draw = jest.spyOn(Image.prototype, "draw")

    await drawTiles(await png(2049, 2048, "red"), await png(64, 64, "blue"), {
      opacity: 0.5,
    })

    expect(draw.mock.calls[0][0]).toHaveLength(1)
    draw.mockRestore()
  })

  it("skips a hillshade tile that is too large", async () => {
    const map = await drawTiles(
      await png(1025, 1, "red"),
      await png(64, 64, "blue"),
      { terrainEncoding: "terrarium" }
    )

    expect(await pixel(map, 32, 32)).toEqual(EMPTY)
    expect((await pixel(map, 96, 32))[3]).toBe(255)
  })

  it("crops a tile to its own cell so decoded data stays near canvas size", async () => {
    const image = new Image({ width: 512, height: 512 })

    const part = await image.prepareTileParts({
      body: await png(2048, 2048, "red"),
      box: [64, 64, 128, 128],
    })

    expect(await sharp(part.data).metadata()).toMatchObject({
      width: 64,
      height: 64,
    })
  })
})

describe("dashes", () => {
  const draw = (dash: number[], dashBudget: { remaining: number }) =>
    lineToSVG({
      line: new Polyline({
        coords: [
          [0, 0],
          [90, 0],
        ],
        strokeDasharray: dash,
        withGeodesicLine: false,
      }),
      zoom: 0,
      xToPx: (x) => x * 4000,
      yToPx: (y) => y * 4000,
      dashBudget,
    })

  it("rejects a line that would be split into too many dashes", () => {
    expect(() => draw([5, 5], { remaining: 300 })).not.toThrow()
    expect(() => draw([1, 1], { remaining: 300 })).toThrow(/Too many dashes/)
  })

  it("shares the budget between lines", () => {
    const budget = { remaining: 300 }
    draw([5, 5], budget)
    expect(() => draw([5, 5], budget)).toThrow(/Too many dashes/)
  })

  it("rejects dashes on a line with invalid coordinates", () => {
    expect(() =>
      lineToSVG({
        line: new Polyline({
          coords: [
            [0, 0],
            [NaN, 0],
          ],
          strokeDasharray: [5, 5],
          withGeodesicLine: false,
        }),
        zoom: 0,
        xToPx: identity,
        yToPx: identity,
        dashBudget: { remaining: 300 },
      })
    ).toThrow(/Too many dashes/)
  })

  it("applies the limit to a rendered map", async () => {
    const map = new StaticMaps({ width: 100, height: 100 })
    jest
      .spyOn(map, "drawLayer")
      .mockImplementation(async () => map.image.draw([]))
    map.addLine(
      new Polyline({
        coords: [
          [0, 0],
          [90, 0],
        ],
        strokeDasharray: [0.0001, 0.0001],
      })
    )

    await expect(map.render([0, 0], 1)).rejects.toThrow(/Too many dashes/)
  })

  it("treats an all-zero pattern as a solid line", () => {
    expect(() => draw([0, 0], { remaining: 0 })).not.toThrow()
  })
})
