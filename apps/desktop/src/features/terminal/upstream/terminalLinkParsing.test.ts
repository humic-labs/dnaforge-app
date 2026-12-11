/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { deepStrictEqual, ok, strictEqual } from 'assert';
import { describe as suite, it as test } from 'vitest';
import { OperatingSystem } from './platform';

import {
  detectLinks,
  detectLinkSuffixes,
  getLinkSuffix,
  IParsedLink,
  removeLinkQueryString,
  removeLinkSuffix,
} from './terminalLinkParsing';

interface ITestLink {
  link: string;
  prefix: string | undefined;
  suffix: string | undefined;
  hasRow: boolean;
  hasCol: boolean;
  hasRowEnd?: boolean;
  hasColEnd?: boolean;
}

const operatingSystems: ReadonlyArray<OperatingSystem> = [
  OperatingSystem.Linux,
  OperatingSystem.Macintosh,
  OperatingSystem.Windows,
];
const osTestPath: { [key: number | OperatingSystem]: string } = {
  [OperatingSystem.Linux]: '/test/path/linux',
  [OperatingSystem.Macintosh]: '/test/path/macintosh',
  [OperatingSystem.Windows]: 'C:\\test\\path\\windows',
};
const osLabel: { [key: number | OperatingSystem]: string } = {
  [OperatingSystem.Linux]: '[Linux]',
  [OperatingSystem.Macintosh]: '[macOS]',
  [OperatingSystem.Windows]: '[Windows]',
};

const testRow = 339;
const testCol = 12;
const testRowEnd = 341;
const testColEnd = 789;

type LinkCaseOptions = Partial<Pick<ITestLink, 'prefix' | 'hasCol' | 'hasRowEnd' | 'hasColEnd'>>;

function linkCase(suffix?: string, options: LinkCaseOptions = {}): ITestLink {
  const { prefix, ...coordinates } = options;
  return {
    link: `${prefix ?? ''}foo${suffix ?? ''}`,
    prefix,
    suffix,
    hasRow: suffix !== undefined,
    hasCol: false,
    ...coordinates,
  };
}

function quotedLinkCases(quote: '"' | "'"): ITestLink[] {
  const quoted = (suffix: string, options: LinkCaseOptions = {}) =>
    linkCase(quote + suffix, { prefix: quote, ...options });
  return [
    quoted(',339'),
    quoted(',339:12', { hasCol: true }),
    quoted(',339.12', { hasCol: true }),
    quoted(', line 339'),
    quoted(', line 339, col 12', { hasCol: true }),
    quoted(', line 339, column 12', { hasCol: true }),
    quoted(':line 339'),
    quoted(':line 339, col 12', { hasCol: true }),
    quoted(':line 339, column 12', { hasCol: true }),
    quoted(': line 339'),
    quoted(': line 339, col 12', { hasCol: true }),
    quoted(': line 339, column 12', { hasCol: true }),
    quoted(' on line 339'),
    quoted(' on line 339, col 12', { hasCol: true }),
    quoted(' on line 339, column 12', { hasCol: true }),
    quoted(' line 339'),
    quoted(' line 339 column 12', { hasCol: true }),
  ];
}

