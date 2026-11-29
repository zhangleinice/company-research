import { checkResearchJson } from './basic-research-validation';
import { z } from 'zod';
import {
  ANNUAL_RESEARCH_BLOCKS,
  type AnnualResearchBlock,
  type AnnualResearchBlocks,
} from '@company-research/shared';
import { annualBusinessSchema, annualRiskSchema } from './summary-schema';
import { annualCapitalInformationSchema } from './capital-information';
import type { Paragraph } from './filing-parser';
export const operatingFindingSchema = z
  .object({
    kind: z.enum(['fact', 'plan', 'expectation']),
    text: z.string(),
    evidence: z.array(
      z
        .object({
          paragraphId: z.string(),
          quote: z.string(),
        })
        .strict(),
    ),
  })
  .strict();
export const annualResearchSchema = z
  .object({
    businessModel: annualBusinessSchema,
    capitalAllocation: z
      .object({
        reinvestment: annualCapitalInformationSchema.shape.reinvestment,
        acquisitions: annualCapitalInformationSchema.shape.acquisitions,
        debtFinancing: annualCapitalInformationSchema.shape.debtAndFinancing,
      })
      .strict(),
    operatingAnalysis: z
      .object({
        performance: z.array(operatingFindingSchema),
        outlook: z.array(operatingFindingSchema),
      })
      .strict(),
    risks: annualRiskSchema,
  })
  .strict();
export const blockItems: Record<AnnualResearchBlock, string> = {
  businessModel: 'Item 1',
  risks: 'Item 1A',
  reinvestment: 'Item 7',
  acquisitions: 'Item 7',
  debtFinancing: 'Item 7',
  performance: 'Item 7',
  outlook: 'Item 7',
};
const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
export const rawAnnualBlock = (
  v: unknown,
  key: AnnualResearchBlock,
): unknown => {
  const root = object(v);
  return key === 'businessModel' || key === 'risks'
    ? root[key]
    : key === 'performance' || key === 'outlook'
      ? object(root.operatingAnalysis)[key]
      : object(root.capitalAllocation)[key];
};
export function validateAnnualBlock(
  key: AnnualResearchBlock,
  value: unknown,
  paragraphs: Paragraph[],
): unknown {
  const source = paragraphs.filter((p) =>
    p.id.startsWith(blockItems[key] + ':'),
  );
  if (!source.length) throw Error('业务块缺少允许的章节原文');
  const schema =
    key === 'businessModel'
      ? annualBusinessSchema
      : key === 'risks'
        ? annualRiskSchema
        : key === 'performance' || key === 'outlook'
          ? z.array(operatingFindingSchema)
          : annualCapitalInformationSchema.shape[
              key === 'debtFinancing' ? 'debtAndFinancing' : key
            ];
  return checkResearchJson(value, schema, source);
}
export function setAnnualBlock<K extends AnnualResearchBlock>(
  blocks: AnnualResearchBlocks,
  key: K,
  value: AnnualResearchBlocks[K],
) {
  blocks[key] = value;
}
export function validateAnnualBlocks(
  value: unknown,
  paragraphs: Paragraph[],
  requested: readonly AnnualResearchBlock[] = ANNUAL_RESEARCH_BLOCKS,
): AnnualResearchBlocks {
  // A complete JSON object is required, but malformed/missing siblings never invalidate good blocks.
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Annual Research必须是完整JSON对象');
  const blocks = {} as AnnualResearchBlocks;
  for (const key of ANNUAL_RESEARCH_BLOCKS) {
    const raw = rawAnnualBlock(value, key);
    if (!requested.includes(key) || raw === undefined) {
      blocks[key] = {
        status: 'MISSING',
        data: null,
        errors: ['本次未返回业务块'],
      };
      continue;
    }
    try {
      setAnnualBlock(blocks, key, {
        status: 'VALID',
        data: validateAnnualBlock(key, raw, paragraphs),
        errors: [],
      } as AnnualResearchBlocks[typeof key]);
    } catch (error) {
      blocks[key] = {
        status: 'INVALID',
        data: null,
        errors: [
          error instanceof z.ZodError
            ? error.issues
                .map((i) => i.path.join('.') + ': ' + i.message)
                .join('; ')
                .slice(0, 1500)
            : error instanceof Error
              ? error.message
              : '业务块校验失败',
        ],
      };
    }
  }
  return blocks;
}
