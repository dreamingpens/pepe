import { lstat, mkdtemp, rename, rmdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { homedir } from 'node:os'

export function createTrashItem({
  shell,
  platform = process.platform,
  trashDirectory = join(homedir(), '.Trash'),
}) {
  return async (path) => {
    try {
      await shell.trashItem(path)
      return
    } catch (original) {
      if (platform !== 'darwin') throw original
      let container
      try {
        // Some macOS file-provider locations reject FileManager's recycle API
        // even when ordinary moves are allowed. Keep the PDF recoverable in the
        // user's actual Trash. Never copy-and-delete, overwrite, or change modes.
        const [source, trash] = await Promise.all([lstat(path), lstat(trashDirectory)])
        if (!source.isFile() || !trash.isDirectory() || source.dev !== trash.dev)
          throw new Error('A safe move to the local Trash is unavailable.')
        container = await mkdtemp(join(trashDirectory, 'Pepe-'))
        await rename(path, join(container, basename(path)))
      } catch (fallback) {
        // rmdir only removes an empty container; never recursively delete here.
        if (container) await rmdir(container).catch(() => {})
        throw new Error(
          `Could not move this paper to Trash. Its file and library record have been kept. ${original.message}`,
          { cause: fallback },
        )
      }
    }
  }
}
