import { checkResearchJson } from './basic-research-validation';
import { BUSINESS_MODEL_TOPICS } from '@company-research/shared';
import { z } from 'zod';
import type { ExtractionKind } from './item-extraction';
import { ITEM_FOR } from './item-extraction';
import type { Paragraph } from './filing-parser';
import { capitalInformationSchema } from './capital-information';
export const TOPICS = {
  business: BUSINESS_MODEL_TOPICS,
  mda: ['经营表现与变化原因', '资金使用与重大决策', '未来经营重点与趋势'],
  risks: ['重大风险'],
  management: [
    '经营表现与变化原因',
    '资金使用与重大决策',
    '未来经营重点与趋势',
    '重大风险',
  ],
} as const;
export type SummaryKind = keyof typeof TOPICS;
export const summarySchema = z
  .object({
    groups: z.array(
      z
        .object({
          topic: z.string(),
          findings: z.array(
            z
              .object({
                kind: z.enum(['公司披露的事实', '管理层观点', 'AI 推断']),
                text: z.string(),
                businessName: z.string().optional(),
                offering: z.string().optional(),
                monetization: z.string().optional(),
                evidence: z.array(
                  z
                    .object({
                      paragraphId: z.string(),
                      quote: z.string(),
                    })
                    .strict(),
                ),
              })
              .strict(),
          ),
        })
        .strict(),
    ),
  })
  .strict();
export const businessSummarySchema = summarySchema.extend({
  groups: z.array(summarySchema.shape.groups.element).length(3),
});
const managementSummarySchema = summarySchema.extend({
  capitalAllocation: capitalInformationSchema.optional(),
});
const mdaSummarySchema = managementSummarySchema.extend({
  groups: z.array(summarySchema.shape.groups.element).length(3),
});
const riskFindingSchema =
  summarySchema.shape.groups.element.shape.findings.element.extend({
    riskType: z.string(),
    impact: z.string().nullable(),
  });
export const riskSummarySchema = z
  .object({
    groups: z
      .array(
        z
          .object({
            topic: z.literal('重大风险'),
            findings: z.array(riskFindingSchema),
          })
          .strict(),
      )
      .length(1),
  })
  .strict();
/** Annual extraction has no finding-count quota; legacy policies remain unchanged. */
export const annualBusinessSchema = businessSummarySchema.extend({
  groups: z
    .array(
      summarySchema.shape.groups.element.extend({
        findings: z.array(
          summarySchema.shape.groups.element.shape.findings.element.extend({
            kind: z.enum(['公司披露的事实', '管理层观点']),
          }),
        ),
      }),
    )
    .length(3),
});
export const annualRiskSchema = riskSummarySchema.extend({
  groups: z
    .array(
      riskSummarySchema.shape.groups.element.extend({
        findings: z.array(
          riskFindingSchema
            .omit({ businessName: true, offering: true, monetization: true })
            .extend({
              kind: z.enum(['公司披露的事实', '管理层观点']),
            }),
        ),
      }),
    )
    .length(1),
});
export function validateItemSummary(
  value: unknown,
  kind: ExtractionKind,
  paragraphs: Paragraph[],
  requireCapital = false,
) {
  if (paragraphs.some((p) => !p.id.startsWith(ITEM_FOR[kind] + ':')))
    throw Error('Item输入边界不匹配');
  const schema =
    kind === 'business'
      ? businessSummarySchema
      : kind === 'risks'
        ? riskSummarySchema
        : mdaSummarySchema;
  const result = checkResearchJson(value, schema, paragraphs);
  if (requireCapital && kind === 'mda' && !('capitalAllocation' in result))
    throw Error('JSON缺少必要字段capitalAllocation');
  return result;
}
export function validateSummary(
  value: unknown,
  kind: SummaryKind,
  paragraphs: Paragraph[],
  requireCapital = false,
  unlimited = false,
) {
  const schema =
    kind === 'business'
      ? unlimited
        ? annualBusinessSchema
        : businessSummarySchema
      : kind === 'risks'
        ? riskSummarySchema
        : managementSummarySchema;
  const result = checkResearchJson(value, schema, paragraphs);
  if (requireCapital && !('capitalAllocation' in result))
    throw Error('JSON缺少必要字段capitalAllocation');
  return result;
}
