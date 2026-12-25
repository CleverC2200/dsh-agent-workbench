import { evaluationResult } from './evaluation-result.js';
import { buildMpsWorkflow, preparePlanEvaluation } from './workflow-inputs.js';

let completePlan;
self.onmessage = ({ data }) => {
  try {
    if (completePlan) {
      self.postMessage({ result: evaluationResult(completePlan(data.annual)) });
      return;
    }
    if (data.planOnly) {
      completePlan = preparePlanEvaluation(
        data.draft,
        data.relations,
        data.shipment,
        data.evaluation,
        data.categorySources,
      );
      if (!data.waitForAnnual)
        self.postMessage({ result: evaluationResult(completePlan(data.evaluation.annual)) });
      return;
    }
    self.postMessage({
      result: buildMpsWorkflow(data.draft, data.relations, data.shipment, data.evaluation),
    });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
