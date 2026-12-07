/**
 * Per-page hero (banner) artwork.
 *
 * `config/site.yaml` → `heroImages` maps a page key to an image path. Pages pick
 * their key from the locale-stripped pathname, so one table covers every
 * `[lang]` mirror: `/` → `home`, `/post/<slug>` → `post`, `/categories/notes`
 * → `categories`, a featured-series slug (`/weekly`) → `weekly`.
 */

/** Built-in banner used when a page has no `heroImages` entry (and no `default`). */
export const DEFAULT_HERO_IMAGE = '/img/site_header_1920.webp';

export type HeroImageMap = Record<string, string>;

/** An entry is usable when it is a site path (`/img/…`) or an absolute URL. */
function isUsablePath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const path = value.trim();
  return path.startsWith('/') || /^https?:\/\//i.test(path);
}

/**
 * Pure normalizer for the `heroImages` YAML section.
 *
 * Invalid entries (non-strings, bare relative paths) are dropped with a warning
 * so a single typo never breaks the build.
 */
export function normalizeHeroImages(raw: unknown): HeroImageMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};

  const result: HeroImageMap = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isUsablePath(value)) {
      if (typeof value === 'string' && value.trim().length > 0) {
        console.warn(`[config] heroImages.${key} must be a site path ("/img/…") or absolute URL, got "${value}" — ignored`);
      }
      continue;
    }
    result[key] = value.trim();
  }
  return result;
}

/** Page key for a locale-stripped pathname. Trailing slashes are ignored. */
export function heroImageKeyForPath(pathname: string): string {
  const clean = pathname.replace(/\/+$/, '');
  if (!clean) return 'home';
  return clean.slice(1).split('/')[0] || 'home';
}

/** Hero image for a page: its own key → `default` → built-in artwork. */
export function resolvePageHeroImage(pathname: string, heroImages: HeroImageMap = {}): string {
  const key = heroImageKeyForPath(pathname);
  return heroImages[key] ?? heroImages.default ?? DEFAULT_HERO_IMAGE;
}
