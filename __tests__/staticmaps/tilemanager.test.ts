import { TileManager, TileServerConfig } from "../../src/staticmaps/tilemanager"
import * as cache from "../../src/utils/cache"
import * as utils from "../../src/staticmaps/utils"
import { safeFetch } from "../../src/utils/safeFetch"
import logger from "../../src/utils/logger"

describe("TileServerConfig", () => {
  it("uses default tileUrl if none provided", () => {
    const config = new TileServerConfig({})
    expect(config.tileUrl).toBe(
      "https://tile.openstreetmap.org/{z}/{x}/{y}.png"
    )
  })

  it("uses provided tileUrl if given", () => {
    const url = "https://custom.tileserver.com/{z}/{x}/{y}.png"
    const config = new TileServerConfig({ tileUrl: url })
    expect(config.tileUrl).toBe(url)
  })

  it("uses tileSubdomains if provided", () => {
    const subdomains = ["a", "b", "c"]
    const config = new TileServerConfig({ tileSubdomains: subdomains })
    expect(config.tileSubdomains).toEqual(subdomains)
  })

  it("uses subdomains if tileSubdomains is not provided", () => {
    const subdomains = ["1", "2", "3"]
    const config = new TileServerConfig({ subdomains })
    expect(config.tileSubdomains).toEqual(subdomains)
  })

  it("defaults tileSubdomains to empty array if none provided", () => {
    const config = new TileServerConfig({})
    expect(config.tileSubdomains).toEqual([])
  })

  it("accepts numeric string opacity, because urlencoded POST bodies send every value as a string", () => {
    const config = new TileServerConfig({
      opacity: "0.5" as unknown as number,
    })
    expect(config.opacity).toBe(0.5)
  })

  it("renders non-numeric opacity fully opaque", () => {
    const config = new TileServerConfig({
      opacity: "half" as unknown as number,
    })
    expect(config.opacity).toBe(1)
  })
})

// Mock the outbound fetch used by TileManager
jest.mock("../../src/utils/safeFetch", () => ({
  safeFetch: jest.fn(),
}))

// Mock logger to avoid actual logs during tests
jest.mock("../../src/utils/logger", () => ({
  warn: jest.fn(),
  debug: jest.fn(),
}))

// Mock cache functions
jest.mock("../../src/utils/cache", () => ({
  getCachedTile: jest.fn(),
  setCachedTile: jest.fn(),
}))

// Mock workOnQueue utility
jest.mock("../../src/staticmaps/utils", () => ({
  workOnQueue: jest.fn(async (queue) => {
    for (const fn of queue) {
      await fn()
    }
  }),
}))

