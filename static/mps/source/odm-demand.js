export const odmDemandLabel = 'ODM外部供应';

export function odmDemandText({ value, known }, numberText) {
  if (value !== null) return numberText(value);
  return known ? `已知${numberText(known)} · 部分待补` : '待补';
}

export function odmDemandFooter(demand, column, numberText) {
  return demand
    ? { label: odmDemandLabel, column, value: odmDemandText(demand, numberText) }
    : null;
}
