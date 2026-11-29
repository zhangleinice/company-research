import { generationDocument } from './research-source-compatibility';
import type { MaterialEventsRecord } from '@company-research/shared';
import type { PrismaService } from '../prisma/prisma.service';
import type { SecFilingsService } from '../sec/sec-filings.service';
import type { CurrentReportInputSource } from '../sec/current-reports.service';
import type { MaterialEventsInput } from './material-events-input';
import { validateMaterialEvent } from './material-events-schema';
import { digest } from './generation-checkpoint';
import { filingTableLocations } from './filing-sections';
import { referenceFromSource } from '../sec/filing-identity';
export async function originalInput(
  db: PrismaService,
  files: SecFilingsService,
  row: { summaryJson: unknown },
) {
  const original = row.summaryJson as MaterialEventsRecord;
  if (original.cacheKey !== digest(original.identity))
    throw Error('原始身份hash不一致');
  const f = referenceFromSource(original.identity, '8-K');
  const filing = await db.aiFiling.findUniqueOrThrow({
    where: {
      companyCik_accessionNumber_parserVersion: {
        companyCik: f.cik,
        accessionNumber: f.accessionNumber,
        parserVersion: original.identity.parserVersion,
      },
    },
  });
  const source = (
    filing.sections as unknown as {
      _currentReportCache: { payload: CurrentReportInputSource };
    }
  )._currentReportCache.payload;
  const manifest = source.attachments.map((a) => ({
    filename: a.filename,
    url: a.url,
    hash: a.hash,
    status: a.status,
    items: a.items,
  }));
  if (
    digest({
      manifest,
      indexHash: source.indexHash,
      identityMethod: source.identityMethod,
    }) !== original.identity.attachmentManifestHash
  )
    throw Error('原始附件清单身份不一致');
  const doc = await generationDocument(files, f, original.identity.sourceHash);
  if (
    !doc ||
    doc.hash !== original.identity.sourceHash ||
    source.sourceHash !== doc.hash
  )
    throw Error('原始文件hash不一致');
  const texts = new Map([
    [
      f.sourceUrl,
      new Set(filingTableLocations(doc.html).lines.map((p) => p.text)),
    ],
  ]);
  for (const a of source.attachments.filter((a) => a.status === 'AVAILABLE')) {
    const d = await files.cachedLinkedDocument(
      f,
      a.filename,
      a.incorporated ? a.url : undefined,
    );
    if (!d || d.hash !== a.hash) throw Error('原始附件hash不一致');
    texts.set(
      a.url,
      new Set(filingTableLocations(d.html).lines.map((p) => p.text)),
    );
  }
  for (const p of source.paragraphs)
    if (!texts.get(p.sourceUrl)?.has(p.text))
      throw Error('原始段落不属于已验证文件');
  return {
    original,
    input: {
      identity: original.identity,
      cacheKey: original.cacheKey,
      source,
      paragraphs: source.paragraphs.map((p) => ({ id: p.id, text: p.text })),
      repairTargets: undefined,
    } as MaterialEventsInput,
  };
}
/** Compatibility entry for explicit local-only publication. */
export async function revalidateMaterialEvents(
  db: PrismaService,
  files: SecFilingsService,
  cik: string,
  key: string,
  publish = false,
) {
  const { reviewStoredResearch } = await import('./basic-research-review');
  return reviewStoredResearch(db, files, cik, 'materialEvents', key, {
    publish,
  });
}
export async function readReviewedMaterialEvents(
  db: PrismaService,
  files: SecFilingsService,
  cik: string,
  accessionNumber: string,
) {
  const row = await db.aiSummary.findFirst({
    where: {
      companyCik: cik,
      accessionNumber,
      section: 'materialEvents.revalidated',
    },
    orderBy: { createdAt: 'desc' },
  });
  if (!row) return null;
  const r = row.summaryJson as unknown as MaterialEventsRecord & {
    revalidation: { sourceSummaryId: string; sourceDigest: string };
  };
  const source = await db.aiSummary.findUniqueOrThrow({
    where: { id: r.revalidation.sourceSummaryId },
  });
  if (digest(source.summaryJson) !== r.revalidation.sourceDigest)
    throw Error('本地重验来源已变化');
  const audit = r.revalidation as unknown as Record<string, unknown>;
  const { reviewId, ...reviewFields } = audit;
  if (
    digest(reviewFields) !== reviewId ||
    audit.validatedDataHash !==
      digest(r.blocks.events.data!.events.map((e) => e.data))
  )
    throw Error('本地重验记录hash不一致');
  const { input } = await originalInput(db, files, source);
  for (const e of r.blocks.events.data!.events)
    validateMaterialEvent(e.data, input);
  return { record: r, usage: row.usage, usageOwnerId: source.id };
}
