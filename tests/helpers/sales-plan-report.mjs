export function reportBatchFixture(client) {
  return {
    invoke: async ({ plans, signal }) =>
      Promise.all(
        plans.map(async (request) => {
          const { planId, versionId } = request;
          let skus;
          try {
            skus = await client.versionSkus.invoke({ versionId, signal });
            signal.throwIfAborted();
            const facts = (await client.reportFacts?.invoke({ ...request, signal })) ?? {};
            return { planId, versionId, status: 'complete', skus, facts };
          } catch (error) {
            if (
              skus &&
              [
                'ROW_SCOPE_DENIED',
                'RETURN_SCOPE_INCOMPATIBLE',
                'NO_RETURN_COLUMN_ALLOWED',
              ].includes(error.code)
            )
              return { planId, versionId, status: 'restricted', skus };
            if (error.status === 403 || error.code === 'SALES_PLAN_FORBIDDEN')
              return { planId, versionId, status: 'denied' };
            throw error;
          }
        }),
      ),
  };
}
