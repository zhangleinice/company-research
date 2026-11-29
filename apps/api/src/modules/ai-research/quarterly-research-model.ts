import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  QUARTERLY_RESEARCH_BLOCKS,
  type QuarterlyResearchBlock,
} from '@company-research/shared';
import type { CheckpointIO } from './generation-checkpoint';
import { generateFilingResearch } from './filing-research-model';
import { configuredModel } from './model-limits';
import {
  planQuarterlyInput,
  type QuarterlyInput,
} from './quarterly-research-input';
@Injectable()
export class QuarterlyResearchModel {
  constructor(private readonly config: ConfigService) {}
  identity() {
    return configuredModel(this.config);
  }
  async generate(
    input: QuarterlyInput,
    io: CheckpointIO,
    signal: AbortSignal,
    renew: () => Promise<void>,
    requested: readonly QuarterlyResearchBlock[] = QUARTERLY_RESEARCH_BLOCKS,
  ) {
    return generateFilingResearch(
      this.config,
      'quarterlyResearch',
      input,
      planQuarterlyInput(this.config, input, requested),
      io,
      signal,
      renew,
    );
  }
}
