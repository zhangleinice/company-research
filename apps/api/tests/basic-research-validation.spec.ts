import { z } from 'zod';
import {
  basicJsonSchema,
  checkResearchJson,
} from '../src/modules/ai-research/basic-research-validation';
import { validateAnnualBlocks } from '../src/modules/ai-research/annual-research-schema';
import { validateQuarterlyBlocks } from '../src/modules/ai-research/quarterly-research-schema';
import { validateMaterialBatch } from '../src/modules/ai-research/material-events-schema';
import type { QuarterlyInput } from '../src/modules/ai-research/quarterly-research-input';
import type { MaterialEventsInput } from '../src/modules/ai-research/material-events-input';
const paragraphs = [{ id: 'Item 7:p1', text: 'Revenue 9' }];
const schema = z.object({
  text: z.string().min(12),
  evidence: z
    .array(z.object({ paragraphId: z.string(), quote: z.string().min(12) }))
    .min(1),
});
it('checks necessary JSON fields and types, not prose length or source semantics', () => {
  expect(() =>
    checkResearchJson({ text: 42, evidence: [] }, schema, paragraphs),
  ).toThrow('类型');
  expect(() => checkResearchJson({ evidence: [] }, schema, paragraphs)).toThrow(
    '必要字段',
  );
  expect(() =>
    checkResearchJson({ text: '简短', evidence: [] }, schema, paragraphs),
  ).not.toThrow();
  expect(JSON.stringify(basicJsonSchema(z.toJSONSchema(schema)))).not.toMatch(
    /minLength|minItems/,
  );
});
it('marks short exact references located and missing references unavailable without rewriting quotations', () => {
  const raw = {
    text: 'AI总结仍须研究者判断',
    evidence: [
      { paragraphId: 'Item 7:p1', quote: '9' },
      { paragraphId: 'other-filing:p1', quote: 'not available' },
      { paragraphId: 'Item 7:p1', quote: '' },
    ],
  };
  const result = checkResearchJson(raw, schema, paragraphs) as {
    text: string;
    evidence: { paragraphId: string; quote: string; locationStatus: string }[];
  };
  expect(result.evidence.map((e) => e.locationStatus)).toEqual([
    'AVAILABLE',
    'UNAVAILABLE',
    'UNAVAILABLE',
  ]);
  expect(raw.evidence[0]).not.toHaveProperty('locationStatus');
  expect(result.evidence[1].quote).toBe('not available');
});
it('does not hide structurally valid annual siblings when one block has malformed fields', () => {
  const blocks = validateAnnualBlocks(
    {
      operatingAnalysis: {
        performance: [{ text: 42 }],
        outlook: [{ kind: 'plan', text: '未来计划', evidence: [] }],
      },
    },
    paragraphs,
  );
  expect(blocks.performance.status).toBe('INVALID');
  expect(blocks.outlook.status).toBe('VALID');
  expect(blocks.businessModel.status).toBe('MISSING');
  expect(() => validateAnnualBlocks('{truncated', paragraphs)).toThrow();
});
it('keeps period and risk classification as model fields without English phrase matching', () => {
  const input = {
    paragraphs: [{ id: 'Part I Item 2:p1', text: 'For three and nine months' }],
    sections: {
      'Part I Item 2': { status: 'AVAILABLE' },
      'Part II Item 1A': { status: 'AVAILABLE' },
    },
  } as QuarterlyInput;
  const raw = {
    performance: [
      {
        kind: 'fact',
        text: '季度及累计信息',
        period: {
          basis: 'mixed',
          startDate: null,
          endDate: null,
          label: '按原文期间',
        },
        evidence: [],
      },
    ],
    outlookUpdate: [],
    risks: { disclosure: 'noMaterialChanges', statement: null, findings: [] },
  };
  const result = validateQuarterlyBlocks(raw, input);
  expect(Object.values(result).every((b) => b.status === 'VALID')).toBe(true);
  input.sections['Part I Item 2'].status = 'PARSE_FAILED';
  expect(validateQuarterlyBlocks(raw, input).performance.status).toBe(
    'INVALID',
  );
});
it('retains valid events after structural errors and allocates IDs without checking language or currency expressions', () => {
  const input = {
    cacheKey: 'filing-key',
    paragraphs: [],
  } as unknown as MaterialEventsInput;
  const event = {
    eventType: 'financing',
    title: '融资',
    summary: '日元债券融资',
    nature: 'fact',
    eventDate: {
      value: null,
      precision: 'unspecified',
      description: null,
      evidence: [],
    },
    parties: [],
    financialTerms: [
      {
        amount: '576.9 billion',
        currency: 'JPY',
        description: 'Japanese yen-denominated',
        evidence: [],
      },
    ],
    purpose: null,
    status: 'completed',
    conditions: [],
    evidence: [],
  };
  const result = validateMaterialBatch(
    { events: [event, { ...event, title: 42 }] },
    input,
  );
  expect(result.events.map((e) => e.status)).toEqual(['VALID', 'INVALID']);
  expect(result.events[0].eventId).toBe('filing-key:1');
  expect(() => validateMaterialBatch('{truncated', input)).toThrow();
});

// Original GOOGL responses and SEC paragraphs from the existing local cache. No network or model calls.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const realResponses = JSON.parse(
  readFileSync(join(__dirname, 'fixtures/basic-research-real.json'), 'utf8'),
) as {
  kind: string;
  output: unknown;
  accessionNumber: string;
  cacheKey: string;
  paragraphs: { id: string; text: string }[];
  sections: unknown;
}[];
it('replays real Q1/Q2 and ten unpublished or partial 8-K responses through the same basic checks', () => {
  expect(realResponses).toHaveLength(12);
  for (const row of realResponses) {
    if (row.kind === 'quarterlyResearch') {
      const result = validateQuarterlyBlocks(row.output, {
        paragraphs: row.paragraphs,
        sections: row.sections,
      } as unknown as QuarterlyInput);
      expect(Object.values(result).map((b) => b.status)).toEqual([
        'VALID',
        'VALID',
        'VALID',
      ]);
      expect(result.performance.data).toHaveLength(
        row.accessionNumber.endsWith('000048') ? 20 : 31,
      );
    } else {
      const result = validateMaterialBatch(row.output, {
        cacheKey: row.cacheKey,
        paragraphs: row.paragraphs,
      } as unknown as MaterialEventsInput);
      expect(result.events.every((e) => e.status === 'VALID')).toBe(true);
    }
  }
});
