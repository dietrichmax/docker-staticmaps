// src/types.ts

import { Request } from "express"

/**
 * Coordinate as [longitude, latitude].
 */
export type Coordinate = [number, number]

export type CoordInput =
  Array<Coordinate> | Array<string> | Array<{ lat: number; lon: number }>

/**
 * Represents a basic feature or data object.
 */
export type Feature = Record<string, any>

/**
 * Input of raw map parameters.
 */
export type MapParamsInput = Record<string, any>

/**
 * Output of processed map parameters.
 */
export interface MapParamsOutput {
  missingParams: string[]
  options: MapOptions
}

/**
 * Options used to render the final map.
 */
export interface MapOptions {
  width: number // Output image width
  height: number // Output image height
  paddingX?: number // Horizontal padding
  paddingY?: number // Vertical padding
  tileSize?: number // Size of each tile (usually 256)
  zoom?: number // Zoom level
  format?: string
  tileRequestTimeout?: number // Timeout for tile requests (ms)
  tileRequestHeader?: any // Optional headers for tile requests
  tileRequestLimit?: number // Max number of tile requests
  zoomRange?: { min?: number; max?: number } // Allowed zoom range
  reverseY?: boolean // Whether to reverse Y tile Coordinate
  tileSubdomains?: string[] // Subdomains for tile fetching
  tileLayers?: TileServerConfigOptions[] // Optional array of tile layer configs
  attribution?: {
    show: boolean
    text?: string
  }
  hillshade?: boolean // Overlay a hillshade layer on top of the basemap
  isCancelled?: () => boolean // True once the client has disconnected
  tileUrl?: string // Tile URL override
  center?: Coordinate // Center Coordinate
  quality?: number
  markers?: Record<string, unknown>[]
  circle?: Record<string, unknown>[]
  polyline?: Record<string, unknown>[]
  polygon?: Record<string, unknown>[]
  text?: Record<string, unknown>[]
  border?: {
    color: string
    width: number
  }
}

/**
 * Extended Express request for map-related API calls.
 */
export interface MapRequest extends Request {
  query: { [key: string]: string | string[] | undefined }
  body: Record<string, any>
  path: string
}

/**
 * Options for rendering polylines.
 */
export interface PolylineOptions {
  coords: Coordinate[] // Line Coordinate as [lon, lat] pairs
  color?: string // Line color (default: "#000000BB")
  fill?: string // Fill color (optional)
  width?: number // Line width in pixels (default: 3)
  strokeDasharray?: number[] // Optional dash pattern for the line
  withGeodesicLine?: boolean // Whether to generate geodesic lines (default: true)
}

/**
 * Configuration options for icons (markers).
 */
export interface IconOptions {
  coord?: Coordinate // Icon anchor coordinate
  img?: string // Image source (URL or base64)
  color?: string // Icon color (default: "#d9534f")
  height?: number // Image height
  width?: number // Image width
  drawWidth?: number // Final draw width
  drawHeight?: number // Final draw height
  resizeMode?: string // Resizing mode (e.g., "cover")
  offsetX?: number // X offset from anchor
  offsetY?: number // Y offset from anchor
}

/**
 * Text annotation options for maps.
 */
export interface TextOptions {
  coord?: Coordinate // Coordinate where the text should appear
  text?: string // Text to display
  color?: string // Text color (default: "#000000BB")
  width?: number | string // Border width (default: "1px")
  fill?: string // Background fill color (default: "#000000")
  size?: number // Font size in pixels (default: 12)
  font?: string // Font family (default: "Arial")
  anchor?: "start" | "middle" | "end" // Anchor alignment (default: "start")
  offsetX?: number // Horizontal offset (default: 0)
  offsetY?: number // Vertical offset (default: 0)
}

/**
 * Output image options.
 */
export interface ImageOptions {
  width?: number // Output image width
  height?: number // Output image height
  quality?: number // JPEG/WebP quality (0–100)
  isCancelled?: () => boolean // True once the client has disconnected
}

/**
 * Possible shape types supported.
 */
export type ShapeType = "polyline" | "polygon" | "circle" | "markers" | "text"

/**
 * Tile data returned from a tile server.
 */
export interface TileData {
  body: Buffer // Raw tile image buffer
  box: number[] // Pixel position on the canvas as [left, top, right, bottom]
  blend?: string // Optional sharp blend mode applied when compositing
}

/**
 * Tile part representation within a composed image.
 */
export interface TilePart {
  success: boolean // Indicates if tile fetch succeeded
  position?: { top: number; left: number } // Tile position in final image
  data?: Buffer // Tile buffer (if success is true)
  error?: string // Why the tile was skipped
  blend?: string // Optional sharp blend mode applied when compositing
}

/**
 * Tile layer configuration options.
 */
export interface TileServerConfigOptions {
  tileUrl?: string // Tile URL template
  tileSubdomains?: string[] // Subdomains used for tile sharding
  opacity?: number // Layer opacity (0..1, default 1)
  terrainEncoding?: "terrarium" // Render this layer as hillshade from terrain-RGB
}

/**
 * Tile server options.
 */
export interface TileServerOptions {
  tileUrl?: string // Optional tile URL template (default: "https://tile.openstreetmap.org/{z}/{x}/{y}.png")
  tileSubdomains?: string[] // Optional subdomains for tile requests
  subdomains?: string[] // Optional subdomains (backward compatibility)
  opacity?: number // Layer opacity (0..1, default 1)
  terrainEncoding?: "terrarium" // Render this layer as hillshade from terrain-RGB
}

/**
 * Basemap configuration entry.
 */
export interface Basemaps {
  basemap: string // Name of the basemap
  url: string // Tile URL template
  attribution: string
}
