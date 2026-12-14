import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { FileTypeIcon } from './FileTypeIcon';

describe('FileTypeIcon', () => {
  it('maps extensions to category-toned Lucide SVG badges', () => {
    const cases: Array<[string, string]> = [
      ['report.pdf', 'file-badge--doc'],
      ['budget.xlsx', 'file-badge--sheet'],
      ['photo.HEIC', 'file-badge--image'],
      ['clip.mov', 'file-badge--video'],
      ['track.mp3', 'file-badge--audio'],
      ['bundle.zip', 'file-badge--archive'],
      ['app.ts', 'file-badge--code'],
      ['unknown.xyz', 'file-badge--default'],
    ];

    for (const [name, expectedClass] of cases) {
      const html = renderToStaticMarkup(<FileTypeIcon name={name} />);
      expect(html).toContain(expectedClass);
      expect(html).toContain('<svg');
    }
  });
});
