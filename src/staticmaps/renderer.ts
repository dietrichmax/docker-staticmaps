// SPDX-License-Identifier: AGPL-3.0-or-later AND MIT
// Copyright (C) 2024-2026 Max Dietrich
// Based on staticmaps by Stephan Georg (MIT, see ./LICENSE),
// converted to TypeScript and modified.

import { Coordinate } from "../types/types"
import {
  lonToX,
  latToY,
  chaikinSmooth,
  douglasPeucker,
  meterToPixel,
  chunk,
  tileXYToQuadKey,
} from "./utils"
import { Text, Polyline, Circle, IconMarker } from "./features"
import sharp from "sharp"
import type { FitEnum, OverlayOptions, ResizeOptions } from "sharp"
import { isSafeOutboundUrl, escapeXml } from "../utils/security"
import { safeFetch, type SafeResponse } from "../utils/safeFetch"
import { terrariumToHillshade } from "./hillshade"
import { MAX_TILE_PIXELS } from "./image"
import logger from "../utils/logger"
import { ValidationError } from "../utils/errors"

/** Per layer. The largest canvas the pixel budget allows needs 441 at 256px. */
const MAX_TILES_PER_LAYER = 1024

/**
 * Across all layers of one request. Without it, N layers multiply the outbound
 * fetch count (10 custom layers + hillshade = up to 11x), turning one request
 * into a tile-server amplifier. Sized to cover a maxed base layer plus one
 * overlay (e.g. hillshade).
 */
export const MAX_TILES_PER_REQUEST = 2048

/** Dashes and gaps of all lines in one request. 200,000 visible ones need about 350 MB. */
export const MAX_DASHES_PER_REQUEST = 100_000

const MAX_MARKER_INPUT_PIXELS = 4096 * 4096

/**
 * Draws a map tile layer by loading and rendering tiles based on the given viewport and configuration.
 *
 * @param {Object} params - Parameters object.
 * @param {number} params.centerX - Center tile X coordinate.
 * @param {number} params.centerY - Center tile Y coordinate.
 * @param {number} params.width - Viewport width in pixels.
 * @param {number} params.height - Viewport height in pixels.
 * @param {number} params.tileSize - Tile size in pixels.
 * @param {number} params.zoom - Current zoom level.
 * @param {boolean} params.reverseY - Whether Y tile numbering is reversed (TMS vs XYZ).
 * @param {(x: number) => number} params.xToPx - Function converting tile X coordinate to pixel X position.
 * @param {(y: number) => number} params.yToPx - Function converting tile Y coordinate to pixel Y position.
 * @param {Object} params.tileManager - Tile manager instance with async getTiles method.
 * @param {(tiles: Array<Object>) => Promise<Array<Object>>} params.tileManager.getTiles - Function to load tiles by URL and bounding box.
 * @param {Object} params.image - Image rendering object with async draw method.
 * @param {(tiles: Array<Object>) => Promise<Array<Object>>} params.image.draw - Function to render tiles on the image.
 * @param {Object} params.config - Tile layer configuration.
 * @param {string} params.config.tileUrl - URL template string for tiles, supporting {z}, {x}, {y}, {s}, or {quadkey} placeholders.
 * @param {string[]} [params.config.tileSubdomains] - Optional list of subdomains for tile URL substitution.
 *
 * @returns {Promise<Array<Object>>} Promise resolving to an array of drawn tile objects.
 *
 * @throws Will throw if tileUrl is missing or tile loading/rendering fails.
 */
