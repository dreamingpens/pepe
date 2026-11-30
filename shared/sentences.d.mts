export type SentenceRect = {
  page: number
  lineId: string
  x: number
  y: number
  width: number
  height: number
}
export type PaperSentence = { id: string; text: string; page: number; rects: SentenceRect[] }
export function paperSentences(
  pages: {
    number: number
    lines: { id: string; text: string; x: number; y: number; width: number; height: number }[]
  }[],
  options?: { scientific?: boolean },
): PaperSentence[]
