import { mkdir, copyFile, writeFile, rename, realpath } from 'node:fs/promises'
import { join, relative, isAbsolute } from 'node:path'

// Export snapshots, never expose the desktop manifest (absolute paths, chats, credentials).
export async function exportMobileLibrary(library, destination) {
  await mkdir(destination, { recursive: true })
  const root = await realpath(destination)
  const dataPath = relative(await realpath(library.dataDir), root)
  if (!dataPath || (!dataPath.startsWith('..') && !isAbsolute(dataPath)))
    throw new Error('Choose a folder outside Pepe application data.')
  await mkdir(join(root, 'papers'), { recursive: true })
  if ((await realpath(join(root, 'papers'))) !== join(root, 'papers'))
    throw new Error('Choose an export folder without a linked papers directory.')
  const papers = []
  for (const record of [...library.data.papers].filter((p) => p.saved)) {
    if (!/^[a-zA-Z0-9-]+$/.test(record.id)) throw new Error('Invalid paper identifier.')
    const paper = library.publicRecord(record)
    const file = `papers/${record.id}.pdf`
    const target = join(root, file)
    if ((await realpath(record.path)) === target)
      throw new Error('Choose a separate export folder.')
    await copyFile(record.path, target + '.tmp')
    await rename(target + '.tmp', target)
    papers.push({
      id: record.id,
      title: paper.title,
      author: paper.author,
      folder: paper.folder,
      file,
      citationCount: paper.citationCount,
      citationSource: paper.citationSource,
      publishedAt: paper.publishedAt,
      summary:
        paper.summary?.bullets?.status === 'ready'
          ? paper.summary.bullets.text
          : paper.summary?.paragraph?.status === 'ready'
            ? paper.summary.paragraph.text
            : undefined,
      rating: paper.rating,
      review: paper.review,
    })
  }
  const snapshot = { version: 1, exportedAt: new Date().toISOString(), papers }
  await writeFile(join(root, 'pepe-library.json.tmp'), JSON.stringify(snapshot, null, 2))
  await rename(join(root, 'pepe-library.json.tmp'), join(root, 'pepe-library.json'))
  return { count: papers.length, destination: root }
}
