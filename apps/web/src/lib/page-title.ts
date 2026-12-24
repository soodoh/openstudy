export const APP_TITLE = "OpenStudy";

/**
 * Formats a route's document title as `"<Page> · OpenStudy"`, falling back to `"OpenStudy"`.
 */
export function formatPageTitle(page: string | null | undefined): string {
  const trimmed = page?.trim();
  return trimmed ? `${trimmed} · ${APP_TITLE}` : APP_TITLE;
}
