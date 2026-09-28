import { useEffect, useState } from 'react'
import { invoke } from './api'
import type { PaperRecord } from './types'

export function PaperReview({
  paper,
  onUpdate,
}: {
  paper: PaperRecord
  onUpdate: (paper: PaperRecord) => void
}) {
  const [rating, setRating] = useState(paper.rating || 0)
  const [review, setReview] = useState(paper.review || '')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  useEffect(() => setRating(paper.rating || 0), [paper.rating])
  useEffect(() => setReview(paper.review || ''), [paper.review])
  async function save(update: { rating?: number; review?: string }) {
    setBusy(true)
    setError('')
    if (update.rating !== undefined) setRating(update.rating)
    try {
      onUpdate(await invoke<PaperRecord>('paper/review', { id: paper.id, ...update }))
    } catch (error) {
      setError((error as Error).message)
      setRating(paper.rating || 0)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="paper-review" aria-label="Your review">
      <div className="review-heading">
        <h3>Your review</h3>
        <span className="muted">Importance</span>
      </div>
      <div className="rating-row">
        <div className="rating-stars" role="group" aria-label="Paper importance">
          {[1, 2, 3, 4, 5].map((star) => (
            <button
              key={star}
              type="button"
              aria-label={`${star} ${star === 1 ? 'star' : 'stars'}`}
              aria-pressed={rating === star}
              className={star <= rating ? 'filled' : ''}
              disabled={busy}
              onClick={() => void save({ rating: star })}
            >
              ★
            </button>
          ))}
        </div>
        <span className="muted">{rating ? `${rating} / 5` : 'Not rated'}</span>
        {rating > 0 && (
          <button className="text-button" disabled={busy} onClick={() => void save({ rating: 0 })}>
            Clear rating
          </button>
        )}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void save({ review })
        }}
      >
        <textarea
          aria-label="Short review"
          maxLength={1000}
          rows={2}
          placeholder="A short note after reading…"
          value={review}
          onChange={(event) => setReview(event.target.value)}
        />
        {(review !== (paper.review || '') || busy) && (
          <div className="review-save">
            <span className="muted">{review.length} / 1,000</span>
            <button className="secondary-button" disabled={busy}>
              {busy ? 'Saving…' : 'Save review'}
            </button>
          </div>
        )}
      </form>
      {error && (
        <p role="alert" className="inline-error">
          {error}
        </p>
      )}
    </section>
  )
}
