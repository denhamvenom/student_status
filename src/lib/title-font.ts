/** Longest user-typed title that may use the display font (docs/design/BRAND_ALIGNMENT.md section 3). */
export const DISPLAY_TITLE_MAX = 40

/**
 * Font classes for a title someone typed (meeting, event): Nasalization up to 40 characters, body font
 * bold beyond that, because the display font is too wide for long text. Pass these with `!` already set
 * so they win over the heading defaults.
 */
export function userTitleFont(title: string): string {
  return title.length > DISPLAY_TITLE_MAX ? 'font-sans! font-bold!' : 'font-heading! font-normal!'
}
