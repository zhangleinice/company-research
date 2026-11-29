import type { PrismaService } from '../prisma/prisma.service';
import type { SecFilingsService } from '../sec/sec-filings.service';
import type { QuarterlyLocalEdit } from '@company-research/shared';
import { reviewStoredResearch } from './basic-research-review';
/** Compatibility entry for the existing offline maintenance command. */
export function revalidateQuarterlyResearch(
  db: PrismaService,
  files: SecFilingsService,
  _model: unknown,
  cik: string,
  key: string,
  options: {
    dryRun?: boolean;
    edits: QuarterlyLocalEdit[];
    reviewNotes?: string[];
  },
) {
  if (options.edits?.length)
    throw Error('旧语义修订流程已退役；明确事实更正使用基础复核的显式修订记录');
  return reviewStoredResearch(db, files, cik, 'quarterlyResearch', key, {
    publish: !options.dryRun,
  });
}
