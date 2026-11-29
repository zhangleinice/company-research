import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { configuredModel } from './model-limits';
import { generateFilingResearch } from './filing-research-model';
import type { CheckpointIO } from './generation-checkpoint';
import {
  planMaterialEvents,
  type MaterialEventsInput,
} from './material-events-input';
@Injectable()
export class MaterialEventsModel {
  constructor(private readonly config: ConfigService) {}
  identity() {
    return configuredModel(this.config);
  }
  async generate(
    input: MaterialEventsInput,
    io: CheckpointIO,
    signal: AbortSignal,
    renew: () => Promise<void>,
  ) {
    return generateFilingResearch(
      this.config,
      'materialEvents',
      input,
      planMaterialEvents(this.config, input),
      io,
      signal,
      renew,
    );
  }
}
