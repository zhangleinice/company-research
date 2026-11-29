import { Agent } from 'undici';
/** The request AbortSignal remains the total deadline; transport timers must not expire first. */
export const modelTransportTimeouts = (timeoutMs: number) => ({
  headersTimeout: timeoutMs + 1000,
  bodyTimeout: timeoutMs + 1000,
});
export function modelTransport(timeoutMs: number) {
  const dispatcher = new Agent(modelTransportTimeouts(timeoutMs));
  const fetch: typeof globalThis.fetch = (input, init) =>
    globalThis.fetch(input, { ...init, dispatcher } as RequestInit & {
      dispatcher: Agent;
    });
  return { fetch, dispose: () => dispatcher.destroy() };
}

/** Shared one-shot JSON caller for legacy Items and filing-level research. No paid retries. */
export async function jsonModelClient(options: {
  apiKey: string;
  baseURL: string;
  modelId: string;
  timeoutMs: number;
}) {
  const { generateText, Output } = await import('ai');
  const { createOpenAICompatible } = await import('@ai-sdk/openai-compatible');
  const transport = modelTransport(options.timeoutMs);
  try {
    const provider = createOpenAICompatible({
      apiKey: options.apiKey,
      baseURL: options.baseURL,
      name: 'router',
      fetch: transport.fetch,
    });
    return {
      generate: (request: {
        system: string;
        prompt: string;
        maxOutputTokens: number;
        abortSignal: AbortSignal;
      }) =>
        generateText({
          ...request,
          model: provider.chatModel(options.modelId),
          output: Output.json(),
          maxRetries: 0,
        }),
      dispose: transport.dispose,
    };
  } catch (error) {
    await transport.dispose();
    throw error;
  }
}
