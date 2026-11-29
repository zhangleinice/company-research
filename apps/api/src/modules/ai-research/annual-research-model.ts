import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ANNUAL_RESEARCH_BLOCKS,
  type AnnualResearchBlock,
} from '@company-research/shared';
import type { CheckpointIO } from './generation-checkpoint';
import { planAnnualInput, type AnnualInput } from './annual-research-input';
import { configuredModel } from './model-limits';
import { generateFilingResearch } from './filing-research-model';
@Injectable()
export class AnnualResearchModel {
  constructor(private readonly config: ConfigService) {}
  identity() {
    return configuredModel(this.config);
  }
  async generate(
    input: AnnualInput,
    io: CheckpointIO,
    signal: AbortSignal,
    renew: () => Promise<void>,
    requested: readonly AnnualResearchBlock[] = ANNUAL_RESEARCH_BLOCKS,
  ) {
    return generateFilingResearch(
      this.config,
      'annualResearch',
      input,
      planAnnualInput(this.config, input, requested),
      io,
      signal,
      renew,
    );
  }
}
