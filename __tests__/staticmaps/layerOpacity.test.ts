import sharp from "sharp"
import Image from "../../src/staticmaps/image"
import { drawLayer } from "../../src/staticmaps/renderer"

const flat = (background: string) =>
  sharp({ create: { width: 64, height: 64, channels: 3, background } })

describe("layer opacity", () => {
  it("lets the map below show through a semi-transparent JPEG layer", async () => {
    const image = new Image({ width: 64, height: 64 })
    const draw = (body: Buffer, opacity: number) =>
      drawLayer({
        centerX: 0.5,
        centerY: 0.5,
        width: 64,
        height: 64,
        tileSize: 64,
        zoom: 0,
        reverseY: false,
        xToPx: (x) => x * 64,
        yToPx: (y) => y * 64,
        tileManager: {
          getTiles: async ([tile]) => [
            { success: true, tile: { ...tile, body } },
          ],
        },
        image: image as any,
        config: { tileUrl: "https://example.com/{z}/{x}/{y}.jpg", opacity },
      })

    await draw(await flat("#0000ff").png().toBuffer(), 1)
    await draw(await flat("#ff0000").jpeg().toBuffer(), 0.5)

    const [r, , b] = await sharp(image["image"]).raw().toBuffer()
    expect(r).toBeGreaterThan(120)
    expect(r).toBeLessThan(135)
    expect(b).toBeGreaterThan(120)
    expect(b).toBeLessThan(135)
  })
})
