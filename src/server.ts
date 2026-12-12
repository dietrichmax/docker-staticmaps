/**
 * Main Express application setup for docker-staticmaps API server.
 *
 * Responsibilities:
 * - Loads environment variables from `.env`.
 * - Configures Express app with logging, security headers, body parsing.
 * - Sets up request logging middleware with IP normalization.
 * - Redirects legacy `/staticmaps` path to `/api/staticmaps`.
 * - Secures API routes with API key authentication middleware.
 * - Serves static assets from `public` directories.
 * - Provides a health check endpoint at `/health`.
 * - Includes a global error handler to catch unhandled exceptions.
 * - Starts the HTTP server on configured port and logs environment settings.
 *
 * @module app
 */

import express, { Request, Response, NextFunction } from "express"
import dotenv from "dotenv"
import path from "path"
import { fileURLToPath } from "url"
import routes from "./routes/index"
import logger from "./utils/logger"
import { authenticateApiKey } from "./middlewares/apiKeyAuth"
import { headers } from "./middlewares/headers"
import { truncate, normalizeIp, parseTrustProxy } from "./utils/helpers"
import { redactUrl } from "./utils/security"
import AuthConfig from "./middlewares/authConfig"
import { rateLimiter } from "./utils/rateLimit"
import fs from "fs"

// Load environment variables from .env file
dotenv.config()

const app = express()

/**
 * Port to listen on, defaulting to 3000 if not specified via environment.
 * @constant {number}
 */
const PORT = Number(process.env.PORT) || 3000

// Without this, req.ip is the proxy's address and all clients share a bucket.
const trustProxy = parseTrustProxy(process.env.TRUST_PROXY)
if (trustProxy !== undefined) {
  app.set("trust proxy", trustProxy)
} else if (process.env.TRUST_PROXY?.trim()) {
  logger.warn(
    `Ignoring TRUST_PROXY="${process.env.TRUST_PROXY}": expected a hop count or a list of proxy IPs/subnets`
  )
}

/**
 * Middleware to log incoming requests, including method, URL (truncated),
 * and normalized client IP address.
 */
app.use((req: Request, _res: Response, next: NextFunction) => {
  const ip = req.ip ?? req.socket.remoteAddress ?? "unknown"
  // Strip api_key from logged URL to avoid leaking secrets
  const safeUrl = redactUrl(req.url)
  logger.info("Incoming request", {
    method: req.method,
    url: truncate(safeUrl, 500),
    ip: normalizeIp(ip),
  })
  next()
})

// Initialize authentication
AuthConfig.init()

/**
 * Middleware to apply security headers and other custom headers.
 * Imported from ./middlewares/headers.
 */
app.use(headers)

/**
 * Middleware to parse incoming JSON request bodies.
 */
app.use(express.json({ limit: process.env.MAX_BODY_SIZE || "100kb" }))

/**
 * Middleware to parse URL-encoded request bodies (from forms).
 * The 'extended: true' option allows for rich objects and arrays.
 */
app.use(
  express.urlencoded({
    extended: true,
    limit: process.env.MAX_BODY_SIZE || "100kb",
    parameterLimit: Number(process.env.MAX_PARAMETER_LIMIT) || 1000,
  })
)

/**
 * Redirect handler for legacy `/staticmaps` route.
 * Redirects permanently (HTTP 301) to `/api/staticmaps`, preserving query string.
 *
 * @param {Request} req - HTTP request.
 * @param {Response} res - HTTP response.
 */
app.get("/staticmaps", (req, res) => {
  const queryString = req.originalUrl.split("?")[1]
  res.redirect(301, `/api/staticmaps${queryString ? "?" + queryString : ""}`)
})

/**
 * Mount all API routes under `/api` path.
 * Routes are protected by API key authentication middleware.
 */
app.use("/api", authenticateApiKey, routes)

// Resolve __dirname for ES modules
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// Cache demo page HTML at startup
const demoHtml = fs.readFileSync(
  path.join(__dirname, "..", "public", "index.html"),
  "utf-8"
)

// -------------------
// DEMO PAGE ROUTE
// -------------------

app.get(
  ["/", "/index.html"],
  authenticateApiKey,
  (_req: Request, res: Response) => {
    const cookieValue = AuthConfig.signDemoCookie()
    const cookieOptions = [
      `demo_auth=${cookieValue}`,
      "HttpOnly",
      "SameSite=Strict",
      "Path=/",
      `Max-Age=${30 * 60}`,
    ]
    if (process.env.NODE_ENV === "production") {
      cookieOptions.push("Secure")
    }
    res.setHeader("Set-Cookie", cookieOptions.join("; "))

    res.send(demoHtml)
  }
)

