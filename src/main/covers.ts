import { randomUUID } from 'node:crypto'
import { copyFile, rm, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { backUpArtwork, managedArtworkName, managedCoverDir } from './art-backup'

export const IMAGE_TYPES = ['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif']

/** Obsidian's own copies of the covers, banners and logos the user chose, so moving or deleting the original loses nothing. */
export class Covers {
  readonly dir: string

  constructor(private readonly dataDir: string) {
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
      if (!managedArtworkName(this.dataDir, copy) || !(await managedCoverDir(this.dataDir, true))) {
        throw new Error('The cover folder is not an Obsidian artwork directory.')
      }
      await fill(copy)
      if (!(await backUpArtwork(this.dataDir, copy))) throw new Error('The artwork could not be backed up.')
    } catch (err) {
      console.error('Could not copy an image:', err)
      if (managedArtworkName(this.dataDir, copy) && await managedCoverDir(this.dataDir).catch(() => undefined)) await rm(copy, { force: true }).catch(() => {})
      throw new Error(`Obsidian couldn't copy that image to ${this.dir}. Check that the image still exists and that the drive has free space.`)
    }
    return copy
  }

  /** Deletes a copy that is no longer used. The user's own files are left alone. */
  async remove(file: string | undefined): Promise<void> {
    if (!file || !managedArtworkName(this.dataDir, file)) return
    try {
      // Keep the only copy when the disk is full or a scanner temporarily holds the backup.
      if (await backUpArtwork(this.dataDir, file, true) && await managedCoverDir(this.dataDir)) await rm(file, { force: true })
      else console.warn('Kept an old image because its local backup could not be verified:', file)
    } catch (err) {
      console.error('Could not back up and delete an old image:', err)
    }
  }
}
