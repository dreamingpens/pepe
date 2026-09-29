import test from 'node:test'
import assert from 'node:assert/strict'
import {
  access,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createTrashItem } from '../../electron/trash.mjs'

const denied = {
  trashItem: async () => {
    throw new Error('Permission denied')
  },
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pepe-trash-'))
  const trashDirectory = join(root, '.Trash')
  await mkdir(trashDirectory)
  t.after(() => rm(root, { recursive: true, force: true }))
  return { root, trashDirectory }
}

test('successful native Trash does not need the fallback directory', async () => {
  let calls = 0
  const trash = createTrashItem({
    shell: { trashItem: async () => calls++ },
    platform: 'darwin',
    trashDirectory: '/nonexistent/Trash',
  })
  await trash('/papers/paper.pdf')
  assert.equal(calls, 1)
})

test('macOS fallback keeps PDFs recoverable without overwriting identical names', async (t) => {
  const { root, trashDirectory } = await fixture(t)
  const filename = '한글 "quotes" $(nope).pdf'
  const trash = createTrashItem({ shell: denied, platform: 'darwin', trashDirectory })
  for (const [folder, content] of [
    ['one', 'first'],
    ['two', 'second'],
  ]) {
    await mkdir(join(root, folder))
    const source = join(root, folder, filename)
    await writeFile(source, content)
    await trash(source)
    await assert.rejects(access(source), { code: 'ENOENT' })
  }
  const containers = await readdir(trashDirectory)
  assert.equal(containers.length, 2)
  const contents = await Promise.all(
    containers.map(async (container) => {
      const folder = join(trashDirectory, container)
      assert.equal((await lstat(folder)).mode & 0o777, 0o700)
      assert.deepEqual(await readdir(folder), [filename])
      return readFile(join(folder, filename), 'utf8')
    }),
  )
  assert.deepEqual(contents.sort(), ['first', 'second'])
})

test('unavailable or symlinked Trash keeps the source and does not leak ENOENT', async (t) => {
  const { root, trashDirectory } = await fixture(t)
  const source = join(root, 'paper.pdf')
  await writeFile(source, 'original')
  const link = join(root, 'redirected-trash')
  await symlink(trashDirectory, link)
  for (const directory of [join(root, 'missing'), link]) {
    const trash = createTrashItem({ shell: denied, platform: 'darwin', trashDirectory: directory })
    await assert.rejects(trash(source), (error) => {
      assert.match(error.message, /file and library record have been kept/)
      assert.notEqual(error.code, 'ENOENT')
      return true
    })
    assert.equal(await readFile(source, 'utf8'), 'original')
  }
  assert.deepEqual(await readdir(trashDirectory), [])
})

test('fallback refuses directories and source symlinks', async (t) => {
  const { root, trashDirectory } = await fixture(t)
  const directory = join(root, 'paper.pdf')
  await mkdir(directory)
  const link = join(root, 'alias.pdf')
  await symlink(directory, link)
  const trash = createTrashItem({ shell: denied, platform: 'darwin', trashDirectory })
  await assert.rejects(trash(directory))
  await assert.rejects(trash(link))
  assert.deepEqual(await readdir(trashDirectory), [])
  assert.equal((await lstat(link)).isSymbolicLink(), true)
})

test('other platforms retain the original failure', async () => {
  const trash = createTrashItem({ shell: denied, platform: 'linux' })
  await assert.rejects(trash('/papers/paper.pdf'), /Permission denied/)
})

test('a refused move leaves the original file and removes only its empty Trash container', async (t) => {
  const { root, trashDirectory } = await fixture(t)
  const folder = join(root, 'read-only')
  await mkdir(folder)
  const source = join(folder, 'paper.pdf')
  await writeFile(source, 'original')
  await chmod(folder, 0o500)
  try {
    const trash = createTrashItem({ shell: denied, platform: 'darwin', trashDirectory })
    await assert.rejects(trash(source), /file and library record have been kept/)
    assert.equal(await readFile(source, 'utf8'), 'original')
    assert.deepEqual(await readdir(trashDirectory), [])
  } finally {
    await chmod(folder, 0o700)
  }
})
