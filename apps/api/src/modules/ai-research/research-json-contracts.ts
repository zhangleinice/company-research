import { z } from 'zod';
export const researchEvidenceSchema = z.object({
  paragraphId: z.string(),
  quote: z.string(),
});
const periodLeaf = z.object({
  basis: z.enum(['quarter', 'yearToDate', 'other', 'asOf', 'event', 'mixed']),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  label: z.string(),
  evidence: z.array(researchEvidenceSchema).optional(),
  support: z
    .array(
      z.object({
        evidence: researchEvidenceSchema,
        subject: z.string(),
        value: z.string(),
        text: z.string(),
      }),
    )
    .optional(),
});
export const periodSchema = periodLeaf.extend({
  components: z.array(periodLeaf.extend({ text: z.string() })).optional(),
});
