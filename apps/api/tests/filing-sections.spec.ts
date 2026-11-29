import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  extractSections,
  PARSER_VERSION,
  parseFilingSections,
  type FilingIdentity,
} from '../src/modules/ai-research/filing-parser';

const body =
  'Disclosed operating facts and management discussion with original evidence. '.repeat(
    35,
  );
const p = (text: string) => `<p>${text}</p>`;
const annual = (...sections: string[]) =>
  `<html><body>${sections.join('')}</body></html>`;
const section = (item: string, title: string, text = body) =>
  p(`Item ${item}. ${title}`) + p(text);

describe('deterministic filing section boundaries', () => {
  it('does not terminate sections at bare repeated page headings, and retains the final disclosure', () => {
    const html = annual(
      section('1', 'Business', 'Start of business.'),
      p('Item 1'),
      p('Continued business through final business evidence.'),
      section('1A', 'Risk Factors'),
      section('1B', 'Unresolved Staff Comments', 'None.'),
      section(
        '7',
        'Management’s Discussion and Analysis',
        'Operating results start.',
      ),
      p('Part II'),
      p('Item 7'),
      p('Final financing disclosure with original evidence.'),
      section('7A', 'Market Risk'),
    );
    const result = extractSections(html);
    expect(result['Item 1'].at(-1)?.text).toContain('final business evidence');
    expect(result['Item 7'].at(-1)?.text).toContain(
      'Final financing disclosure',
    );
    expect(result['Item 7'].some((p) => p.text.includes('Market Risk'))).toBe(
      false,
    );
  });
  it('skips linked and plain page-number TOCs rather than selecting their headings', () => {
    const html = annual(
      p('Table of Contents'),
      p('<a href="#business">Item 1. Business</a>'),
      p('4'),
      p('Item 1A. Risk Factors'),
      p('8'),
      p('Item 7. Management’s Discussion and Analysis'),
      p('48'),
      p('<a id="business"></a>'),
      section('1', 'Business'),
      section('1A', 'Risk Factors'),
      section('1B', 'Unresolved Staff Comments', 'None.'),
      section('7', 'Management’s Discussion and Analysis'),
      section('7A', 'Market Risk'),
    );
    const result = extractSections(html);
    expect(result['Item 1'][0].text).toBe(body.trim());
    expect(JSON.stringify(result)).not.toContain('Table of Contents');
  });
  it('handles split Item numbers and titles and keeps cell ordering without scripts/hidden facts', () => {
    const html = annual(
      p('Item'),
      p('7.'),
      p('Management’s Discussion and Analysis of'),
      p('Financial Condition and Results of Operations'),
      '<table><tr><th>Year</th><th>Cash</th></tr><tr><td>2026</td><td>(1,234)</td></tr></table>',
      '<div style="DISPLAY : NONE">HIDDEN FACT</div><script>UNTRUSTED SCRIPT</script>',
      section('7A', 'Market Risk'),
    );
    const result = parseFilingSections(html, { filingType: '10-K' });
    expect(result.sections['Item 7'].status).toBe('FOUND');
    const text = result.sections['Item 7'].paragraphs
      .map((p) => p.text)
      .join('\n');
    expect(text).toContain('Year | Cash |');
    expect(text).toContain('2026 | (1,234) |');
    expect(text).not.toMatch(/HIDDEN FACT|UNTRUSTED SCRIPT/);
    expect(text).not.toContain('Financial Condition');
  });
  it('distinguishes repeated quarterly Item numbers by Part and preserves short risk updates', () => {
    const html = annual(
      p('Part I. Financial Information'),
      section('1', 'Financial Statements', 'Quarter financial statements.'),
      section(
        '2',
        'Management’s Discussion and Analysis',
        'Quarter operating results.',
      ),
      section('3', 'Market Risk', 'Interest rate exposure.'),
      section('4', 'Controls and Procedures', 'Controls effective.'),
      p('Part II. Other Information'),
      section('1', 'Legal Proceedings', 'Legal update.'),
      section('1A', 'Risk Factors', 'No material changes.'),
      section(
        '2',
        'Unregistered Sales of Equity Securities and Use of Proceeds',
        'None.',
      ),
    );
    const result = parseFilingSections(html, { filingType: '10-Q' });
    expect(
      Object.values(result.sections).every((s) => s.status === 'FOUND'),
    ).toBe(true);
    expect(result.sections['Part I Item 1'].paragraphs[0].text).toBe(
      'Quarter financial statements.',
    );
    expect(result.sections['Part II Item 1'].paragraphs[0].text).toBe(
      'Legal update.',
    );
    expect(result.sections['Part I Item 2'].paragraphs[0].id).toBe(
      'Part I Item 2:p1',
    );
    expect(result.sections['Part II Item 1A'].paragraphs[0].text).toBe(
      'No material changes.',
    );
    expect(result.sections['Part I Item 4'].end?.text).toBe(
      'Part II. Other Information',
    );
  });
  it('returns per-section missing/ambiguous/unbounded diagnostics without discarding valid unrelated sections', () => {
    const partial = parseFilingSections(
      annual(
        section('1', 'Business'),
        section('1A', 'Risk Factors'),
        section('1B', 'Unresolved Staff Comments', 'None.'),
      ),
      { filingType: '10-K' },
    );
    expect(partial.sections['Item 1'].status).toBe('FOUND');
    expect(partial.sections['Item 1A'].status).toBe('FOUND');
    expect(partial.sections['Item 1C'].status).toBe('MISSING');
    expect(
      extractSections(
        annual(
          section('1', 'Business'),
          section('1B', 'Unresolved Staff Comments', 'None.'),
        ),
      )['Item 1'].length,
    ).toBeGreaterThan(0);
    const unbounded = parseFilingSections(
      annual(section('7', 'Management’s Discussion and Analysis')),
      { filingType: '10-K' },
    );
    expect(unbounded.sections['Item 7'].status).toBe('UNBOUNDED');
    expect(unbounded.sections['Item 7'].paragraphs).toEqual([]);
    const uncertain = parseFilingSections(
      annual(
        section('1', 'Business'),
        section('1B', 'Unrecognized Boundary', 'Other content.'),
        section('1C', 'Cybersecurity'),
        section('2', 'Properties'),
      ),
      { filingType: '10-K' },
    );
    expect(uncertain.sections['Item 1'].status).toBe('UNBOUNDED');
    expect(uncertain.sections['Item 1C'].status).toBe('FOUND');
    const duplicated = parseFilingSections(
      annual(
        section('1', 'Business'),
        section('1', 'Business'),
        section('1A', 'Risk Factors'),
      ),
      { filingType: '10-K' },
    );
    expect(duplicated.sections['Item 1'].status).toBe('AMBIGUOUS');
  });
  it('accepts demonstrated page continuations but rejects reversed chapter order and unqualified quarterly Items', () => {
    const repeated = annual(
      section('1', 'Business', 'First page.'),
      '<div style="page-break-before:always"></div>',
      section('1', 'Business', 'Second page.'),
      section('1A', 'Risk Factors'),
    );
    expect(
      parseFilingSections(repeated, { filingType: '10-K' })
        .sections['Item 1'].paragraphs.map((p) => p.text)
        .join(' '),
    ).toContain('Second page.');
    const reversed = annual(
      section('7', 'Management’s Discussion and Analysis'),
      section('1A', 'Risk Factors'),
      section('1B', 'Unresolved Staff Comments'),
    );
    expect(
      parseFilingSections(reversed, { filingType: '10-K' }).sections['Item 7']
        .status,
    ).toBe('AMBIGUOUS');
    expect(
      parseFilingSections(
        annual(
          section('2', 'Management’s Discussion and Analysis'),
          section('3', 'Market Risk'),
        ),
        { filingType: '10-Q' },
      ).sections['Part I Item 2'].status,
    ).toBe('MISSING');
  });
  it('binds stable evidence IDs and line positions to the input hash and parser version', () => {
    const html = annual(
      section('7', 'Management’s Discussion and Analysis'),
      section('7A', 'Market Risk'),
    );
    const a = parseFilingSections(html, { filingType: '10-K' });
    expect(parseFilingSections(html, { filingType: '10-K' })).toEqual(a);
    expect(a.parserVersion).toBe(PARSER_VERSION);
    expect(a.identityVerified).toBe(false);
    const first = a.sections['Item 7'].paragraphs[0];
    expect(first).toMatchObject({
      id: 'Item 7:p1',
      text: body.trim(),
      sourceLine: 1,
    });
    expect(first.text.includes('original evidence')).toBe(true);
    expect(() =>
      parseFilingSections(html, {
        filingType: '10-K',
        expectedInputHash: 'wrong',
      }),
    ).toThrow('哈希');
  });
});

