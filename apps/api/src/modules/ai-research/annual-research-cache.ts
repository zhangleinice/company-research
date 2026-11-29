import type { AiSummary } from '@prisma/client';
import {
  ANNUAL_RESEARCH_BLOCKS,
  type AnnualResearchBlocks,
} from '@company-research/shared';
import type { AnnualInput } from './annual-research-input';
export const annualStorageVersion = (key: string) =>
  `annual-research-v1:${key}`;
export const annualSummaryWhere = (
  input: AnnualInput,
  section = 'annualResearch',
) => ({
  companyCik_accessionNumber_section_promptVersion: {
    companyCik: input.identity.cik,
    accessionNumber: input.identity.accessionNumber,
    section,
    promptVersion: annualStorageVersion(input.cacheKey),
  },
});
export const annualRecordStatus = (blocks: AnnualResearchBlocks) =>
  ANNUAL_RESEARCH_BLOCKS.every((k) => blocks[k].status === 'VALID')
    ? ('READY' as const)
    : ANNUAL_RESEARCH_BLOCKS.some((k) => blocks[k].status === 'VALID')
      ? ('PARTIAL' as const)
      : ('FAILED' as const);
export function usageOwnerId(row: AiSummary) {
  const usage = row.usage as { usageOwnerId?: unknown } | null;
  return typeof usage?.usageOwnerId === 'string' ? usage.usageOwnerId : row.id;
}
