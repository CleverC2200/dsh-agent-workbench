import { evaluationResult } from './evaluation-result.js';
import { buildMpsWorkflow } from './workflow-inputs.js';

self.onmessage = ({ data }) => {
  try {
    const result = buildMpsWorkflow(data.draft, data.relations, data.shipment, data.evaluation);
    self.postMessage({ result: data.planOnly ? evaluationResult(result) : result });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
