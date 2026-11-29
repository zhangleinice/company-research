import { checkResearchJson } from './basic-research-validation';
import { z } from 'zod';
import type {
  CapitalAllocationInformation,
  SecEvidence,
} from '@company-research/shared';
import type { Paragraph } from './filing-parser';
const evidence = z.array(
  z.object({ paragraphId: z.string(), quote: z.string() }).strict(),
);

const note = z
  .object({
    text: z.string(),
    kind: z.enum(['fact', 'plan', 'risk']),
    activityType: z
      .enum([
        'actualFinancing',
        'creditFacility',
        'commercialPaperProgram',
        'debtBalance',
        'plan',
        'other',
      ])
      .optional(),
    evidence,
  })
  .strict();
const notes = z.array(note);
const event = z
  .object({
    targetName: z.string(),
    transactionDate: z
      .object({
        value: z.string(),
        precision: z.enum(['year', 'month', 'day']),
        type: z.enum([
          'agreement',
          'announcement',
          'completion',
          'termination',
          'expectedCompletion',
        ]),
        evidence,
      })
      .strict()
      .nullable(),
    transactionValue: z
      .object({
        rawText: z.string(),
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/)
          .nullable(),
        scope: z.enum(['cash', 'total', 'cashPlusDebt', 'unknown']),
        evidence,
      })
      .strict()
      .nullable(),
    acquisitionPurpose: note.nullable(),
    transactionStatus: z.enum([
      'announced',
      'pending',
      'completed',
      'terminated',
      'unknown',
    ]),
    considerationType: z.enum([
      'cash',
      'stock',
      'cashAndStock',
      'cashPlusDebt',
      'other',
      'unknown',
    ]),
    evidence,
  })
  .strict();
export const capitalInformationSchema = z
  .object({
    version: z.literal(1),
    coverage: z.enum(['complete', 'partial']),
    coverageReason: z.string().nullable(),
    reinvestment: z
      .object({
        investmentAreas: notes,
        investmentPurposes: notes,
        investmentPlans: notes,
        investmentRisks: notes,
      })
      .strict(),
    acquisitions: z.object({ events: z.array(event) }).strict(),
    debtAndFinancing: z
      .object({
        financingActivities: notes,
        financingPurposes: notes,
        financingTerms: notes,
        financingRisks: notes,
      })
      .strict(),
  })
  .strict();
export const annualCapitalInformationSchema = capitalInformationSchema.extend({
  reinvestment: z
    .object({
      investmentAreas: z.array(note),
      investmentPurposes: z.array(note),
      investmentPlans: z.array(note),
      investmentRisks: z.array(note),
    })
    .strict(),
  acquisitions: z.object({ events: z.array(event) }).strict(),
  debtAndFinancing: z
    .object({
      financingActivities: z.array(note),
      financingPurposes: z.array(note),
      financingTerms: z.array(note),
      financingRisks: z.array(note),
    })
    .strict(),
});
export function emptyCapitalInformation(): CapitalAllocationInformation {
  return {
    version: 1,
    coverage: 'complete',
    coverageReason: null,
    reinvestment: {
      investmentAreas: [],
      investmentPurposes: [],
      investmentPlans: [],
      investmentRisks: [],
    },
    acquisitions: { events: [] },
    debtAndFinancing: {
      financingActivities: [],
      financingPurposes: [],
      financingTerms: [],
      financingRisks: [],
    },
  };
}
export function capitalEvidence(
  data: CapitalAllocationInformation,
): SecEvidence[] {
  return [
    ...Object.values(data.reinvestment).flat(),
    ...Object.values(data.debtAndFinancing).flat(),
  ]
    .flatMap((n) => n.evidence)
    .concat(
      data.acquisitions.events.flatMap((e) => [
        ...e.evidence,
        ...(e.transactionDate?.evidence ?? []),
        ...(e.transactionValue?.evidence ?? []),
        ...(e.acquisitionPurpose?.evidence ?? []),
      ]),
    );
}
export function validateCapitalInformation(
  value: unknown,
  paragraphs: Paragraph[],
  unlimited = false,
): CapitalAllocationInformation {
  return checkResearchJson(
    value,
    unlimited ? annualCapitalInformationSchema : capitalInformationSchema,
    paragraphs,
  ) as CapitalAllocationInformation;
}
// Exact duplicate records only. Do not infer aliases, dates or transaction meaning.
function uniqueRecords<T extends { evidence: SecEvidence[] }>(
  values: T[],
): T[] {
  const withoutRefs = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(withoutRefs)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v)
              .filter(([k]) => k !== 'evidence')
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, child]) => [k, withoutRefs(child)]),
          )
        : v;
  const unique = new Map<string, T>();
  for (const v of values) {
    const key = JSON.stringify(withoutRefs(v)),
      prior = unique.get(key);
    if (!prior) unique.set(key, structuredClone(v));
    else
      prior.evidence = [
        ...new Map(
          [...prior.evidence, ...v.evidence].map((e) => [JSON.stringify(e), e]),
        ).values(),
      ];
  }
  return [...unique.values()];
}
export function mergeCapitalInformation(
  parts: CapitalAllocationInformation[],
  paragraphs: Paragraph[],
): CapitalAllocationInformation {
  const result = emptyCapitalInformation();
  for (const part of parts) {
    if (part.coverage === 'partial') {
      result.coverage = 'partial';
      result.coverageReason = part.coverageReason;
    }
    for (const group of ['reinvestment', 'debtAndFinancing'] as const)
      for (const key of Object.keys(result[group])) {
        const target = result[group] as Record<string, unknown[]>;
        target[key].push(...(part[group] as Record<string, unknown[]>)[key]);
      }
    result.acquisitions.events.push(...part.acquisitions.events);
  }
  for (const group of ['reinvestment', 'debtAndFinancing'] as const)
    for (const key of Object.keys(result[group])) {
      const target = result[group] as Record<
        string,
        { evidence: SecEvidence[] }[]
      >;
      target[key] = uniqueRecords(target[key]);
    }
  result.acquisitions.events = uniqueRecords(result.acquisitions.events);
  return validateCapitalInformation(result, paragraphs);
}
