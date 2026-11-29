const book = new Image()
book.src = `${import.meta.env.BASE_URL}drag-book.png`

export function setBookDragImage(transfer: DataTransfer) {
  transfer.setDragImage(book, 0, 0)
}