export async function drawLayer({
  centerX,
  centerY,
  width,
  height,
  tileSize,
  zoom,
  reverseY,
  xToPx,
  yToPx,
  tileManager,
  image,
  config,
  tileBudget,
}: {
  centerX: number
  centerY: number
  width: number
  height: number
  tileSize: number
  zoom: number
  reverseY: boolean
  xToPx: (x: number) => number
  yToPx: (y: number) => number
  tileManager: { getTiles: (tiles: any[]) => Promise<any[]> }
  image: { draw: (tiles: any[]) => Promise<any[]> }
  config: {
    tileUrl: string
    tileSubdomains?: string[]
    opacity?: number
    terrainEncoding?: "terrarium"
  }
  tileBudget?: { remaining: number }
}): Promise<any[]> {
  if (!config?.tileUrl) return image.draw([])

  const maxTile = 1 << zoom
  const halfWidthTiles = width / (2 * tileSize)
  const halfHeightTiles = height / (2 * tileSize)

  const xMin = Math.floor(centerX - halfWidthTiles)
  const yMin = Math.floor(centerY - halfHeightTiles)
  const xMax = Math.ceil(centerX + halfWidthTiles)
  const yMax = Math.ceil(centerY + halfHeightTiles)

  const tileCount = (xMax - xMin) * (yMax - yMin)
  if (tileCount > MAX_TILES_PER_LAYER) {
    throw new ValidationError(
      `Tile grid too large: ${tileCount} tiles exceeds limit of ${MAX_TILES_PER_LAYER}`
    )
  }

  if (tileBudget) {
    if (tileCount > tileBudget.remaining) {
      throw new ValidationError(
        `Tile budget exceeded: request needs more than ${MAX_TILES_PER_REQUEST} tiles across all layers`
      )
    }
    tileBudget.remaining -= tileCount
  }

  const subdomains = config.tileSubdomains ?? []

  // Pre-generate a random index function for subdomains to reduce calls to Math.random()
  const getRandomSubdomain = () =>
    subdomains.length > 0
      ? subdomains[Math.floor(Math.random() * subdomains.length)]
      : undefined

  const tilesToLoad: { url: string; box: number[] }[] = []

  for (let x = xMin; x < xMax; x++) {
    for (let y = yMin; y < yMax; y++) {
      // Wrap tiles according to zoom level limits
      const tileX = ((x % maxTile) + maxTile) % maxTile
      let tileY = ((y % maxTile) + maxTile) % maxTile
      if (reverseY) tileY = maxTile - tileY - 1

      // Generate tile URL
      let tileUrl: string
      if (config.tileUrl.includes("{quadkey}")) {
        tileUrl = config.tileUrl.replace(
          "{quadkey}",
          tileXYToQuadKey(tileX, tileY, zoom)
        )
      } else {
        tileUrl = config.tileUrl
          .replace("{z}", zoom.toString())
          .replace("{x}", tileX.toString())
          .replace("{y}", tileY.toString())
      }

      // Replace subdomain token if applicable
      if (subdomains.length > 0) {
        const subdomain = getRandomSubdomain()
        if (subdomain) tileUrl = tileUrl.replace("{s}", subdomain)
      }

      tilesToLoad.push({
        url: tileUrl,
        box: [xToPx(x), yToPx(y), xToPx(x + 1), yToPx(y + 1)],
      })
    }
  }

  const loadedTiles = await tileManager.getTiles(tilesToLoad)
  const validTiles = loadedTiles
    .filter((tile: any) => tile.success)
    .map((t: any) => t.tile)

  const skipped = loadedTiles
    .filter((tile: any) => !tile.success)
    .map((tile: any) => tile.error)
  const drawable: any[] = []
  const opacity = config.opacity ?? 1

  for (const tile of validTiles) {
    try {
      if (config.terrainEncoding === "terrarium") {
        tile.body = await terrariumToHillshade(tile.body, zoom)
        tile.blend = "multiply"
      } else if (opacity < 1) {
        tile.body = await sharp(tile.body, {
          limitInputPixels: MAX_TILE_PIXELS,
        })
          .removeAlpha()
          .ensureAlpha(opacity)
          .png()
          .toBuffer()
      }
      drawable.push(tile)
    } catch (error) {
      skipped.push((error as Error).message)
    }
  }

  if (skipped.length) {
    logger.warn(`Skipped ${skipped.length} of ${tilesToLoad.length} tiles`, {
      reason: skipped[0],
    })
  }

  return image.draw(drawable)
}

/**
 * Draws multiple SVG features onto an existing image buffer by compositing SVG overlays.
 *
 * @param {Buffer} imageBuffer - The base image buffer to draw on.
 * @param {Array} features - Array of feature objects to render as SVG.
 * @param {(feature: any) => string} svgFunction - Function that takes a feature and returns its SVG markup string.
 * @returns {Promise<Buffer>} A Promise resolving to a new image buffer with the SVG features composited.
 *
 * @throws Will reject if image metadata cannot be retrieved or compositing fails.
 */
