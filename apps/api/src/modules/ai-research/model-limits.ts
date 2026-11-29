import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { z } from 'zod';
const limitsSchema = z
  .object({
    model: z.string().min(1),
    provider: z.string().url(),
    contextWindow: z.number().int().positive(),
    maxInputTokens: z.number().int().positive(),
    maxOutputTokens: z.number().int().positive(),
    byteFallbackTokenizer: z.literal(true),
    source: z.string().min(1),
    maxWholeInputTokens: z.number().int().positive().optional(),
    wholeOutputBudgetValidated: z.boolean().optional(),
  })
  .strict();
export function providerIdentity(value: string) {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !['http:', 'https:'].includes(url.protocol)
  )
    throw new ServiceUnavailableException('AI服务地址不得包含凭据或查询参数');
  return url.origin + url.pathname.replace(/\/$/, '');
}
export function configuredModel(config: ConfigService) {
  return {
    model: config.get<string>('AI_MODEL') || 'gpt-6.1-sol',
    provider: providerIdentity(
      config.get<string>('ROUTER_BASE_URL') || 'https://api.router.ai/v1',
    ),
  };
}
export function confirmedModelLimits(
  config: ConfigService,
  model: string,
  provider: string,
) {
  let value: unknown;
  try {
    value = JSON.parse(
      config.get<string>('AI_MODEL_LIMITS_JSON') ??
        config.get<string>('AI_ITEM_LIMITS_JSON') ??
        'null',
    );
  } catch {
    value = null;
  }
  const result = limitsSchema.safeParse(value);
  if (!result.success)
    throw new ServiceUnavailableException(
      '模型及服务商容量未核实：请配置AI_MODEL_LIMITS_JSON，未发送AI请求',
    );
  const limits = result.data;
  if (
    limits.model !== model ||
    providerIdentity(limits.provider) !== providerIdentity(provider)
  )
    throw new ServiceUnavailableException('已核实容量与当前模型或服务商不匹配');
  return limits;
}
