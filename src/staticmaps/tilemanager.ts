// SPDX-License-Identifier: AGPL-3.0-or-later AND MIT
// Copyright (C) 2024-2026 Max Dietrich
// Based on staticmaps by Stephan Georg (MIT, see ./LICENSE),
// converted to TypeScript and modified.

// TileManager.ts
import { getCachedTile, setCachedTile } from "../utils/cache"
import { workOnQueue } from "./utils"
import { safeFetch } from "../utils/safeFetch"
import logger from "../utils/logger"
import { TileServerOptions } from "../types/types"
import { ValidationError } from "../utils/errors"

const MAX_TILE_BYTES = 4 * 1024 * 1024
const MAX_TILE_BYTES_PER_REQUEST = 256 * 1024 * 1024

/**
 * Class to configure tile server URLs and subdomains.
 */
export class TileServerConfig {
  /** The URL template for the tile server */
  public readonly tileUrl: string
  /** List of subdomains for the tile server */
  public readonly tileSubdomains: string[]
  public readonly opacity: number
  public readonly terrainEncoding?: "terrarium"

  /**
   * Create a TileServerConfig instance.
   * @param {TileServerOptions} options - Configuration options for the tile server.
   */
  constructor(private options: TileServerOptions) {
    this.tileUrl =
      options.tileUrl ?? "https://tile.openstreetmap.org/{z}/{x}/{y}.png"
    this.tileSubdomains = options.tileSubdomains ?? options.subdomains ?? []
    const opacity = parseFloat(String(options.opacity))
    this.opacity = Number.isFinite(opacity)
      ? Math.max(0, Math.min(1, opacity))
      : 1
    this.terrainEncoding = options.terrainEncoding
  }
}

// TileManager class handles fetching tiles with caching, concurrency, and support checks
export class TileManager {
  tileLayers: TileServerConfig[]
  tileRequestTimeout?: number
  tileRequestHeader?: any
  tileRequestLimit: number
  reverseY: boolean
  private bytesFetched = 0

  constructor(options: {
    tileLayers: TileServerConfig[]
    tileRequestTimeout?: number
    tileRequestHeader?: any
    tileRequestLimit?: number
    reverseY?: boolean
  }) {
    this.tileLayers = options.tileLayers
    this.tileRequestTimeout = options.tileRequestTimeout
    this.tileRequestHeader = options.tileRequestHeader
    this.tileRequestLimit = options.tileRequestLimit || 2
    this.reverseY = options.reverseY || false
  }

  /**
   * Fetches a single tile image from a given URL.
   *
   * @param {TileData} data - The tile data containing the URL and other information.
   * @returns {Promise<TileFetchResult>}
   */
  async getTile(data: any) {
    const cacheKey = `GET:${data.url}`

    const cached = getCachedTile(cacheKey)
    if (cached) {
      return {
        success: true,
        tile: {
          url: data.url,
          box: data.box,
          body: cached,
        },
      }
    }

    if (this.bytesFetched >= MAX_TILE_BYTES_PER_REQUEST) {
      throw new ValidationError(
        `Tiles exceed ${MAX_TILE_BYTES_PER_REQUEST / 1024 / 1024} MB in total`
      )
    }

    const headers = { ...this.tileRequestHeader }
    if (process.env.TILE_USER_AGENT && !headers["User-Agent"]) {
      headers["User-Agent"] = process.env.TILE_USER_AGENT
    }

    const controller = new AbortController()
    const timeout = Math.min(this.tileRequestTimeout ?? 10_000, 30_000)
    const timeoutId = setTimeout(() => controller.abort(), timeout)

    try {
      const res = await safeFetch(data.url, {
        headers,
        signal: controller.signal,
        maxBytes: MAX_TILE_BYTES,
        onBytes: (count) => (this.bytesFetched += count),
      })

      if (res.status >= 300 && res.status < 400) {
        throw new Error(
          `Tile server returned redirect (${res.status}), blocked for security`
        )
      }
      if (!res.ok) {
        throw new Error(`Failed to fetch tile: ${res.statusText}`)
      }

      logger.debug(`Fetched tile: ${data.url}`)

      const contentType = res.headers.get("content-type")
      if (!contentType || !contentType.startsWith("image/")) {
        throw new Error("Tiles server response with wrong data")
      }

      const arrayBuffer = await res.arrayBuffer()
      const body = Buffer.from(arrayBuffer)

      setCachedTile(cacheKey, body)

      return {
        success: true,
        tile: {
          url: data.url,
          box: data.box,
          body,
        },
      }
    } catch (error: any) {
      return {
        success: false,
        error: error.message || error,
      }
    } finally {
      clearTimeout(timeoutId)
    }
  }

  /**
   *  Fetching tiles and limit concurrent connections
   */
  async getTiles(baseLayers: Object[]) {
    const limit = Math.max(1, Math.floor(Number(this.tileRequestLimit)) || 1)

    // Limit concurrent connections to tiles server
    // https://operations.osmfoundation.org/policies/tiles/#technical-usage-requirements
    if (Number(limit)) {
      const aQueue = []
      const tiles: string[] = []
      for (let i = 0, j = baseLayers.length; i < j; i += limit) {
        const chunks = baseLayers.slice(i, i + limit)
        const sQueue: any = []
        aQueue.push(async () => {
          chunks.forEach((r) => {
            sQueue.push(
              (async () => {
                const tile: any = await this.getTile(r)
                tiles.push(tile)
              })()
            )
          })
          await Promise.all(sQueue)
        })
      }
      await workOnQueue(aQueue)
      return tiles
    }

    // Do not limit concurrent connections at all
    const tilePromises: any[] = []
    baseLayers.forEach((r) => {
      tilePromises.push(this.getTile(r))
    })
    return Promise.all(tilePromises)
  }
}
