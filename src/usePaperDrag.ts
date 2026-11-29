import { useState, type HTMLAttributes } from 'react'
import { setBookDragImage } from './dragPreview'
import { managedFolder } from './FolderTree'
import type { PaperRecord } from './types'

const paperType = 'application/x-pepe-paper'

export function usePaperDrag(
  papers: PaperRecord[],
  busy: boolean,
  onMove: (id: string, folder: string) => Promise<void>,
) {
  const [draggedId, setDraggedId] = useState('')
  const [target, setTarget] = useState<string | null>(null)
  const dragged = papers.find((paper) => paper.id === draggedId)
  const clear = () => {
    setDraggedId('')
    setTarget(null)
  }
  const movable = (paper?: PaperRecord) => paper?.saved && !paper.citedBy.length && !busy
  const accepts = (folder: string) =>
    movable(dragged) && !managedFolder(folder) && dragged?.folder !== folder
  const paperProps = (paper: PaperRecord): HTMLAttributes<HTMLElement> => ({
    draggable: !!movable(paper),
    onDragStart: (event) => {
      if (!movable(paper)) {
        event.preventDefault()
        return
      }
      event.dataTransfer.setData(paperType, paper.id)
      event.dataTransfer.effectAllowed = 'move'
      setBookDragImage(event.dataTransfer)
      setDraggedId(paper.id)
    },
    onDragEnd: clear,
  })
  const folderProps = (
    folder: string,
  ): HTMLAttributes<HTMLElement> & { 'data-drop-active'?: boolean } => ({
    'data-drop-active': target === folder || undefined,
    onDragOver: (event) => {
      if (!event.dataTransfer.types.includes(paperType)) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = accepts(folder) ? 'move' : 'none'
      setTarget(accepts(folder) ? folder : null)
    },
    onDragLeave: (event) => {
      if (
        !(event.relatedTarget instanceof Node) ||
        !event.currentTarget.contains(event.relatedTarget)
      )
        setTarget(null)
    },
    onDrop: (event) => {
      if (!event.dataTransfer.types.includes(paperType)) return
      event.preventDefault()
      event.stopPropagation()
      const id = event.dataTransfer.getData(paperType)
      if (id === draggedId && accepts(folder)) void onMove(id, folder)
      clear()
    },
  })
  return { paperProps, folderProps }
}
