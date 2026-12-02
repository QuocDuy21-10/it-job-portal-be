import {
  buildRetrievalQuery,
  cosineSimilarity,
  hashText,
  toPlainText,
  truncateText,
} from './rag.util';

describe('rag.util', () => {
  it('hashes text to a stable sha256 hex string', () => {
    expect(hashText('abc')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashText('abc')).toBe(hashText('abc'));
    expect(hashText('abc')).not.toBe(hashText('abd'));
  });

  it.each([
    [[1, 0], [1, 0], 1],
    [[1, 0], [0, 1], 0],
    [[1, 0], [-1, 0], -1],
    [[1, 0], [1, 0, 0], 0],
    [[0, 0], [1, 0], 0],
  ])('cosineSimilarity(%j, %j) = %d', (a, b, expected) => {
    expect(cosineSimilarity(a, b)).toBeCloseTo(expected);
  });

  it('prefixes a short follow-up with the previous user message', () => {
    expect(buildRetrievalQuery(' còn ở Hà Nội? ', ' Tìm việc Data Engineer ')).toBe(
      'Tìm việc Data Engineer\ncòn ở Hà Nội?',
    );
  });

  it('keeps a standalone question as it is', () => {
    const message = 'Tìm việc Data Engineer ở Hà Nội cho mình nhé';
    expect(buildRetrievalQuery(message, 'Xin chào')).toBe(message);
    expect(buildRetrievalQuery('còn ở Hà Nội?')).toBe('còn ở Hà Nội?');
  });

  it('turns HTML into one line of decoded text', () => {
    expect(toPlainText('<h3>About</h3><p>Build &amp; ship</p>\n<ul><li>Go</li></ul>')).toBe(
      'About Build & ship Go',
    );
    expect(toPlainText(undefined)).toBe('');
  });

  it('truncates at a word boundary', () => {
    expect(truncateText('short', 10)).toBe('short');
    expect(truncateText('build payment services', 12)).toBe('build…');
  });
});