export async function drawSVG(
  imageBuffer: Buffer,
  features: any[],
  svgFunction: (feature: any) => string
): Promise<Buffer> {
  if (features.length === 0) return imageBuffer
  const RENDER_CHUNK_SIZE = 1000

  const baseImage = sharp(imageBuffer)
  const { width, height } = await baseImage.metadata()

  // Generate SVG buffers for chunks of features to avoid huge SVGs
  const chunks = []
  for (let i = 0; i < features.length; i += RENDER_CHUNK_SIZE) {
    const chunkFeatures = features.slice(i, i + RENDER_CHUNK_SIZE)
    const svgContent = chunkFeatures.map(svgFunction).join("\n")
    const svg = `<svg width="${width}px" height="${height}px" version="1.1" xmlns="http://www.w3.org/2000/svg">${svgContent}</svg>`
    chunks.push({ input: Buffer.from(svg), top: 0, left: 0 })
  }

  return baseImage.composite(chunks).toBuffer()
}

/**
 * Converts a line or polygon feature into an SVG `<path>` element string.
 *
 * @param {Object} params - Parameters object.
 * @param {Polyline} params.line - The line or polygon feature with coordinates and style properties.
 * @param {number} params.zoom - Current map zoom level for coordinate projection.
 * @param {(x: number) => number} params.xToPx - Function converting projected X coordinate to pixel value.
 * @param {(y: number) => number} params.yToPx - Function converting projected Y coordinate to pixel value.
 * @param {{ remaining: number }} [params.dashBudget] - Dashes left for this request, shared by all lines.
 * @returns {string} SVG markup string representing the line or polygon.
 *
 * @throws Will return an empty string if the feature's coordinates are missing or contain fewer than two points.
 */
export function lineToSVG({
  line,
  zoom,
  xToPx,
  yToPx,
  dashBudget,
}: {
  line: Polyline
  zoom: number
  xToPx: (x: number) => number
  yToPx: (y: number) => number
  dashBudget?: { remaining: number }
}): string {
  if (!line.coords || line.coords.length < 2) return ""

  // Project coordinates to pixels
  const pixels = line.coords.map(([lon, lat]: Coordinate): Coordinate => [
    xToPx(lonToX(lon, zoom)),
    yToPx(latToY(lat, zoom)),
  ])

  // Smooth or use original points depending on type
  const points =
    line.type === "polygon"
      ? pixels
      : pixels.length === 2
        ? chaikinSmooth(douglasPeucker(pixels, 2), 2)
        : pixels

  const d =
    `M${points[0][0]},${points[0][1]} ` +
    points
      .slice(1)
      .map(([x, y]) => `L${x},${y}`)
      .join(" ") +
    (line.type === "polygon" ? " Z" : "")

  const dashes = line.strokeDasharray ?? []
  const dashArray =
    dashes.length > 0 ? `stroke-dasharray="${dashes.join(",")}"` : ""

  const patternLength = dashes.reduce((sum, dash) => sum + dash, 0)
  if (dashBudget && patternLength > 0) {
    let length = 0
    for (let i = 1; i < points.length; i++) {
      length += Math.hypot(
        points[i][0] - points[i - 1][0],
        points[i][1] - points[i - 1][1]
      )
    }
    dashBudget.remaining -= (length / patternLength) * dashes.length
    if (!(dashBudget.remaining >= 0)) {
      throw new ValidationError(
        `Too many dashes: strokeDasharray may produce at most ${MAX_DASHES_PER_REQUEST} dashes and gaps per request. Use longer dashes or a lower zoom.`
      )
    }
  }

  return `
<svg xmlns="http://www.w3.org/2000/svg">
  <path
    d="${d}"
    fill="${escapeXml(line.fill || "none")}"
    stroke="${escapeXml(line.color)}"
    stroke-width="${line.width}"
    stroke-linejoin="round"
    stroke-linecap="round"
    shape-rendering="geometricPrecision"
    ${dashArray}
  />
</svg>`
}

/**
 * Renders a Text feature as an SVG `<text>` element.
 *
 * @param {Object} params - Parameters object.
 * @param {Text} params.text - Text feature containing coordinates, content, and styling options.
 * @param {number} params.zoom - Current map zoom level.
 * @param {(x: number) => number} params.xToPx - Function converting projected longitude to pixel X coordinate.
 * @param {(y: number) => number} params.yToPx - Function converting projected latitude to pixel Y coordinate.
 * @returns {string} SVG markup string representing the rendered text.
 *
 * @throws {Error} Throws if text coordinates are not provided.
 */