const fixtureDirectory = join(__dirname, 'fixtures/debt-filings');
interface Fixture extends FilingIdentity {
  ticker: string;
  file: string;
  sha256: string;
}
const annualFixtures = JSON.parse(
  readFileSync(join(fixtureDirectory, 'manifest.json'), 'utf8'),
).map((x: Fixture) => ({ ...x, filingType: '10-K' as const })) as Fixture[];
const quarterFixtures = JSON.parse(
  readFileSync(join(fixtureDirectory, 'latest-quarter-manifest.json'), 'utf8'),
) as Fixture[];
// Fixed regression anchors from the complete local statements, independent of current parser output.
const latestCounts: Record<string, number[]> = {
  'GOOGL:10-K': [23882, 85384, 3348, 246, 53882, 8198, 145244],
  'MSFT:10-K': [41246, 81149, 8216, 175, 54726, 2117, 132289],
  'AAPL:10-K': [20723, 86530, 2675, 5179, 18648, 3075, 73205],
  'KO:10-K': [55178, 92229, 7883, 22067, 110869, 5945, 248981],
  'GOOGL:10-Q': [132971, 55270, 223, 1912, 279, 32325],
  'MSFT:10-Q': [80986, 49971, 2100, 708, 174, 82147],
  'AAPL:10-Q': [33352, 22901, 323, 1350, 5507, 19057],
  'KO:10-Q': [112944, 78560, 138, 967, 14546, 618],
};
describe('local SEC filing regressions (no network)', () => {
  for (const fixture of [...annualFixtures, ...quarterFixtures]) {
    it(`${fixture.ticker} ${fixture.filingType} ${fixture.reportDate}: identity, complete boundaries, text and evidence`, () => {
      const html = gunzipSync(
        readFileSync(join(fixtureDirectory, fixture.file)),
      ).toString('utf8');
      expect(createHash('sha256').update(html).digest('hex')).toBe(
        fixture.sha256,
      );
      const result = parseFilingSections(html, {
        filingType: fixture.filingType,
        identity: fixture,
        expectedInputHash: fixture.sha256,
      });
      expect(result.identityVerified).toBe(true);
      expect(result.diagnostics).toEqual([]);
      const newest =
        fixture.filingType === '10-Q' ||
        annualFixtures.find((x) => x.ticker === fixture.ticker)!.file ===
          fixture.file;
      if (newest)
        expect(
          Object.values(result.sections).map((s) => s.characterCount),
        ).toEqual(latestCounts[`${fixture.ticker}:${fixture.filingType}`]);
      for (const section of Object.values(result.sections)) {
        expect(section.status).toBe('FOUND');
        expect(section.end!.line).toBeGreaterThan(section.start!.line);
        expect(section.characterCount).toBe(
          section.paragraphs.map((p) => p.text).join('\n').length,
        );
        expect(section.paragraphs[0].sourceLine).toBeGreaterThan(
          section.start!.line,
        );
        expect(section.paragraphs.at(-1)!.sourceLine).toBeLessThan(
          section.end!.line,
        );
        expect(new Set(section.paragraphs.map((p) => p.id)).size).toBe(
          section.paragraphs.length,
        );
      }
      if (fixture.filingType === '10-K') {
        const legacy = extractSections(html, fixture);
        for (const item of ['Item 1', 'Item 1A', 'Item 7'] as const)
          expect(legacy[item]).toEqual(
            result.sections[item].paragraphs.map(({ id, text }) => ({
              id,
              text,
            })),
          );
      }
    });
  }
  it('rejects wrong company, form, report date, source accession or hash before publication', () => {
    const f = annualFixtures[0],
      html = gunzipSync(
        readFileSync(join(fixtureDirectory, f.file)),
      ).toString();
    for (const patch of [
      { cik: '0000320193' },
      { filingType: '10-Q' as const },
      { reportDate: '2024-12-31' },
      { accessionNumber: '0001652044-25-000014' },
    ])
      expect(() =>
        parseFilingSections(html, {
          filingType: '10-K',
          identity: { ...f, ...patch },
        }),
      ).toThrow();
    expect(() =>
      parseFilingSections(html, {
        filingType: '10-K',
        identity: { ...f, sourceUrl: f.sourceUrl + '?redirect=bad' },
      }),
    ).toThrow();
  });
});
