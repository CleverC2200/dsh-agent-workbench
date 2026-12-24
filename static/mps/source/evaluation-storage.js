import { encodeLocalDrafts } from './local-draft.js';

export function evaluationInputs(draft) {
  try {
    return JSON.stringify(encodeLocalDrafts([draft], draft.id).drafts[0]);
  } catch {
    return null;
  }
}

export function sameEvaluationDraft(previous, current) {
  if (previous === current) return true;
  return Object.keys({ ...previous, ...current }).every((key) => {
    if (
      previous[key] === current[key] ||
      ['productPrices', 'reportAmounts', 'demandImports'].includes(key)
    )
      return true;
    if (key !== 'adjustments') return false;
    return ['categoryDemand', 'quantities', 'shares'].every((field) => {
      const left = previous.adjustments?.[field];
      const right = current.adjustments?.[field];
      return left === right || (!left?.length && !right?.length);
    });
  });
}

export function matchesEvaluationInputs(saved, draft) {
  const current = evaluationInputs(draft);
  if (!saved || !current) return false;
  if (saved === current) return true;
  const comparable = (state) => {
    delete state.demandImportMode;
    delete state.demandImports;
    state.adjustments.history = state.adjustments.history.filter(
      (item) => item.action !== 'import',
    );
    return JSON.stringify(state);
  };
  try {
    const previous = JSON.parse(saved);
    if (previous.demandImports?.length && previous.demandImportMode !== 'comparison') return false;
    return comparable(previous) === comparable(JSON.parse(current));
  } catch {
    return false;
  }
}

export function useMpsEvaluation(react, view, draft, scopeGeneration, active) {
  const scope = JSON.stringify([scopeGeneration, draft.id, draft.month]);
  const version = { id: draft.id, month: draft.month };
  const activeScope = react.useRef(scope);
  activeScope.current = scope;
  const [state, setState] = react.useState(null);
  const current = state?.scope === scope ? state : null;
  const loading = active && !current && view.hasEvaluationStorage();
  react.useEffect(() => {
    if (!loading) return;
    let reading = true;
    void view.evaluationRequest({ operation: 'read', version }).then(
      (snapshot) => {
        if (!reading) return;
        const report = snapshot?.result.plan.capacityReport;
        const legacyReport =
          report &&
          (report.seriesDayStep !== 0.5 ||
            !Array.isArray(report.tunnelSeries) ||
            !report.productDetails?.every((row) => Array.isArray(row.equipment)));
        const result = legacyReport
          ? {
              ...snapshot.result,
              plan: { ...snapshot.result.plan, capacityReport: undefined },
            }
          : snapshot?.result;
        setState((previous) =>
          previous?.scope === scope
            ? previous
            : {
                scope,
                evaluation: snapshot
                  ? { ...snapshot, result, draft, scopeGeneration, restored: true }
                  : null,
                error: legacyReport ? '上次评估由旧版生成，重新评估后可查看产能明细。' : undefined,
              },
        );
      },
      (error) => {
        if (reading && error.name !== 'AbortError')
          setState((previous) =>
            previous?.scope === scope ? previous : { scope, error: '读取上次评估结果失败' },
          );
      },
    );
    return () => {
      reading = false;
    };
  }, [scope, view, loading]);
  const save = async (evaluation) => {
    let error;
    try {
      if (view.hasEvaluationStorage()) {
        const { plan, categoryComputation } = evaluation.result;
        await view.evaluationRequest({
          operation: 'write',
          version,
          snapshot: {
            format: 1,
            at: evaluation.at,
            inputs: evaluationInputs(evaluation.draft),
            result: { plan, categoryComputation: { festival: categoryComputation?.festival } },
          },
        });
      }
    } catch (failure) {
      if (failure.name === 'AbortError') return;
      error = '本次评估结果未能保存，请先下载结果';
    }
    if (activeScope.current === scope) setState({ scope, evaluation, error });
  };
  return { evaluation: current?.evaluation, save, error: current?.error, loading };
}