export function textToSVG({
  text,
  zoom,
  xToPx,
  yToPx,
}: {
  text: Text
  zoom: number
  xToPx: (x: number) => number
  yToPx: (y: number) => number
}): string {
  if (!text.coord) throw new Error("No text coordinates given")

  const x = xToPx(lonToX(text.coord[0], zoom)) - (text.offset?.[0] ?? 0)
  const y = yToPx(latToY(text.coord[1], zoom)) - (text.offset?.[1] ?? 0)

  return `<text
    x="${x}" y="${y}"
    fill-rule="inherit"
    font-family="${escapeXml(text.font)}"
    font-size="${text.size}pt"
    stroke="${escapeXml(text.color)}"
    fill="${escapeXml(text.fill ?? "none")}"
    stroke-width="${text.width}"
    text-anchor="${escapeXml(text.anchor)}"
  >${escapeXml(text.text ?? "")}</text>`
}

/**
 * Renders a Circle feature as an SVG `<circle>` element.
 *
 * @param {Object} params - Parameters object.
 * @param {Circle} params.circle - Circle feature with center coordinates and radius.
 * @param {number} params.zoom - Current map zoom level, used for radius scaling and coordinate projection.
 * @param {(x: number) => number} params.xToPx - Function converting projected longitude to pixel X coordinate.
 * @param {(y: number) => number} params.yToPx - Function converting projected latitude to pixel Y coordinate.
 * @returns {string} SVG markup string representing the circle.
 *
 * @throws {Error} Throws if the circle's coordinates are missing or malformed.
 */
export function circleToSVG({
  circle,
  zoom,
  xToPx,
  yToPx,
}: {
  circle: Circle
  zoom: number
  xToPx: (x: number) => number
  yToPx: (y: number) => number
}): string {
  if (!Array.isArray(circle.coord) || circle.coord.length !== 2) {
    throw new Error("Invalid circle: missing or malformed coordinates.")
  }

  const r = meterToPixel(circle.radius, zoom, circle.coord[1])
  const cx = xToPx(lonToX(circle.coord[0], zoom))
  const cy = yToPx(latToY(circle.coord[1], zoom))

  return `<circle
    cx="${cx}" cy="${cy}" r="${r}"
    fill-rule="inherit"
    stroke="${escapeXml(circle.color)}"
    fill="${escapeXml(circle.fill)}"
    stroke-width="${circle.width}"
  />`
}

/**
 * Draws markers on the given image buffer.
 *
 * @param {Buffer} baseImageBuffer - The base image buffer to draw markers on.
 * @param {IconMarker[]} markers - Array of marker objects to draw.
 * @param {number} width - Width of the base image.
 * @param {number} height - Height of the base image.
 * @returns {Promise<Buffer>} - The updated image buffer with markers composited.
 */
export async function drawMarkers(
  baseImageBuffer: Buffer,
  markers: IconMarker[],
  width: number,
  height: number
): Promise<Buffer> {
  const overlays: OverlayOptions[] = []

  for (const marker of markers) {
    if (!marker.coord) throw new Error("No marker coord")

    const top = Math.round(marker.coord[1])
    const left = Math.round(marker.coord[0])

    if (top < 0 || left < 0 || top > height || left > width) continue

    const markerInstance = sharp(marker.imgData)

    if (marker.width == null || marker.height == null) {
      const metadata = await markerInstance.metadata()
      if (Number.isFinite(metadata.width) && Number.isFinite(metadata.height)) {
        marker.setSize(metadata.width!, metadata.height!)
      } else {
        throw new Error(
          `Cannot detect image size of marker ${marker.img}. Please define manually!`
        )
      }
    }

    if (
      marker.drawWidth !== marker.width ||
      marker.drawHeight !== marker.height
    ) {
      const validFitModes = new Set<keyof FitEnum>([
        "cover",
        "contain",
        "fill",
        "inside",
        "outside",
      ])
      const fitMode: keyof FitEnum = validFitModes.has(
        marker.resizeMode as keyof FitEnum
      )
        ? (marker.resizeMode as keyof FitEnum)
        : "cover"

      const resizeData: ResizeOptions = { fit: fitMode }
      if (marker.drawWidth !== marker.width) resizeData.width = marker.drawWidth
      if (marker.drawHeight !== marker.height)
        resizeData.height = marker.drawHeight

      markerInstance.resize(resizeData)
    }

    overlays.push({ input: await markerInstance.toBuffer(), top, left })
  }

  if (overlays.length === 0) return baseImageBuffer

  return sharp(baseImageBuffer).composite(overlays).toBuffer()
}