app.get(
  "/demo-map",
  rateLimiter,
  AuthConfig.checkDemoCookie,
  async (req: Request, res: Response) => {
    try {
      const url = new URL("/api/staticmaps", `http://localhost:${PORT}`)
      // Forward query params but use internal API key via header (not logged in URL)
      const queryParams = { ...req.query } as Record<string, string>
      delete queryParams.api_key
      delete queryParams.API_KEY
      url.search = new URLSearchParams(queryParams).toString()

      const response = await fetch(url.toString(), {
        headers: process.env.API_KEY
          ? { "x-api-key": process.env.API_KEY }
          : {},
      })
      if (!response.ok)
        return res.status(response.status).send(await response.text())

      const buffer = await response.arrayBuffer()
      res.setHeader("Content-Type", "image/png")
      res.send(Buffer.from(buffer))
    } catch (err) {
      logger.error("Error proxying demo map", { error: err })
      res.status(500).json({ error: "Failed to fetch demo map" })
    }
  }
)

// -------------------
// STATIC FILES
// -------------------

/**
 * Middleware to serve static files from local 'public' directory.
 * Logs debug messages when serving static files.
 */
app.use(
  express.static(path.join(__dirname, "public"), {
    setHeaders: (_res, filePath) => {
      logger.debug(`Serving static file: ${filePath}`)
    },
  })
)

/**
 * Serve static files also from the parent directory's 'public' folder.
 * Acts as a fallback or legacy static asset directory.
 */
app.use(express.static(path.join(__dirname, "..", "public")))

/**
 * Health check endpoint.
 * Returns JSON with status "ok" and server uptime in seconds.
 *
 * @param {Request} _req - HTTP request (not used).
 * @param {Response} res - HTTP response.
 */
app.get("/health", (_req, res) => {
  res.status(200).json({ status: "ok", uptime: process.uptime() })
})

/**
 * Global error handling middleware.
 * Logs error details and responds with HTTP 500.
 *
 * @param {Error} err - Error thrown in route handlers or middleware.
 * @param {Request} req - HTTP request.
 * @param {Response} res - HTTP response.
 * @param {NextFunction} _next - Next middleware (not used here).
 */
app.use(
  (err: Error, req: Request, res: Response, _next: NextFunction): void => {
    const safeUrl = redactUrl(req.url)

    // Body-parser errors (oversize body, malformed JSON) carry a client-side
    // status. Surface it instead of masking every bad request as a 500.
    const status = (err as { status?: number; statusCode?: number }).status
    const statusCode =
      typeof status === "number"
        ? status
        : (err as { statusCode?: number }).statusCode
    if (typeof statusCode === "number" && statusCode >= 400 && statusCode < 500) {
      logger.warn("Rejected request", {
        status: statusCode,
        method: req.method,
        url: safeUrl,
        ip: req.ip,
      })
      res
        .status(statusCode)
        .json({ error: statusCode === 413 ? "Payload too large" : "Bad request" })
      return
    }

    logger.error("Unhandled error occurred", {
      error: err.message,
      stack: err.stack,
      method: req.method,
      url: safeUrl,
      ip: req.ip,
    })
    res.status(500).json({ error: "Internal server error" })
  }
)

/**
 * Start HTTP server listening on configured PORT.
 * Logs environment configuration and URLs for usage.
 */
app.listen(PORT, () => {
  logger.info(
    "📦 Environment Configuration:\n" +
      `  PORT: ${PORT}\n` +
      `  ENVIRONMENT: ${process.env.NODE_ENV || "development"}\n` +
      `  TILE_CACHE_TTL: ${process.env.TILE_CACHE_TTL || "3600"}\n` +
      `  DISABLE_TILE_CACHE: ${process.env.DISABLE_TILE_CACHE || "false"}\n` +
      `  TILE_USER_AGENT: ${process.env.TILE_USER_AGENT || "(not set)"}\n` +
      `  API_KEY: ${process.env.API_KEY ? "(set)" : "(not set)"}\n` +
      `  RATE_LIMIT_MS: ${process.env.RATE_LIMIT_MS || "60000"}\n` +
      `  RATE_LIMIT_MAX: ${process.env.RATE_LIMIT_MAX || "60"}\n` +
      `  TRUST_PROXY: ${trustProxy === undefined ? "(not set)" : JSON.stringify(trustProxy)}\n` +
      `  LOG_LEVEL: ${process.env.LOG_LEVEL || "INFO"}\n` +
      `  MAX_BODY_SIZE: ${process.env.MAX_BODY_SIZE || "100kb"}\n` +
      `  HILLSHADE_TILE_URL: ${process.env.HILLSHADE_TILE_URL || "(default)"}\n` +
      `  HILLSHADE_ATTRIBUTION: ${process.env.HILLSHADE_ATTRIBUTION || "(default)"}`
  )
  logger.info(
    `🗺️  docker-staticmaps running at http://localhost:${PORT}/api/staticmaps \nDemo running at http://localhost:${PORT}/`
  )
})

export default app
