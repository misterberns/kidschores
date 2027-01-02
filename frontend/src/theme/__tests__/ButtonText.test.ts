/**
 * White text only belongs on a color that is dark in BOTH themes. Cyan, lime and
 * green are bright in the dark theme, so text on them uses text-text-inverse or
 * text-on-success. Scans every component; e2e/ui/contrast.spec.ts measures the pages.
 */
import { describe, expect, it } from 'vitest';

const files = import.meta.glob('../../**/*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

const WHITE = /(?<![\w-])(?:[\w-]+:)*(?:text|border)-white(?![\w/-])/;
const DARK_IN_BOTH = /bg-error-500/;
// An icon on a colored badge, not text
const DECORATION = /StreakCelebration/;

const offenders = (path: string, source: string) =>
  source.split('\n').flatMap((line, i) => (WHITE.test(line) && !DARK_IN_BOTH.test(line) ? [`${path}:${i + 1}`] : []));

// Words in a fixed yellow or green are too faint in one of the themes; use a --status-* color.
const FIXED = /(?<![\w-])(?:[\w-]+:)*text-(?:yellow|green|amber|orange|lime|emerald)-\d+/;
const ICON = /<[A-Z]\w*[^>]*\bsize=/;

const faint = (path: string, source: string) =>
  source.split('\n').flatMap((line, i) => (FIXED.test(line) && !ICON.test(line) ? [`${path}:${i + 1}`] : []));

describe('text in status colors', () => {
  it('finds the mistake it is looking for', () => {
    expect(faint('x', '<div className="flex text-yellow-600 dark:text-yellow-400">')).toEqual(['x:1']);
    expect(faint('x', '<Wallet size={20} className="text-green-500" />')).toEqual([]);
  });

  it('never uses a fixed yellow or green for words', () => {
    const found = Object.entries(files)
      .filter(([path]) => !DECORATION.test(path) && !path.includes('__tests__'))
      .flatMap(([path, source]) => faint(path, source));
    expect(found).toEqual([]);
  });
});

describe('text on colored buttons', () => {
  it('finds the mistake it is looking for', () => {
    expect(Object.keys(files).length).toBeGreaterThan(50);
    expect(offenders('x', 'className="bg-primary-500 text-white"')).toEqual(['x:1']);
    expect(offenders('x', 'className="bg-error-500 text-white"')).toEqual([]);
  });

  it('never uses fixed white on a theme color', () => {
    const found = Object.entries(files)
      .filter(([path]) => !DECORATION.test(path) && !path.includes('__tests__'))
      .flatMap(([path, source]) => offenders(path, source));
    expect(found).toEqual([]);
  });
});
