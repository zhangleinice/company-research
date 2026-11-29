import { z } from 'zod';
import type {
  MaterialEvent,
  MaterialEventBatch,
  MaterialEventResult,
} from '@company-research/shared';
import { checkResearchJson } from './basic-research-validation';
import type { MaterialEventsInput } from './material-events-input';
const evidence = z
  .object({ paragraphId: z.string(), quote: z.string() })
  .strict();
export const materialEventSchema = z
  .object({
    eventId: z.string().optional(),
    eventType: z.enum([
      'acquisition',
      'financing',
      'restructuring',
      'legalRegulatory',
      'cybersecurity',
      'managementGovernance',
      'listingSecurities',
      'accounting',
      'other',
    ]),
    title: z.string(),
    summary: z.string(),
    nature: z.enum(['fact', 'plan', 'expectation', 'conditional']),
    eventDate: z
      .object({
        value: z.string().nullable(),
        precision: z.enum(['day', 'month', 'year', 'unspecified']),
        description: z.string().nullable(),
        evidence: z.array(evidence),
      })
      .strict(),
    parties: z.array(z.string()),
    financialTerms: z.array(
      z
        .object({
          amount: z.string().nullable(),
          currency: z.string().nullable(),
          description: z.string(),
          evidence: z.array(evidence),
        })
        .strict(),
    ),
    purpose: z.string().nullable(),
    status: z.enum([
      'signed',
      'completed',
      'announced',
      'effective',
      'terminated',
      'pending',
      'other',
      'notDisclosed',
    ]),
    conditions: z.array(z.string()),
    evidence: z.array(evidence),
  })
  .strict();
export const materialEventsSchema = z
  .object({
    events: z.array(materialEventSchema.omit({ eventId: true })),
    noEventsReason: z.string().nullable(),
    noEventsEvidence: z.array(evidence),
  })
  .strict();
export function validateMaterialEvent(
  value: unknown,
  input: MaterialEventsInput,
): MaterialEvent {
  const { eventId: _id, ...data } = checkResearchJson(
    value,
    materialEventSchema,
    input.paragraphs,
  );
  void _id;
  return data;
}
export function validateMaterialBatch(
  value: unknown,
  input: MaterialEventsInput,
): MaterialEventBatch {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('重大事项必须为完整JSON对象');
  const root = value as Record<string, unknown>;
  if (!Array.isArray(root.events)) throw Error('完整响应缺少事件数组，未发布');
  if (root.events.length === 0) {
    if (input.repairTargets?.length)
      throw Error('补充响应不得以空数组丢弃待补充事项');
    const reason = z.string().parse(root.noEventsReason);
    const refs = checkResearchJson(
      root.noEventsEvidence,
      z.array(evidence),
      input.paragraphs,
    );
    return {
      outcome: 'noResearchEvents',
      noEventsReason: reason,
      noEventsEvidence: refs,
      events: [],
    };
  }
  const seen = new Set<string>();
  const events: MaterialEventResult[] = root.events.map((draft, index) => {
    const candidate =
      draft && typeof draft === 'object' && !Array.isArray(draft)
        ? (draft as Record<string, unknown>)
        : {};
    const eventId = input.repairTargets?.length
      ? String(candidate.eventId ?? '')
      : `${input.cacheKey}:${index + 1}`;
    if (
      input.repairTargets?.length &&
      (!input.repairTargets.some((t) => t.eventId === eventId) ||
        seen.has(eventId))
    )
      throw Error(
        '补充事件ID必须属于同一输入中明确的失败事件，不允许改写有效事件',
      );
    seen.add(eventId);
    try {
      return {
        eventId,
        status: 'VALID',
        data: validateMaterialEvent(
          input.repairTargets?.length
            ? draft
            : Object.fromEntries(
                Object.entries(candidate).filter(([key]) => key !== 'eventId'),
              ),
          input,
        ),
        errors: [],
        draft,
      };
    } catch (e) {
      return {
        eventId,
        status: 'INVALID',
        data: null,
        errors: [
          (e instanceof Error ? e.message : '事件校验失败').slice(0, 1500),
        ],
        draft,
      };
    }
  });
  for (const target of input.repairTargets ?? [])
    if (!seen.has(target.eventId))
      events.push({
        eventId: target.eventId,
        status: 'MISSING',
        data: null,
        errors: ['补充响应未返回此事件'],
        draft: target.draft,
      });
  return {
    outcome: 'events',
    noEventsReason: null,
    noEventsEvidence: [],
    events,
  };
}
