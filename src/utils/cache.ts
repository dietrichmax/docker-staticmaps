import { createHash } from "crypto"
import { MapRequest } from "src/types/types"
import logger from "./logger"

/**
 * Time-to-live (TTL) for cached tiles, in seconds.
 * Reads from environment variable TILE_CACHE_TTL.
 * Defaults to 3600 seconds (1 hour) if not set or invalid.
 */
const tileCacheTTL = parseInt(process.env.TILE_CACHE_TTL ?? "", 10) || 3600

const tileCacheMaxKeys = 500
const tileCacheMaxBytes = 128 * 1024 * 1024

class TileCache {
  private readonly store = new Map<string, { data: Buffer; expires: number }>()
  private bytes = 0

  constructor(
    private readonly ttlSeconds: number,
    private readonly maxKeys: number,
    private readonly maxBytes: number
  ) {}

  get(key: string): Buffer | undefined {
    const entry = this.store.get(key)
    if (!entry) return undefined

    if (entry.expires <= Date.now()) {
      this.delete(key)
      return undefined
    }

    return entry.data
  }

  set(key: string, data: Buffer): void {
    this.delete(key)
    if (data.length > this.maxBytes) return
    if (this.isFull(data.length)) this.evict(data.length)

    this.bytes += data.length
    this.store.set(key, { data, expires: Date.now() + this.ttlSeconds * 1000 })
  }

  flushAll(): void {
    this.store.clear()
    this.bytes = 0
  }

  private delete(key: string): void {
    this.bytes -= this.store.get(key)?.data.length ?? 0
    this.store.delete(key)
  }

  private isFull(incoming: number): boolean {
    return (
      this.store.size >= this.maxKeys || this.bytes + incoming > this.maxBytes
    )
  }

  private evict(incoming: number): void {
    const now = Date.now()
    for (const [key, entry] of this.store) {
      if (entry.expires <= now) this.delete(key)
    }

    for (const key of this.store.keys()) {
      if (!this.isFull(incoming)) break
      this.delete(key)
    }
  }
}

/**
 * In-memory cache instance for storing tile buffers.
 */
const tileCache = new TileCache(
  tileCacheTTL,
  tileCacheMaxKeys,
  tileCacheMaxBytes
)

/**
 * Retrieves a cached tile buffer by its cache key.
 * If caching is disabled or the key is not found, returns `undefined`.
 *
 * @param {string} key - The cache key to retrieve the tile data for.
 * @returns {Buffer | undefined} The cached tile data buffer, or `undefined` if not found or caching is disabled.
 */
export function getCachedTile(key: string): Buffer | undefined {
  // Check if cache should be disabled via env
  const disableCache = process.env.DISABLE_TILE_CACHE === "true"
  if (disableCache) {
    return undefined
  }

  const data = tileCache.get(key)
  logger.debug(data ? `Cache hit for ${key}` : `Cache miss for ${key}`)
  return data
}

/**
 * Stores a tile data buffer in the cache using the specified cache key.
 * If caching is disabled via the DISABLE_TILE_CACHE environment variable,
 * this function performs no operation.
 *
 * @param {string} key - The unique cache key to associate with the tile data.
 * @param {Buffer} data - The tile data buffer to be cached.
 * @returns {void}
 */
export function setCachedTile(key: string, data: Buffer): void {
  // Check if cache should be disabled via env
  const disableCache = process.env.DISABLE_TILE_CACHE === "true"
  if (disableCache) {
    return
  }

  tileCache.set(key, data)
  logger.debug(`Cached tile for ${key}`)
}

/**
 * Generates a unique cache key string based on the HTTP request method, path, and query parameters.
 * If caching is disabled (via the DISABLE_TILE_CACHE environment variable), returns a special
 * development mode key without query parameters.
 *
 * The query parameters are normalized by:
 * - Sorting keys alphabetically to ensure consistent ordering
 * - Serializing as JSON, so nested objects in POST bodies stay distinct
 *
 * @param {MapRequest} req - The incoming map request object containing method, path, and query parameters.
 * @returns {string} A string that uniquely identifies the request for caching purposes.
 */
export function createCacheKeyFromRequest(req: MapRequest): string {
  // Check if cache should be disabled via env
  const disableCache = process.env.DISABLE_TILE_CACHE === "true"
  if (disableCache) {
    const devKey = `DEV:${req.method}:${req.path}`
    logger.debug(`Cache disabled in dev mode. Returning key: ${devKey}`)
    return devKey
  }

  const params = (req.method === "GET" ? req.query : req.body) ?? {}
  const queryParams = JSON.stringify(
    Object.entries(params).sort(([a], [b]) => a.localeCompare(b))
  )

  // Use hash for large parameter sets to avoid URL length issues
  const paramHash = createHash("sha256").update(queryParams).digest("hex")
  const cacheKey = `${req.method}:${req.path}:${paramHash}`

  logger.debug(`Generated cache key: ${cacheKey}`)
  return cacheKey
}

/**
 * Internal cache instance used for storing tile buffers.
 * Exported for testing purposes only.
 *
 * @internal
 */
export const _tileCache = tileCache
