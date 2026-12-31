import { Router } from "express"
import staticmapRoutes from "./staticmaps.routes"
import { authenticateApiKey } from "../middlewares/apiKeyAuth"
import { rateLimiter } from "../utils/rateLimit"

/**
 * Main API router that aggregates all route modules.
 *
 * This router serves as the central routing hub, mounting
 * individual feature routers under their respective paths.
 *
 * Currently mounted routes:
 * - `/staticmaps` for static maps related endpoints.
 *
 * Additional route modules can be mounted here as the API expands.
 */
const router = Router()

// Limiter first, so failed API key attempts are throttled too
router.use(rateLimiter, authenticateApiKey)

// Mount static maps routes under /staticmaps
router.use("/staticmaps", staticmapRoutes)

export default router