describe("TileManager", () => {
  const tileLayers = [new TileServerConfig({})]

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it("should set defaults correctly", () => {
    const tm = new TileManager({ tileLayers })
    expect(tm.tileRequestLimit).toBe(2)
    expect(tm.reverseY).toBe(false)
  })

  describe("getTile", () => {
    const tileData = {
      url: "https://tileserver.org/1/2/3.png",
      box: [0, 0, 1, 1],
    }

    it("returns cached tile if available", async () => {
      ;(cache.getCachedTile as jest.Mock).mockReturnValue(Buffer.from("cached"))
      const tm = new TileManager({ tileLayers })
      const result = await tm.getTile(tileData)

      expect(cache.getCachedTile).toHaveBeenCalledWith(`GET:${tileData.url}`)
      expect(result.success).toBe(true)
      expect(result.tile?.body.toString()).toBe("cached")
      expect(logger.debug).not.toHaveBeenCalled()
    })

    it("fetches tile successfully and caches it", async () => {
      const arrayBuffer = new Uint8Array([1, 2, 3]).buffer
      ;(cache.getCachedTile as jest.Mock).mockReturnValue(null)
      ;(safeFetch as jest.Mock).mockResolvedValue({
        ok: true,
        headers: { get: () => "image/png" },
        arrayBuffer: () => Promise.resolve(arrayBuffer),
      })

      const tm = new TileManager({ tileLayers })
      const result = await tm.getTile(tileData)

      expect(safeFetch).toHaveBeenCalledWith(tileData.url, expect.any(Object))
      expect(result.success).toBe(true)
      expect(result.tile?.url).toBe(tileData.url)
      expect(result.tile?.body).toBeInstanceOf(Buffer)
      expect(cache.setCachedTile).toHaveBeenCalled()
      expect(logger.debug).toHaveBeenCalledWith(`Fetched tile: ${tileData.url}`)
    })

    it("limits a single tile to 4 MB", async () => {
      ;(cache.getCachedTile as jest.Mock).mockReturnValue(null)
      await new TileManager({ tileLayers }).getTile(tileData)

      expect(safeFetch).toHaveBeenCalledWith(
        tileData.url,
        expect.objectContaining({ maxBytes: 4 * 1024 * 1024 })
      )
    })

    it("counts rejected responses toward the total byte budget", async () => {
      ;(cache.getCachedTile as jest.Mock).mockReturnValue(null)
      ;(safeFetch as jest.Mock).mockImplementation(async (_url, opts) => {
        opts.onBytes(4 * 1024 * 1024)
        throw new Error("Response too large")
      })
      const tm = new TileManager({ tileLayers })

      for (let i = 0; i < 64; i++) {
        expect((await tm.getTile(tileData)).success).toBe(false)
      }

      await expect(tm.getTile(tileData)).rejects.toThrow(/exceed 256 MB/)
      expect(safeFetch).toHaveBeenCalledTimes(64)
    })

    it("returns error if fetch response is not ok", async () => {
      ;(cache.getCachedTile as jest.Mock).mockReturnValue(null)
      ;(safeFetch as jest.Mock).mockResolvedValue({
        ok: false,
        statusText: "Not Found",
        headers: { get: () => "image/png" },
      })

      const tm = new TileManager({ tileLayers })
      const result = await tm.getTile(tileData)

      expect(result.success).toBe(false)
      expect(result.error).toMatch(/Failed to fetch tile/)
    })

    it("returns error if content-type is not image/*", async () => {
      ;(cache.getCachedTile as jest.Mock).mockReturnValue(null)
      ;(safeFetch as jest.Mock).mockResolvedValue({
        ok: true,
        headers: { get: () => "application/json" },
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
      })

      const tm = new TileManager({ tileLayers })
      const result = await tm.getTile(tileData)

      expect(result.success).toBe(false)
      expect(result.error).toMatch(/wrong data/)
    })

    it("returns error if fetch throws", async () => {
      ;(cache.getCachedTile as jest.Mock).mockReturnValue(null)
      ;(safeFetch as jest.Mock).mockRejectedValue(new Error("Network error"))

      const tm = new TileManager({ tileLayers })
      const result = await tm.getTile(tileData)

      expect(result.success).toBe(false)
      expect(result.error).toMatch(/Network error/)
    })
  })

  describe("getTiles", () => {
    const baseLayers = [
      { url: "https://tileserver.org/1/0/0.png", box: [] },
      { url: "https://tileserver.org/1/0/1.png", box: [] },
      { url: "https://tileserver.org/1/1/0.png", box: [] },
      { url: "https://tileserver.org/1/1/1.png", box: [] },
    ]

    it("respects tileRequestLimit and limits concurrency", async () => {
      const tm = new TileManager({ tileLayers, tileRequestLimit: 2 })
      jest.spyOn(tm, "getTile").mockImplementation(async (tile) => ({
        success: true,
        tile,
      }))

      const results = await tm.getTiles(baseLayers)
      expect(tm.getTile).toHaveBeenCalledTimes(baseLayers.length)
      expect(results).toHaveLength(baseLayers.length)
    })

    // Defence in depth for the parser clamp: TileManager is also constructed
    // directly, and a non-positive limit makes the chunk loop count away from
    // its exit condition forever. A regression here shows up as this test
    // hanging rather than failing, because the runaway loop is synchronous and
    // never yields to the test runner.
    it("terminates when tileRequestLimit is negative", async () => {
      const tm = new TileManager({ tileLayers, tileRequestLimit: -1 })
      jest.spyOn(tm, "getTile").mockImplementation(async (tile) => ({
        success: true,
        tile,
      }))

      const results = await tm.getTiles(baseLayers)
      expect(tm.getTile).toHaveBeenCalledTimes(baseLayers.length)
      expect(results).toHaveLength(baseLayers.length)
    })

    it("fetches all tiles without limit if limit is 0", async () => {
      const tm = new TileManager({ tileLayers, tileRequestLimit: 0 })
      jest.spyOn(tm, "getTile").mockImplementation(async (tile) => ({
        success: true,
        tile,
      }))

      const results = await tm.getTiles(baseLayers)
      expect(tm.getTile).toHaveBeenCalledTimes(baseLayers.length)
      expect(results).toHaveLength(baseLayers.length)
    })
  })
})
