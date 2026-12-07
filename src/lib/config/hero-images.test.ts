import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_HERO_IMAGE, heroImageKeyForPath, normalizeHeroImages, resolvePageHeroImage } from './hero-images';

test('an absent section resolves to an empty map', () => {
  assert.deepEqual(normalizeHeroImages(undefined), {});
  assert.deepEqual(normalizeHeroImages(null), {});
  assert.deepEqual(normalizeHeroImages([]), {});
  assert.deepEqual(normalizeHeroImages('nope'), {});
});

test('valid paths and absolute URLs are kept, trimmed', () => {
  const resolved = normalizeHeroImages({
    home: ' /img/hero/home.webp ',
    weekly: 'https://cdn.example.com/weekly.webp',
  });
  assert.deepEqual(resolved, {
    home: '/img/hero/home.webp',
    weekly: 'https://cdn.example.com/weekly.webp',
  });
});

test('bare relative paths and non-strings are dropped', () => {
  const resolved = normalizeHeroImages({
    home: 'img/hero/home.webp',
    tags: 42,
    archives: '',
    '404': '/img/hero/404.webp',
  } as never);
  assert.deepEqual(resolved, { '404': '/img/hero/404.webp' });
});

test('heroImageKeyForPath maps the first URL segment', () => {
  // Callers strip the locale prefix first (`/en/post/x` → `/post/x`).
  assert.equal(heroImageKeyForPath('/'), 'home');
  assert.equal(heroImageKeyForPath(''), 'home');
  assert.equal(heroImageKeyForPath('/archives'), 'archives');
  assert.equal(heroImageKeyForPath('/post/hello/'), 'post');
  assert.equal(heroImageKeyForPath('/categories/notes'), 'categories');
  assert.equal(heroImageKeyForPath('/weekly'), 'weekly');
});

test('resolvePageHeroImage falls back key → default → built-in', () => {
  const map = { home: '/img/hero/home.webp', default: '/img/hero/default.webp' };
  assert.equal(resolvePageHeroImage('/', map), '/img/hero/home.webp');
  assert.equal(resolvePageHeroImage('/archives', map), '/img/hero/default.webp');
  assert.equal(resolvePageHeroImage('/archives', {}), DEFAULT_HERO_IMAGE);
});
