import express from "express"
import type { AddressInfo } from "net"
import type { Server } from "http"

jest.mock("../../src/utils/logger")

describe("API router", () => {
  const OLD_ENV = process.env
  let server: Server

  afterEach(() => {
    server.close()
    process.env = OLD_ENV
  })

  it("throttles repeated wrong API keys", async () => {
    process.env = { ...OLD_ENV, API_KEY: "secret123", RATE_LIMIT_MAX: "3" }
    const AuthConfig = require("../../src/middlewares/authConfig").default
    AuthConfig.init()
    const app = express()
    app.use("/api", require("../../src/routes/index").default)
    server = app.listen(0)
    const { port } = server.address() as AddressInfo

    const statuses: number[] = []
    for (let i = 0; i < 5; i++) {
      const res = await fetch(`http://127.0.0.1:${port}/api/staticmaps`, {
        headers: { "x-api-key": `guess${i}` },
      })
      statuses.push(res.status)
    }

    expect(statuses).toEqual([403, 403, 403, 429, 429])
  })
})
