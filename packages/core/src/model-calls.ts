import { errorMessage } from "./errors.ts";
import type { LocalModel, ModelCall, Services } from "./ports.ts";

/** The same model, with every answer and failure written down. Every caller asks for JSON, so that is what is checked. */
export function measured(model: LocalModel, services: Services, purpose: string): LocalModel {
  const record = (call: Omit<ModelCall, "id" | "at" | "purpose">) =>
    services.uow.run((tx) => tx.modelCalls.insert({ id: services.ids.next(), at: services.clock.now(), purpose, ...call }));
  return {
    testedVersion: model.testedVersion,
    version: () => model.version(),
    listModels: () => model.listModels(),
    loadedModels: () => model.loadedModels(),
    describe: (name) => model.describe(name),
    unload: (name) => model.unload(name),
    async chat(request, signal) {
      try {
        const answer = await model.chat(request, signal);
        let formatOk = true;
        try { JSON.parse(answer.content); } catch { formatOk = false; }
        record({ model: request.model, ...answer.timings, inputTokens: answer.usage.inputTokens, outputTokens: answer.usage.outputTokens, formatOk, error: null });
        return answer;
      } catch (error) {
        // A cancelled call says nothing about the model, and on shutdown the database is closing.
        if (!signal.aborted) record({ model: request.model, loadMs: 0, promptMs: 0, evalMs: 0, inputTokens: 0, outputTokens: 0, formatOk: false, error: errorMessage(error).slice(0, 300) });
        throw error;
      }
    },
  };
}
