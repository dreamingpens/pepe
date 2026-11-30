export type PaperSection = {
  id: string
  title: string
  page: number
  endPage: number
  y: number
  text: string
  lineIds: string[]
  sentences: import('./sentences.mjs').PaperSentence[]
}
export function paperSections(
  pages: {
    number: number
    lines: { id: string; text: string; x: number; y: number; width: number; height: number }[]
  }[],
  maxCharacters?: number,
): PaperSection[]