const testLinks: ITestLink[] = [
  linkCase(),
  linkCase(':339'),
  linkCase(':339:12', { hasCol: true }),
  linkCase(':339:12-789', { hasCol: true, hasRowEnd: false, hasColEnd: true }),
  linkCase(':339.12', { hasCol: true }),
  linkCase(':339.12-789', { hasCol: true, hasRowEnd: false, hasColEnd: true }),
  linkCase(':339.12-341.789', { hasCol: true, hasRowEnd: true, hasColEnd: true }),
  linkCase('#339'),
  linkCase('#339:12', { hasCol: true }),
  linkCase('#339:12-789', { hasCol: true, hasRowEnd: false, hasColEnd: true }),
  linkCase('#339.12', { hasCol: true }),
  linkCase('#339.12-789', { hasCol: true, hasRowEnd: false, hasColEnd: true }),
  linkCase('#339.12-341.789', { hasCol: true, hasRowEnd: true, hasColEnd: true }),
  linkCase(' 339'),
  linkCase(' 339:12', { hasCol: true }),
  linkCase(' 339:12-789', { hasCol: true, hasRowEnd: false, hasColEnd: true }),
  linkCase(' 339.12', { hasCol: true }),
  linkCase(' 339.12-789', { hasCol: true, hasRowEnd: false, hasColEnd: true }),
  linkCase(' 339.12-341.789', { hasCol: true, hasRowEnd: true, hasColEnd: true }),
  linkCase(', 339'),
  ...quotedLinkCases('"'),
  ...quotedLinkCases("'"),
  linkCase(', line 339'),
  linkCase(', line 339, col 12', { hasCol: true }),
  linkCase(', line 339, column 12', { hasCol: true }),
  linkCase(':line 339'),
  linkCase(':line 339, col 12', { hasCol: true }),
  linkCase(':line 339, column 12', { hasCol: true }),
  linkCase(': line 339'),
  linkCase(': line 339, col 12', { hasCol: true }),
  linkCase(': line 339, column 12', { hasCol: true }),
  linkCase(' on line 339'),
  linkCase(' on line 339, col 12', { hasCol: true }),
  linkCase(' on line 339, column 12', { hasCol: true }),
  linkCase(' line 339'),
  linkCase(' line 339 column 12', { hasCol: true }),
  linkCase('(339)'),
  linkCase('(339,12)', { hasCol: true }),
  linkCase('(339, 12)', { hasCol: true }),
  linkCase(' (339)'),
  linkCase(' (339,12)', { hasCol: true }),
  linkCase(' (339, 12)', { hasCol: true }),
  linkCase(': (339)'),
  linkCase(': (339,12)', { hasCol: true }),
  linkCase(': (339, 12)', { hasCol: true }),
  linkCase('(339:12)', { hasCol: true }),
  linkCase(' (339:12)', { hasCol: true }),
  linkCase('[339]'),
  linkCase('[339,12]', { hasCol: true }),
  linkCase('[339, 12]', { hasCol: true }),
  linkCase(' [339]'),
  linkCase(' [339,12]', { hasCol: true }),
  linkCase(' [339, 12]', { hasCol: true }),
  linkCase(': [339]'),
  linkCase(': [339,12]', { hasCol: true }),
  linkCase(': [339, 12]', { hasCol: true }),
  linkCase('[339:12]', { hasCol: true }),
  linkCase(' [339:12]', { hasCol: true }),
  linkCase('", line 339, character 12', { prefix: '"', hasCol: true }),
  linkCase('", line 339, characters 12-789', { prefix: '"', hasCol: true, hasColEnd: true }),
  linkCase('", lines 339-341', { prefix: '"', hasRowEnd: true }),
  linkCase('", lines 339-341, characters 12-789', {
    prefix: '"',
    hasCol: true,
    hasRowEnd: true,
    hasColEnd: true,
  }),
  linkCase('\u00A0339:12', { hasCol: true }),
  linkCase('" on line 339,\u00A0column 12', { prefix: '"', hasCol: true }),
  linkCase("' on line\u00A0339, column 12", { prefix: "'", hasCol: true }),
  linkCase(' (339,\u00A012)', { hasCol: true }),
  linkCase('\u00A0[339, 12]', { hasCol: true }),
];
function expectedSuffix(link: ITestLink, suffix: string, start = 0) {
  return {
    row: link.hasRow ? testRow : undefined,
    col: link.hasCol ? testCol : undefined,
    rowEnd: link.hasRowEnd ? testRowEnd : undefined,
    colEnd: link.hasColEnd ? testColEnd : undefined,
    suffix: { index: start + link.link.length - suffix.length, text: suffix },
  };
}

const testLinksWithSuffix = testLinks.filter((e) => !!e.suffix);

