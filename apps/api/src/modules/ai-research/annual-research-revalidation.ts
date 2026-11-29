import type { PrismaService } from '../prisma/prisma.service';
import type { SecFilingsService } from '../sec/sec-filings.service';
import type { AnnualEvidenceAddition } from '@company-research/shared';
import { reviewStoredResearch } from './basic-research-review';
export interface LocalRevalidationOptions {
  dryRun?: boolean;
  evidenceAdditions?: AnnualEvidenceAddition[];
  reviewNotes?: string[];
}
/** Compatibility entry: new publication uses the common local JSON review, never the retired semantic proof engine. */
export function revalidateStoredAnnualResearch(
  db: PrismaService,
  files: SecFilingsService,
  _model: unknown,
  cik: string,
  key: string,
  options: LocalRevalidationOptions = {},
) {
  if (options.evidenceAdditions?.length)
    throw Error('旧逐字段证据补丁已退役；基础来源定位不要求补充引用');
  return reviewStoredResearch(db, files, cik, 'annualResearch', key, {
    publish: !options.dryRun,
  });
}
