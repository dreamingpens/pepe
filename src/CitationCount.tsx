import type { CitationMetrics } from './types'

export function CitationCount({ paper }: { paper: CitationMetrics }) {
  const known = typeof paper.citationCount === 'number'
  const detail = known
    ? `${paper.citationSource || 'Citation index'}${paper.citationUpdatedAt ? ` · Checked ${new Date(paper.citationUpdatedAt).toLocaleDateString()}` : ''}`
    : 'Citation count unavailable; this does not mean zero citations.'
  return (
    <span title={detail}>
      {known ? `${paper.citationCount!.toLocaleString()} citations` : 'Citations unavailable'}
    </span>
  )
}
