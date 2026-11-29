import { z } from 'zod';
import {
  QUARTERLY_RESEARCH_BLOCKS,
  type QuarterlyResearchBlock,
  type QuarterlyResearchBlocks,
} from '@company-research/shared';
import { operatingFindingSchema } from './annual-research-schema';
import type { QuarterlyInput } from './quarterly-research-input';
import { checkResearchJson } from './basic-research-validation';
import {
  periodSchema,
  researchEvidenceSchema,
} from './research-json-contracts';
const findingSchema = operatingFindingSchema.extend({ period: periodSchema });
const risksSchema = z.object({
  disclosure: z.enum([
    'disclosed',
    'noMaterialChanges',
    'notDisclosed',
    'referenceOnly',
  ]),
  sectionChange: z
    .enum(['materialChanges', 'noMaterialChanges', 'unspecified'])
    .optional(),
  statement: z
    .object({ text: z.string(), evidence: z.array(researchEvidenceSchema) })
    .nullable(),
  findings: z.array(
    operatingFindingSchema.extend({
      change: z.enum(['new', 'changed', 'restated', 'unspecified']),
      changeEvidence: z.array(researchEvidenceSchema).optional(),
      riskType: z.string(),
      impact: z.string().nullable(),
    }),
  ),
});
export const quarterlyResearchSchema = z.object({
  performance: z.array(findingSchema),
  outlookUpdate: z.array(findingSchema),
  risks: risksSchema,
});
export const quarterlyBlockItems: Record<QuarterlyResearchBlock, string> = {
  performance: 'Part I Item 2',
  outlookUpdate: 'Part I Item 2',
  risks: 'Part II Item 1A',
};
export function validateQuarterlyBlock(
  key: QuarterlyResearchBlock,
  value: unknown,
  input: QuarterlyInput,
): unknown {
  const section = quarterlyBlockItems[key] as keyof typeof input.sections;
  if (input.sections[section].status === 'PARSE_FAILED')
    throw Error('章节解析失败，无法提供研究输入');
  return checkResearchJson(
    value,
    quarterlyResearchSchema.shape[key],
    input.paragraphs.filter((p) => p.id.startsWith(section + ':')),
  );
}
export function validateQuarterlyBlocks(
  value: unknown,
  input: QuarterlyInput,
  requested: readonly QuarterlyResearchBlock[] = QUARTERLY_RESEARCH_BLOCKS,
): QuarterlyResearchBlocks {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Quarterly Research必须是完整JSON对象');
  const raw = value as Record<string, unknown>,
    blocks = {} as QuarterlyResearchBlocks;
  for (const key of QUARTERLY_RESEARCH_BLOCKS) {
    if (!requested.includes(key) || raw[key] === undefined) {
      blocks[key] = {
        status: 'MISSING',
        data: null,
        errors: ['本次未返回业务块'],
      };
      continue;
    }
    try {
      Object.assign(blocks, {
        [key]: {
          status: 'VALID',
          data: validateQuarterlyBlock(key, raw[key], input),
          errors: [],
        },
      });
    } catch (e) {
      blocks[key] = {
        status: 'INVALID',
        data: null,
        errors: [e instanceof Error ? e.message : 'JSON结构检查失败'],
      };
    }
  }
  return blocks;
}
