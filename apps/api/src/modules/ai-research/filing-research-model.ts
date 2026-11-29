import {
  BadGatewayException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GenerationCheckpoint,
  digest,
  type CheckpointIO,
  type GenerationAttempt,
} from './generation-checkpoint';
import type { ResearchExecutionInput } from './filing-research-execution';
import { jsonModelClient } from './model-transport';
import { recordResponse, requestTimeoutMs } from './summary-model';
function jsonObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Annual Research不是完整JSON对象');
  return value as Record<string, unknown>;
}

export interface FilingResearchPlan {
  system: string;
  prompt: string;
  paragraphs: { id: string; text: string }[];
  requested: string[];
  maxOutputTokens: number;
  limitsSource: string;
  estimate: unknown;
}
/** Shared single-call transport, capacity plan and checkpoint execution for filing research. */
export async function generateFilingResearch(
  config: ConfigService,
  researchType: 'annualResearch' | 'quarterlyResearch' | 'materialEvents',
  input: ResearchExecutionInput,
  plan: FilingResearchPlan,
  io: CheckpointIO,
  signal: AbortSignal,
  renew: () => Promise<void>,
) {
  const timeoutMs = requestTimeoutMs(config);
  const checkpoint = new GenerationCheckpoint<Record<string, unknown>>(io);
  const requestHash = digest({ prompt: plan.prompt, system: plan.system });
  await checkpoint.prepare(
    {
      ...input.identity,
      cacheKey: input.cacheKey,
      strategy: 'whole-item-v1',
      researchType,
      blocks: plan.requested,
      promptHash: digest(plan.system),
      parameters: { maxOutputTokens: plan.maxOutputTokens, timeoutMs },
      schemaHash: input.identity.validationHash,
    },
    [
      {
        index: 1,
        inputHash: requestHash,
        paragraphIds: plan.paragraphs.map((p) => p.id),
      },
    ],
  );
  const started = Date.now();
  const usage = () => ({
    ...checkpoint.usage(),
    elapsedMs: Date.now() - started,
    maxOutputTokens: plan.maxOutputTokens,
    timeoutMs,
    limitsSource: plan.limitsSource,
    estimate: plan.estimate,
  });
  const cached = await checkpoint.reuse('whole-item', requestHash, jsonObject);
  if (cached) return { value: cached, usage: usage() };
  const key = config.get<string>('ROUTER_API_KEY');
  if (!key) throw new ServiceUnavailableException('后端未配置ROUTER_API_KEY');
  const { APICallError } = await import('ai');
  const transport = await jsonModelClient({
    apiKey: key,
    baseURL: input.identity.provider,
    modelId: input.identity.model,
    timeoutMs,
  });
  let attempt: GenerationAttempt | undefined;
  const timeout = AbortSignal.timeout(timeoutMs);
  let received = false;
  try {
    signal.throwIfAborted();
    await renew();
    attempt = await checkpoint.begin('whole-item', requestHash, null);
    const result = await transport.generate({
      system: plan.system,
      prompt: plan.prompt,
      maxOutputTokens: plan.maxOutputTokens,
      abortSignal: AbortSignal.any([signal, timeout]),
    });
    received = true;
    recordResponse(attempt, result);
    if (result.finishReason !== 'stop')
      throw Error(
        result.finishReason === 'length'
          ? 'OUTPUT_TRUNCATED：统一JSON输出被截断'
          : 'OUTPUT_INCOMPLETE：统一输出未正常完成',
      );
    const value = jsonObject(result.output);
    signal.throwIfAborted();
    await checkpoint.success('whole-item', requestHash, value, attempt);
    return { value, usage: usage() };
  } catch (error) {
    if (!received) recordResponse(attempt, error);
    const status = APICallError.isInstance(error)
      ? error.statusCode
      : undefined;
    const hasResponse =
      received ||
      Boolean(
        error &&
        typeof error === 'object' &&
        'usage' in error &&
        'response' in error,
      );
    const unknown =
      !hasResponse && (timeout.aborted || !status || status >= 500);
    const reason = (
      timeout.aborted
        ? `统一研究请求超时（${timeoutMs / 1000}秒），上游完成状态未知`
        : APICallError.isInstance(error)
          ? `AI平台HTTP ${status ?? '连接失败'}`
          : error instanceof Error
            ? error.message
            : '统一JSON解析失败'
    )
      .replaceAll(key, '[REDACTED]')
      .replace(/sk-[\w-]+/g, '[REDACTED]')
      .slice(0, 700);
    if (attempt && !signal.aborted)
      await checkpoint.failure(
        'whole-item',
        requestHash,
        attempt,
        unknown ? 'unknown' : 'failed',
        reason,
      );
    throw new BadGatewayException({
      message: `${reason}；未自动重试，成功业务块及旧摘要保留；可能已产生费用`,
      usage: usage(),
    });
  } finally {
    await transport.dispose();
  }
}
