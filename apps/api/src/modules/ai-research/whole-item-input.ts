import { configuredModel, confirmedModelLimits } from './model-limits';
import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Paragraph } from './filing-parser';
import {
  ITEM_FOR,
  tokenEstimate,
  type ExtractionKind,
} from './item-extraction';
export const WHOLE_ITEM_STRATEGY = 'whole-item-v1';
export const wholeItemTaskId = (cik: string, item: string) =>
  `${cik}:${item}:whole-item`;
export function maxOutputTokensFor(
  config: ConfigService,
  _kind: ExtractionKind,
) {
  void _kind;
  const identity = configuredModel(config);
  return confirmedModelLimits(config, identity.model, identity.provider)
    .maxOutputTokens;
}
/** No fallback to chunks: unknown service limits fail closed before a paid request. */
export function planWholeItem(
  config: ConfigService,
  kind: ExtractionKind,
  paragraphs: Paragraph[],
  system: string,
  model: string,
  provider: string,
  maxOutputTokens: number,
) {
  const item = ITEM_FOR[kind];
  if (
    !paragraphs.length ||
    paragraphs.some((p) => !p.id.startsWith(item + ':')) ||
    new Set(paragraphs.map((p) => p.id)).size !== paragraphs.length
  )
    throw new Error(`${item}只允许使用自身完整且段落ID唯一的原文`);
  const prefix = `以下是完整${item}原文及段落ID。一次性提取预定义结构，保留有依据的信息及逐字引用，不补充未披露内容。\n`;
  const prompt = prefix + JSON.stringify(paragraphs);
  const estimate = tokenEstimate(system + '\n' + prefix, paragraphs);
  const limits = confirmedModelLimits(config, model, provider);
  const inputLimit = Math.min(
    limits.maxInputTokens,
    limits.contextWindow - maxOutputTokens,
  );
  if (
    maxOutputTokens > limits.maxOutputTokens ||
    estimate.utf8TokenUpperBound > inputLimit
  )
    throw new ServiceUnavailableException(
      `完整${item}请求超过已确认的上下文／输入／输出限制，未发送请求或截断原文（保守输入上界${estimate.utf8TokenUpperBound} Token，输出预算${maxOutputTokens} Token）`,
    );
  return {
    item,
    chunks: [paragraphs],
    prompt,
    mode: 'whole-item' as const,
    estimate,
    limitsSource: limits.source,
    confirmedInputLimit: inputLimit,
  };
}
