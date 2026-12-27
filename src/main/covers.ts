import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, extname, join, resolve } from 'node:path'

export const IMAGE_TYPES = ['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif']

/** Obsidian's own copies of the covers, banners and logos the user chose, so moving or deleting the original loses nothing. */
export class Covers {
  readonly dir: string

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'covers')
  }

  /** Copies an image in and returns where the copy is. Each gets a new name, so the page never shows an old one. */
  async add(image: string): Promise<string> {
    const type = extname(image).toLowerCase()
    if (!IMAGE_TYPES.includes(type.slice(1))) throw new Error('Choose an image file, such as a .jpg or .png.')
    return this.put(type, (copy) => copyFile(image, copy))
  }

  /** The same for an image that isn't in a file of its own. `type` is one of IMAGE_TYPES. */
  write(type: string, bytes: Uint8Array): Promise<string> {
    return this.put(`.${type}`, (copy) => writeFile(copy, bytes))
  }

  private async put(type: string, fill: (copy: string) => Promise<void>): Promise<string> {
    const copy = join(this.dir, `${randomUUID()}${type}`)
    try {
      await mkdir(this.dir, { recursive: true })
      await fill(copy)
    } catch (err) {
      console.error('Could not copy an image:', err)
      await rm(copy, { force: true }).catch(() => {})
      throw new Error(`Obsidian couldn't copy that image to ${this.dir}. Check that the image still exists and that the drive has free space.`)
    }
    return copy
  }

  /** Deletes a copy that is no longer used. The user's own files are left alone. */
  async remove(file: string | undefined): Promise<void> {
    if (!file || dirname(resolve(file)) !== resolve(this.dir)) return
    await rm(file, { force: true }).catch((err: unknown) => console.error('Could not delete an old image:', err))
  }
}
