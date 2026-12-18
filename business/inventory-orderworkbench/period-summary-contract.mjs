export const workbenchPeriodPacketSize = 256;
export const provinceMonths = ['month', 'yearMonth', 'previousMonth'];
export const provinceKeys = ['period_index', 'region', 'province'];
export const provinceColumns = {
  orders: [
    ...provinceKeys,
    'demand',
    'shortage',
    'sample_demand',
    'sample_shortage',
    'sample_records',
    'records',
    'invalid',
  ],
  ontime: [...provinceKeys, 'numerator', 'denominator', 'pending'],
};
export const provinceWindows = provinceMonths
  .map(
    (_, index) =>
      `SELECT ${index} AS period_index,:gea_p${2 * index + 1} AS start_date,:gea_p${2 * index + 2} AS end_date`,
  )
  .join(' UNION ALL ');
export const inProvinceMonths = (field) =>
  '(' +
  provinceMonths
    .map((_, index) => `(${field}>=:gea_p${2 * index + 1} AND ${field}<:gea_p${2 * index + 2})`)
    .join(' OR ') +
  ')';
export const workbenchDirectorPeriodColumns = [
  'period_index',
  'base',
  'sku',
  'director',
  'director_value',
  'item_value',
];
