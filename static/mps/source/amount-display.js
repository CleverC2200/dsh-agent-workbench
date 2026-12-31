import Decimal from 'decimal.js';

const Money = Decimal.clone({ precision: 80, rounding: Decimal.ROUND_HALF_UP });

export function amountUnit(values) {
  let count = 0;
  let over = 0;
  for (const value of values) {
    if (
      typeof value === 'number'
        ? !Number.isFinite(value)
        : typeof value !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(value)
    )
      continue;
    count++;
    if (new Money(value).gt(100000)) over++;
  }
  return count > 0 && over * 2 >= count ? '万元' : '元';
}

export function displayAmount(value, unit) {
  if (value == null || value === '') return '待补';
  const yuan = new Money(value);
  const rounded = (unit === '万元' ? yuan.div(10000) : yuan).toDecimalPlaces(2);
  return rounded.isZero() ? '0.00' : rounded.toFixed(2);
}

export function displayAmountPair(first, second, unit) {
  const left = displayAmount(first, unit);
  const right = displayAmount(second, unit);
  return second == null
    ? `${left}${first == null ? '' : unit}、${right}`
    : `${left}、${right}${unit}`;
}

export function demandAmountUnit(amounts, categories, breakdown, company) {
  const budgets = [...categories]
    .map((category) => breakdown.categories.get(category)?.budget)
    .filter((value) => value != null);
  const comparisons = amounts.rows
    .slice(1)
    .flatMap((row) => [
      row.initial.amount ?? row.initial.knownAmount,
      row.final.amount ?? row.final.knownAmount,
      row.generatedAmount ?? row.generatedKnown,
      row.difference,
    ]);
  return amountUnit([...(budgets.length ? budgets : [company?.budget]), ...comparisons]);
}
