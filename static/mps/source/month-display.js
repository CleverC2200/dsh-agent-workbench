export function displayMonth(value) {
  if (typeof value !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return value;
  return `${value.slice(2, 4)}-${Number(value.slice(5))}`;
}

export function displayPeriod(value) {
  return typeof value === 'string'
    ? value.replace(/(?<![\d-])\d{4}-\d{2}(?![\d-])/g, displayMonth)
    : value;
}

export function displayMonthCell(column, value) {
  return typeof column === 'string' &&
    /(?:月份|年月|期间|来源月|评估月|基月|需求月|计划月|所属月)$/.test(column)
    ? displayPeriod(value)
    : value;
}
