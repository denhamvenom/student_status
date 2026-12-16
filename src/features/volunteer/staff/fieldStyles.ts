/** The red border an invalid field gets: the error token, so it shows in dark mode too. */
export const invalidField = 'aria-invalid:border-[var(--stop-dot)] aria-invalid:ring-[var(--stop-dot)]/30'

/** The server's limits: title 80, place 120, note 500 characters. */
export const LIMITS = { title: 80, place: 120, note: 500 } as const
