import { getMapParams } from "../../src/generate/generateParams"

jest.mock("../../src/utils/logger")

const coords = (n: number) => Array.from({ length: n }, () => [1, 1])
const parse = (params: Record<string, any>) =>
  getMapParams({ center: "1,1", ...params }).options as any

describe("marker limits", () => {
  it("counts every coordinate, not every marker group", () => {
    expect(() => parse({ markers: [{ coords: coords(1000) }] })).not.toThrow()
    expect(() => parse({ markers: [{ coords: coords(1001) }] })).toThrow(
      /Too many features/
    )
  })

  it("does not count polyline vertices as features", () => {
    expect(() => parse({ polyline: [{ coords: coords(5000) }] })).not.toThrow()
  })

  it.each([
    ["width:9000"],
    ["height:9000"],
    ["drawWidth:9000"],
    ["drawHeight:1e9"],
    ["width:0"],
  ])("rejects out-of-range %s", (style) => {
    expect(() => parse({ markers: `${style}|1,1` })).toThrow(/Invalid marker/)
  })

  it("limits the area of all markers together", () => {
    const marker = { width: 500, height: 500 }
    expect(() =>
      parse({ markers: [{ ...marker, coords: coords(100) }] })
    ).not.toThrow()
    expect(() =>
      parse({ markers: [{ ...marker, coords: coords(101) }] })
    ).toThrow(/Markers cover/)
  })

  it("accounts for the other side growing when only one draw side is set", () => {
    expect(() => parse({ markers: "drawWidth:8000|1,1" })).toThrow(
      /Markers cover/
    )
  })

  it("limits different remote images but not reuse of one image", () => {
    const markers = (n: number, distinct: boolean) =>
      Array.from({ length: n }, (_, i) => ({
        img: `https://example.com/${distinct ? i : 0}.png`,
        coords: coords(1),
      }))
    expect(() => parse({ markers: markers(50, true) })).not.toThrow()
    expect(() => parse({ markers: markers(51, true) })).toThrow(
      /Too many different marker images/
    )
    expect(() => parse({ markers: markers(500, false) })).not.toThrow()
  })
})

describe("border and text limits", () => {
  it.each([
    ["width:513"],
    [{ width: 1e9 }],
    [{ width: -1 }],
    [{ width: "abc" }],
  ])("rejects border %j", (border) => {
    expect(() => parse({ border })).toThrow(/Invalid border width/)
  })

  it("accepts an ordinary border given as a numeric string", () => {
    expect(parse({ border: { width: "40" } }).border.width).toBe(40)
  })

  it.each([null, ""])("falls back to the defaults for %j", (empty) => {
    expect(parse({ border: { width: empty } }).border.width).toBeUndefined()
    expect(() =>
      parse({ text: [{ coords: coords(1), size: empty }] })
    ).not.toThrow()
  })

  it.each(["width:0", { width: 0 }])(
    "keeps a border width of 0 for %j",
    (border) => {
      expect(parse({ border }).border.width).toBe(0)
    }
  )

  it("rejects oversized text but accepts a px suffix", () => {
    const text = (size: any) => [{ coords: coords(1), size }]
    expect(() => parse({ text: text(1001) })).toThrow(/Invalid text size/)
    expect(() => parse({ text: text("20px") })).not.toThrow()
  })
})

describe("tileLayers", () => {
  it("does not let callers switch on internal layer options", () => {
    const { tileLayers } = parse({
      tileLayers: [
        {
          tileUrl: "https://example.com/{z}/{x}/{y}.png",
          opacity: 0.5,
          terrainEncoding: "terrarium",
        },
      ],
    })
    expect(tileLayers).toEqual([
      { tileUrl: "https://example.com/{z}/{x}/{y}.png", opacity: 0.5 },
    ])
  })
})