suite('TerminalLinkParsing', () => {
  suite('removeLinkSuffix', () => {
    for (const testLink of testLinks) {
      test('`' + testLink.link + '`', () => {
        deepStrictEqual(
          removeLinkSuffix(testLink.link),
          testLink.suffix === undefined ? testLink.link : testLink.link.replace(testLink.suffix, '')
        );
      });
    }
  });
  suite('getLinkSuffix', () => {
    for (const testLink of testLinks) {
      test('`' + testLink.link + '`', () => {
        deepStrictEqual(
          getLinkSuffix(testLink.link),
          testLink.suffix === undefined
            ? null
            : expectedSuffix(testLink, testLink.suffix)
        );
      });
    }
  });
  suite('detectLinkSuffixes', () => {
    for (const testLink of testLinks) {
      test('`' + testLink.link + '`', () => {
        deepStrictEqual(
          detectLinkSuffixes(testLink.link),
          testLink.suffix === undefined
            ? []
            : [expectedSuffix(testLink, testLink.suffix)]
        );
      });
    }

    test('foo(1, 2) bar[3, 4] baz on line 5', () => {
      deepStrictEqual(detectLinkSuffixes('foo(1, 2) bar[3, 4] baz on line 5'), [
        {
          col: 2,
          row: 1,
          rowEnd: undefined,
          colEnd: undefined,
          suffix: {
            index: 3,
            text: '(1, 2)',
          },
        },
        {
          col: 4,
          row: 3,
          rowEnd: undefined,
          colEnd: undefined,
          suffix: {
            index: 13,
            text: '[3, 4]',
          },
        },
        {
          col: undefined,
          row: 5,
          rowEnd: undefined,
          colEnd: undefined,
          suffix: {
            index: 23,
            text: ' on line 5',
          },
        },
      ]);
    });
  });
  suite('removeLinkQueryString', () => {
    test('should remove any query string from the link', () => {
      strictEqual(removeLinkQueryString('?a=b'), '');
      strictEqual(removeLinkQueryString('foo?a=b'), 'foo');
      strictEqual(removeLinkQueryString('./foo?a=b'), './foo');
      strictEqual(removeLinkQueryString('/foo/bar?a=b'), '/foo/bar');
      strictEqual(removeLinkQueryString('foo?a=b?'), 'foo');
      strictEqual(removeLinkQueryString('foo?a=b&c=d'), 'foo');
    });
    test('should respect ? in UNC paths', () => {
      strictEqual(removeLinkQueryString('\\\\?\\foo?a=b'), '\\\\?\\foo');
    });
  });
  suite('detectLinks', () => {
    test('foo(1, 2) bar[3, 4] "baz" on line 5', () => {
      deepStrictEqual(detectLinks('foo(1, 2) bar[3, 4] "baz" on line 5', OperatingSystem.Linux), [
        {
          path: {
            index: 0,
            text: 'foo',
          },
          prefix: undefined,
          suffix: {
            col: 2,
            row: 1,
            rowEnd: undefined,
            colEnd: undefined,
            suffix: {
              index: 3,
              text: '(1, 2)',
            },
          },
        },
        {
          path: {
            index: 10,
            text: 'bar',
          },
          prefix: undefined,
          suffix: {
            col: 4,
            row: 3,
            rowEnd: undefined,
            colEnd: undefined,
            suffix: {
              index: 13,
              text: '[3, 4]',
            },
          },
        },
        {
          path: {
            index: 21,
            text: 'baz',
          },
          prefix: {
            index: 20,
            text: '"',
          },
          suffix: {
            col: undefined,
            row: 5,
            rowEnd: undefined,
            colEnd: undefined,
            suffix: {
              index: 24,
              text: '" on line 5',
            },
          },
        },
      ] as IParsedLink[]);
    });

    test('should detect multiple links when opening brackets are in the text', () => {
      deepStrictEqual(detectLinks('notlink[foo:45]', OperatingSystem.Linux), [
        {
          path: {
            index: 0,
            text: 'notlink[foo',
          },
          prefix: undefined,
          suffix: {
            col: undefined,
            row: 45,
            rowEnd: undefined,
            colEnd: undefined,
            suffix: {
              index: 11,
              text: ':45',
            },
          },
        },
        {
          path: {
            index: 8,
            text: 'foo',
          },
          prefix: undefined,
          suffix: {
            col: undefined,
            row: 45,
            rowEnd: undefined,
            colEnd: undefined,
            suffix: {
              index: 11,
              text: ':45',
            },
          },
        },
      ] as IParsedLink[]);
    });

    test('should extract the link prefix', () => {
      deepStrictEqual(detectLinks('"foo", line 5, col 6', OperatingSystem.Linux), [
        {
          path: {
            index: 1,
            text: 'foo',
          },
          prefix: {
            index: 0,
            text: '"',
          },
          suffix: {
            row: 5,
            col: 6,
            rowEnd: undefined,
            colEnd: undefined,
            suffix: {
              index: 4,
              text: '", line 5, col 6',
            },
          },
        },
      ] as IParsedLink[]);
    });

    test('should be smart about determining the link prefix when multiple prefix characters exist', () => {
      deepStrictEqual(
        detectLinks('echo \'"foo", line 5, col 6\'', OperatingSystem.Linux),
        [
          {
            path: {
              index: 7,
              text: 'foo',
            },
            prefix: {
              index: 6,
              text: '"',
            },
            suffix: {
              row: 5,
              col: 6,
              rowEnd: undefined,
              colEnd: undefined,
              suffix: {
                index: 10,
                text: '", line 5, col 6',
              },
            },
          },
        ] as IParsedLink[],
        'The outer single quotes should be excluded from the link prefix and suffix'
      );
    });

    test('should detect both suffix and non-suffix links on a single line', () => {
      deepStrictEqual(
        detectLinks(
          'PS C:\\Github\\microsoft\\vscode> echo \'"foo", line 5, col 6\'',
          OperatingSystem.Windows
        ),
        [
          {
            path: {
              index: 3,
              text: 'C:\\Github\\microsoft\\vscode',
            },
            prefix: undefined,
            suffix: undefined,
          },
          {
            path: {
              index: 38,
              text: 'foo',
            },
            prefix: {
              index: 37,
              text: '"',
            },
            suffix: {
              row: 5,
              col: 6,
              rowEnd: undefined,
              colEnd: undefined,
              suffix: {
                index: 41,
                text: '", line 5, col 6',
              },
            },
          },
        ] as IParsedLink[]
      );
    });

    suite('"|"', () => {
      test('should exclude pipe characters from link paths', () => {
        deepStrictEqual(detectLinks('|C:\\Github\\microsoft\\vscode|', OperatingSystem.Windows), [
          {
            path: {
              index: 1,
              text: 'C:\\Github\\microsoft\\vscode',
            },
            prefix: undefined,
            suffix: undefined,
          },
        ] as IParsedLink[]);
      });
      test('should exclude pipe characters from link paths with suffixes', () => {
        deepStrictEqual(
          detectLinks('|C:\\Github\\microsoft\\vscode:400|', OperatingSystem.Windows),
          [
            {
              path: {
                index: 1,
                text: 'C:\\Github\\microsoft\\vscode',
              },
              prefix: undefined,
              suffix: {
                col: undefined,
                row: 400,
                rowEnd: undefined,
                colEnd: undefined,
                suffix: {
                  index: 27,
                  text: ':400',
                },
              },
            },
          ] as IParsedLink[]
        );
      });
    });

    suite('"<>"', () => {
      for (const os of operatingSystems) {
        test(`should exclude bracket characters from link paths ${osLabel[os]}`, () => {
          deepStrictEqual(detectLinks(`<${osTestPath[os]}<`, os), [
            {
              path: {
                index: 1,
                text: osTestPath[os],
              },
              prefix: undefined,
              suffix: undefined,
            },
          ] as IParsedLink[]);
          deepStrictEqual(detectLinks(`>${osTestPath[os]}>`, os), [
            {
              path: {
                index: 1,
                text: osTestPath[os],
              },
              prefix: undefined,
              suffix: undefined,
            },
          ] as IParsedLink[]);
        });
        test(`should exclude bracket characters from link paths with suffixes ${osLabel[os]}`, () => {
          deepStrictEqual(detectLinks(`<${osTestPath[os]}:400<`, os), [
            {
              path: {
                index: 1,
                text: osTestPath[os],
              },
              prefix: undefined,
              suffix: {
                col: undefined,
                row: 400,
                rowEnd: undefined,
                colEnd: undefined,
                suffix: {
                  index: 1 + osTestPath[os].length,
                  text: ':400',
                },
              },
            },
          ] as IParsedLink[]);
          deepStrictEqual(detectLinks(`>${osTestPath[os]}:400>`, os), [
            {
              path: {
                index: 1,
                text: osTestPath[os],
              },
              prefix: undefined,
              suffix: {
                col: undefined,
                row: 400,
                rowEnd: undefined,
                colEnd: undefined,
                suffix: {
                  index: 1 + osTestPath[os].length,
                  text: ':400',
                },
              },
            },
          ] as IParsedLink[]);
        });
      }
    });

    suite('query strings', () => {
      for (const os of operatingSystems) {
        test(`should exclude query strings from link paths ${osLabel[os]}`, () => {
          deepStrictEqual(detectLinks(`${osTestPath[os]}?a=b`, os), [
            {
              path: {
                index: 0,
                text: osTestPath[os],
              },
              prefix: undefined,
              suffix: undefined,
            },
          ] as IParsedLink[]);
          deepStrictEqual(detectLinks(`${osTestPath[os]}?a=b&c=d`, os), [
            {
              path: {
                index: 0,
                text: osTestPath[os],
              },
              prefix: undefined,
              suffix: undefined,
            },
          ] as IParsedLink[]);
        });
        test('should not detect links starting with ? within query strings that contain posix-style paths (#204195)', () => {
          strictEqual(
            detectLinks(`http://foo.com/?bar=/a/b&baz=c`, os).some((e) =>
              e.path.text.startsWith('?')
            ),
            false
          );
        });
        test('should not detect links starting with ? within query strings that contain Windows-style paths (#204195)', () => {
          strictEqual(
            detectLinks(`http://foo.com/?bar=a:\\b&baz=c`, os).some((e) =>
              e.path.text.startsWith('?')
            ),
            false
          );
        });
      }
    });

    suite('should detect file names in git diffs', () => {
      test('--- a/foo/bar', () => {
        ['a', 'c', 'w', 'i', 'o'].forEach((prefix) => {
          deepStrictEqual(detectLinks(`--- ${prefix}/foo/bar`, OperatingSystem.Linux), [
            {
              path: {
                index: 6,
                text: 'foo/bar',
              },
              prefix: undefined,
              suffix: undefined,
            },
          ] as IParsedLink[]);
        });
      });
      test('+++ b/foo/bar', () => {
        ['b', 'c', 'w', 'i', 'o'].forEach((prefix) => {
          deepStrictEqual(detectLinks(`+++ ${prefix}/foo/bar`, OperatingSystem.Linux), [
            {
              path: {
                index: 6,
                text: 'foo/bar',
              },
              prefix: undefined,
              suffix: undefined,
            },
          ] as IParsedLink[]);
        });
      });
      test('diff --git a/foo/bar b/foo/baz', () => {
        [
          ['a', 'b'],
          ['c', 'w'],
          ['i', 'o'],
        ].forEach(([sourcePrefix, destinationPrefix]) => {
          deepStrictEqual(
            detectLinks(
              `diff --git ${sourcePrefix}/foo/bar ${destinationPrefix}/foo/baz`,
              OperatingSystem.Linux
            ),
            [
              {
                path: {
                  index: 13,
                  text: 'foo/bar',
                },
                prefix: undefined,
                suffix: undefined,
              },
              {
                path: {
                  index: 23,
                  text: 'foo/baz',
                },
                prefix: undefined,
                suffix: undefined,
              },
            ] as IParsedLink[]
          );
        });
      });
      test('numeric prefixes used by git diff --no-index', () => {
        deepStrictEqual(
          [
            detectLinks('--- 1/foo/bar', OperatingSystem.Linux),
            detectLinks('+++ 2/foo/baz', OperatingSystem.Linux),
            detectLinks('diff --git 1/foo/bar 2/foo/baz', OperatingSystem.Linux),
          ],
          [
            [
              {
                path: { index: 6, text: 'foo/bar' },
                prefix: undefined,
                suffix: undefined,
              },
            ],
            [
              {
                path: { index: 6, text: 'foo/baz' },
                prefix: undefined,
                suffix: undefined,
              },
            ],
            [
              {
                path: { index: 13, text: 'foo/bar' },
                prefix: undefined,
                suffix: undefined,
              },
              {
                path: { index: 23, text: 'foo/baz' },
                prefix: undefined,
                suffix: undefined,
              },
            ],
          ] as IParsedLink[][]
        );
      });
      test('reversed numeric prefixes used by git diff --no-index -R', () => {
        deepStrictEqual(
          [
            detectLinks('--- 2/foo/baz', OperatingSystem.Linux),
            detectLinks('+++ 1/foo/bar', OperatingSystem.Linux),
            detectLinks('diff --git 2/foo/baz 1/foo/bar', OperatingSystem.Linux),
          ],
          [
            [
              {
                path: { index: 6, text: 'foo/baz' },
                prefix: undefined,
                suffix: undefined,
              },
            ],
            [
              {
                path: { index: 6, text: 'foo/bar' },
                prefix: undefined,
                suffix: undefined,
              },
            ],
            [
              {
                path: { index: 13, text: 'foo/baz' },
                prefix: undefined,
                suffix: undefined,
              },
              {
                path: { index: 23, text: 'foo/bar' },
                prefix: undefined,
                suffix: undefined,
              },
            ],
          ] as IParsedLink[][]
        );
      });
      test('ordinary numeric line suffix', () => {
        deepStrictEqual(detectLinks('foo 1', OperatingSystem.Linux), [
          {
            path: { index: 0, text: 'foo' },
            prefix: undefined,
            suffix: {
              row: 1,
              col: undefined,
              rowEnd: undefined,
              colEnd: undefined,
              suffix: { index: 3, text: ' 1' },
            },
          },
        ] as IParsedLink[]);
      });
      test('numeric suffix followed by a path separator', () => {
        deepStrictEqual(detectLinks('foo 1/bar', OperatingSystem.Linux), [
          {
            path: { index: 4, text: '1/bar' },
            prefix: undefined,
            suffix: undefined,
          },
        ] as IParsedLink[]);
      });
      test('ordinary numeric line suffix after diff --git text', () => {
        deepStrictEqual(detectLinks('diff --git foo.ts:123', OperatingSystem.Linux), [
          {
            path: { index: 11, text: 'foo.ts' },
            prefix: undefined,
            suffix: {
              row: 123,
              col: undefined,
              rowEnd: undefined,
              colEnd: undefined,
              suffix: { index: 17, text: ':123' },
            },
          },
        ] as IParsedLink[]);
      });
    });

    suite('should detect 3 suffix links on a single line', () => {
      for (let i = 0; i < testLinksWithSuffix.length - 2; i++) {
        const links = testLinksWithSuffix.slice(i, i + 3);
        const line = ` ${links.map((link) => link.link).join(' ')} `;
        test('`' + line.replaceAll('\u00A0', '<nbsp>') + '`', () => {
          strictEqual(detectLinks(line, OperatingSystem.Linux).length, 3);
          let start = 1;
          const expected = links.map((link): IParsedLink => {
            ok(link.suffix);
            const index = start;
            start += link.link.length + 1;
            return {
              prefix: link.prefix ? { index, text: link.prefix } : undefined,
              path: {
                index: index + (link.prefix?.length ?? 0),
                text: link.link.replace(link.suffix, '').replace(link.prefix ?? '', ''),
              },
              suffix: expectedSuffix(link, link.suffix, index),
            };
          });
          deepStrictEqual(detectLinks(line, OperatingSystem.Linux), expected);
        });
      }
    });
    test('should ignore links with suffixes when the path itself is the empty string', () => {
      deepStrictEqual(detectLinks('""",1', OperatingSystem.Linux), [] as IParsedLink[]);
    });
  });
});
