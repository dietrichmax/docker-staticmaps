// __tests__/handleMapRequest.test.ts

import { handleMapRequest } from "../../src/controllers/staticmaps.controller"
import { ServerBusyError } from "../../src/utils/renderSlots"
import {
  parseCoordinates,
  isEncodedPolyline,
} from "../../src/generate/generateParams"
import * as mapService from "../../src/generate/generateMap"
import { Request, Response } from "express"
import StaticMaps from "../../src/staticmaps/staticmaps"
import * as cache from "../../src/utils/cache"
import logger from "../../src/utils/logger"

jest.mock("../../src/staticmaps/staticmaps")
jest.mock("../../src/utils/cache")
jest.mock("../../src/utils/logger")

describe("handleMapRequest", () => {
  let req: Partial<Request>
  let res: Partial<Response>

  beforeEach(() => {
    req = { method: "GET", query: {}, originalUrl: "/api/staticmaps" }
    res = {
      type: jest.fn().mockReturnThis(),
      send: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      end: jest.fn(),
    }
    jest.clearAllMocks()
  })

  it("serves cached tile if available", async () => {
    jest.spyOn(cache, "getCachedTile").mockReturnValue(Buffer.from("mockImage"))
    jest.spyOn(cache, "createCacheKeyFromRequest").mockReturnValue("cache-key")

    await handleMapRequest(req as any, res as Response)

    expect(res.type).toHaveBeenCalledWith("image/png")
    expect(res.send).toHaveBeenCalledWith(Buffer.from("mockImage"))
  })

  it("serves a cached PDF as a PDF", async () => {
    jest.spyOn(cache, "getCachedTile").mockReturnValue(Buffer.from("pdf"))
    req.query = { format: "pdf" }

    await handleMapRequest(req as any, res as Response)

    expect(res.type).toHaveBeenCalledWith("application/pdf")
  })

  it.each(["jpg", "JPG", "jpeg"])(
    "serves format=%s with the registered JPEG type",
    async (format) => {
      jest.spyOn(cache, "getCachedTile").mockReturnValue(Buffer.from("jpg"))
      req.query = { format }

      await handleMapRequest(req as any, res as Response)

      expect(res.type).toHaveBeenCalledWith("image/jpeg")
    }
  )

  it.each([null, "", undefined])(
    "serves a cached map as PNG when format is %j",
    async (format) => {
      jest.spyOn(cache, "getCachedTile").mockReturnValue(Buffer.from("png"))
      req.method = "POST"
      req.body = { format }

      await handleMapRequest(req as any, res as Response)

      expect(res.type).toHaveBeenCalledWith("image/png")
    }
  )

  it("never logs the API key", async () => {
    jest.spyOn(cache, "getCachedTile").mockReturnValueOnce(Buffer.from("x"))
    req.originalUrl = "/api/staticmaps?api_key=s3cret&format=bmp"
    req.query = { api_key: "s3cret", format: "bmp", center: "1,1" }

    await handleMapRequest(req as any, res as Response)
    jest.spyOn(cache, "getCachedTile").mockReturnValue(undefined)
    await handleMapRequest(req as any, res as Response)

    const calls = Object.values(logger).flatMap(
      (fn) => (fn as jest.Mock).mock.calls
    )
    expect(calls.length).toBeGreaterThan(0)
    expect(JSON.stringify(calls)).not.toContain("s3cret")
  })

  it("answers a POST without a body with 422 instead of 500", async () => {
    jest.spyOn(cache, "getCachedTile").mockReturnValue(undefined)
    req.method = "POST"
    req.body = undefined

    await handleMapRequest(req as any, res as Response)

    expect(res.status).toHaveBeenCalledWith(422)
  })

  it("responds with 422 if required params are missing", async () => {
    jest.spyOn(cache, "getCachedTile").mockReturnValue(undefined)
    jest.spyOn(cache, "createCacheKeyFromRequest").mockReturnValue("cache-key")

    const query = { center: undefined }
    req.query = query

    await handleMapRequest(req as any, res as Response)

    expect(res.status).toHaveBeenCalledWith(422)
    expect(res.json).toHaveBeenCalledWith({
      error: "Missing parameters",
      missingParams: ["{center} or {coordinates}"],
    })
  })

  it("handles errors in rendering gracefully", async () => {
    jest.spyOn(cache, "getCachedTile").mockReturnValue(undefined)
    jest.spyOn(cache, "createCacheKeyFromRequest").mockReturnValue("key")
    ;(StaticMaps.prototype.render as jest.Mock).mockRejectedValue(
      new Error("render fail")
    )

    req.query = {
      center: "48.1,11.6",
      width: "400",
      height: "300",
    }

    await handleMapRequest(req as any, res as Response)

    expect(res.status).toHaveBeenCalledWith(500)
    expect(res.json).toHaveBeenCalledWith({ error: "Internal Server Error" })
  })

  it("answers 503 when too many maps are waiting", async () => {
    jest.spyOn(cache, "getCachedTile").mockReturnValue(undefined)
    const generate = jest
      .spyOn(mapService, "generateMap")
      .mockRejectedValue(new ServerBusyError())
    req.query = { center: "48.1,11.6" }

    await handleMapRequest(req as any, res as Response)
    generate.mockRestore()

    expect(res.status).toHaveBeenCalledWith(503)
  })

  it("stops rendering for a client that has disconnected", async () => {
    jest.spyOn(cache, "getCachedTile").mockReturnValue(undefined)
    const generate = jest
      .spyOn(mapService, "generateMap")
      .mockImplementation(async (options) => {
        ;(res as any).destroyed = true
        expect(options.isCancelled!()).toBe(true)
        throw new Error("Client disconnected")
      })
    req.query = { center: "48.1,11.6" }

    await handleMapRequest(req as any, res as Response)
    generate.mockRestore()

    expect(res.status).not.toHaveBeenCalled()
  })

  it("renders and responds with image when parameters are valid", async () => {
    jest.spyOn(cache, "getCachedTile").mockReturnValue(undefined)
    jest.spyOn(cache, "createCacheKeyFromRequest").mockReturnValue("cache-key")
    const setCacheSpy = jest.spyOn(cache, "setCachedTile").mockImplementation()

    const fakeImage = Buffer.from("image-bytes")
    jest.spyOn(mapService, "generateMap").mockResolvedValue({
      buffer: fakeImage,
      renderTime: 123, // some mock render time number
    })

    req.query = {
      center: "48.1,11.6",
      width: "400",
      height: "300",
      format: "png",
    }

    await handleMapRequest(req as any, res as Response)

    expect(mapService.generateMap).toHaveBeenCalled()
    expect(setCacheSpy).toHaveBeenCalledWith("cache-key", fakeImage)

    expect(res.set).toHaveBeenCalledWith({
      "Content-Type": "image/png",
      "Content-Length": fakeImage.length.toString(),
    })
    expect(res.end).toHaveBeenCalledWith(fakeImage)
  })

  it("parses parameters from body if method is POST", async () => {
    jest.spyOn(cache, "getCachedTile").mockReturnValue(undefined)
    jest.spyOn(cache, "createCacheKeyFromRequest").mockReturnValue("cache-key")
    const setCacheSpy = jest.spyOn(cache, "setCachedTile").mockImplementation()

    const fakeImage = Buffer.from("image-bytes")

    jest.spyOn(mapService, "generateMap").mockResolvedValue({
      buffer: fakeImage,
      renderTime: 123, // some mock render time number
    })

    req.method = "POST"
    req.body = {
      center: "48.1,11.6",
      width: "400",
      height: "300",
      format: "png",
    }

    await handleMapRequest(req as any, res as Response)

    expect(mapService.generateMap).toHaveBeenCalled()
    expect(setCacheSpy).toHaveBeenCalledWith("cache-key", fakeImage)
    expect(res.set).toHaveBeenCalledWith({
      "Content-Type": "image/png",
      "Content-Length": fakeImage.length.toString(),
    })
    expect(res.end).toHaveBeenCalledWith(fakeImage)
  })
})

