import { stripFeedHtml } from '../../../../apps/mera-server-async/src/modules/shared-utilities/rss-feed/rss-feed.service';

// The two patterns of rss-parser 3.13 that stripFeedHtml replaces.
const library = (s: string) =>
  s
    .replace(
      /([^\n])<\/?(h|br|p|ul|ol|li|blockquote|section|table|tr|div)(?:.|\n)*?>([^\n])/gm,
      '$1\n$3',
    )
    .replace(/<(?:.|\n)*?>/gm, '');

describe('stripFeedHtml', () => {
  it('answers what rss-parser answered', () => {
    const parts = [
      '<',
      '>',
      '/',
      'p',
      'br',
      'div',
      'a',
      ' ',
      'x',
      '\n',
      '\r',
      '\u2028',
      '\u2029',
      '<p>',
      '</p>',
      '<br/>',
    ];
    // A fixed generator, so a failure repeats.
    let seed = 1;
    const next = () => (seed = (seed * 48_271) % 2_147_483_647);
    for (let run = 0; run < 20_000; run++) {
      const text = Array.from(
        { length: next() % 14 },
        () => parts[next() % parts.length],
      ).join('');
      expect([text, stripFeedHtml(text)]).toEqual([text, library(text)]);
    }
  });
});