/**
 * Loads marker icons, either fetching them from URLs or generating default SVG icons,
 * resizes them, and updates the marker objects with image data and adjusted coordinates.
 *
 * @param {Array<IconMarker>} markers - Array of marker objects to load icons for.
 * @param {number} zoom - Current zoom level for coordinate conversion.
 * @param {Function} xToPx - Function converting longitude to pixel X coordinate.
 * @param {Function} yToPx - Function converting latitude to pixel Y coordinate.
 * @returns {Promise<boolean>} Resolves to true when all markers are loaded and updated.
 */
export async function loadMarkers(
  markers: IconMarker[],
  zoom: number,
  xToPx: (lon: number) => number,
  yToPx: (lat: number) => number
): Promise<boolean> {
  if (markers.length === 0) {
    return true
  }

  type Icon = {
    file: string
    height: number
    width: number
    color: string
    data?: Buffer
  }

  const icons: Icon[] = markers.map((m) => ({
    file: m.img || "",
    height: m.height ?? 20,
    width: m.width ?? 20,
    color: m.color || "#d9534f",
  }))

  const isValidUrl = (str: string): boolean => {
    try {
      new URL(str)
      return true
    } catch {
      return false
    }
  }

  const fetchIcon = async (url: string): Promise<Buffer> => {
    if (!isSafeOutboundUrl(url)) {
      logger.warn(`Blocked private/internal marker URL: ${url}`)
      throw new Error(`Blocked private/internal marker URL`)
    }
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 10_000)
    let response: SafeResponse
    try {
      response = await safeFetch(url, {
        signal: controller.signal,
        maxBytes: 5 * 1024 * 1024,
      })
    } finally {
      clearTimeout(timeoutId)
    }
    if (response.status >= 300 && response.status < 400) {
      throw new Error(`Marker URL returned redirect, blocked for security`)
    }
    if (!response.ok) throw new Error(`Failed to fetch image from ${url}`)
    const contentType = response.headers.get("content-type")
    if (!contentType || !contentType.startsWith("image/")) {
      throw new Error(`Marker URL did not return an image: ${url}`)
    }
    return Buffer.from(await response.arrayBuffer())
  }

  const fetched = new Map<string, Promise<Buffer>>()
  const rendered = new Map<string, Promise<Buffer>>()

  const renderIcon = async (icon: Icon, remote: boolean): Promise<Buffer> => {
    if (remote) {
      let source = fetched.get(icon.file)
      if (!source) {
        source = fetchIcon(icon.file)
        fetched.set(icon.file, source)
      }
      return sharp(await source, { limitInputPixels: MAX_MARKER_INPUT_PIXELS })
        .resize(icon.width, icon.height)
        .toBuffer()
    }

    const svgString = `
          <svg xmlns="http://www.w3.org/2000/svg" width="${icon.width}" height="${icon.height}" viewBox="0 0 24 24">
            <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z" fill="${escapeXml(icon.color)}"/>
            <circle cx="12" cy="9" r="2.5" fill="white"/>
          </svg>
        `
    return sharp(Buffer.from(svgString)).toBuffer()
  }

  await Promise.all(
    icons.map(async (icon) => {
      const remote = isValidUrl(icon.file)
      const source = remote ? { url: icon.file } : { color: icon.color }
      const key = JSON.stringify([source, icon.width, icon.height])
      let data = rendered.get(key)
      if (!data) {
        data = renderIcon(icon, remote)
        rendered.set(key, data)
      }
      icon.data = await data
    })
  )

  markers.forEach((marker: any, index: number) => {
    const icon = icons[index]

    const offsetX = Number.isFinite(marker.offsetX)
      ? marker.offsetX
      : icon.width / 2
    const offsetY = Number.isFinite(marker.offsetY)
      ? marker.offsetY
      : icon.height

    marker.offset = [offsetX, offsetY]

    marker.coord = [
      xToPx(lonToX(marker.coord[0], zoom)) - marker.offset[0],
      yToPx(latToY(marker.coord[1], zoom)) - marker.offset[1],
    ]

    if (icon.data) {
      marker.set(icon.data)
    }
  })

  return true
}