describe("isEncodedPolyline", () => {
  it("detects encoded polylines", () => {
    expect(isEncodedPolyline(["_p~iF~ps|U_ulLnnqC_mqNvxq`@"])).toBe(true)
  })

  it("returns false for lat/lon strings", () => {
    expect(isEncodedPolyline(["48.1,11.6"])).toBe(false)
  })
})

describe("parseCoordinates", () => {
  it("parses encoded polyline", () => {
    const coords = parseCoordinates(["_p~iF~ps|U_ulLnnqC_mqNvxq`@"])
    expect(coords[0]).toHaveLength(2)
  })

  it("keeps a leading brace that is part of the encoded polyline", () => {
    const coords = parseCoordinates(["{p_lC{_qzL??xEdWhDjAnDrA"])
    expect(coords[0][0]).toBeCloseTo(72.67342, 5)
    expect(coords[0][1]).toBeCloseTo(23.1043, 5)
  })

  it("parses lat,lon strings", () => {
    const coords = parseCoordinates(["48.1,11.6"])
    expect(coords).toEqual([[11.6, 48.1]])
  })

  it("parses coordinate objects", () => {
    const coords = parseCoordinates([{ lat: 48.1, lon: 11.6 }])
    expect(coords).toEqual([[11.6, 48.1]])
  })
})
