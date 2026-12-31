const quantity = (value: unknown) =>
  typeof value === 'number' || (typeof value === 'string' && value.trim())
    ? Number.isFinite(Number(value))
      ? Number(value)
      : 0
    : 0;

export function plannedTurnover(
  rows: Record<string, unknown>[],
  month: string,
  includeTransfer: boolean,
) {
  const sum = (field: string) => rows.reduce((total, row) => total + quantity(row[field]), 0);
  const calendar = /^(20\d{2})-(0[1-9]|1[0-2])(?:-01)?$/.exec(month);
  const days = calendar
    ? new Date(Date.UTC(Number(calendar[1]), Number(calendar[2]), 0)).getUTCDate()
    : 0;
  const planned = sum('forecast_plan_count');
  const salesCovered = sum('sales_plan_count');
  const transferCovered = sum('transfer_plan_count');
  const covered = includeTransfer ? Math.min(salesCovered, transferCovered) : salesCovered;
  const complete = planned > 0 && covered === planned;
  const forecastQuantity = complete
    ? sum('sales_plan_qty') + (includeTransfer ? 0.5 * sum('transfer_out_plan_qty') : 0)
    : sum(includeTransfer ? 'transfer_plan_covered' : 'sales_plan_covered');
  const demand =
    covered > 0 && days > 0 && (complete || forecastQuantity > 0) ? forecastQuantity / days : null;
  const inventory = complete
    ? sum('forecast_stock_qty')
    : sum(includeTransfer ? 'transfer_stock_covered' : 'sales_stock_covered');
  const shipmentDaily = rows.some(
    (row) =>
      row.review_turn_daily != null &&
      String(row.review_turn_daily).trim() &&
      Number.isFinite(Number(row.review_turn_daily)),
  )
    ? sum('review_turn_daily')
    : null;
  const nationalDaily =
    planned > 0 &&
    rows.every((row) => {
      if (!quantity(row.forecast_plan_count)) return true;
      const daily = row.national_ship_daily;
      return (
        daily != null &&
        String(daily).trim() !== '' &&
        Number.isFinite(Number(daily)) &&
        Number(daily) >= 0
      );
    })
      ? sum('national_ship_daily')
      : null;
  const nationalOutbound =
    days > 0 && planned > 0 && salesCovered === planned && nationalDaily !== null
      ? (sum('sales_plan_qty') / days + nationalDaily) / 2
      : null;
  const transferOutbound =
    planned > 0 &&
    sum('transfer_outbound_count') === planned &&
    rows.every(
      (row) =>
        !quantity(row.forecast_plan_count) ||
        (row.transfer_daily_outbound != null && row.daily_demand != null),
    )
      ? sum('transfer_daily_outbound')
      : null;
  const outbound = includeTransfer ? transferOutbound : nationalOutbound;
  const reviewDaily = includeTransfer
    ? transferOutbound === null
      ? null
      : 2 * transferOutbound - sum('daily_demand')
    : nationalDaily;
  return {
    shipmentDaily,
    reviewDaily,
    inventory,
    demand,
    turn:
      demand !== null && demand > 0 && sum('forecast_stock_count') > 0 && inventory >= 0
        ? inventory / demand
        : null,
    outbound,
    target:
      outbound !== null && outbound > 0 && sum('target_count') > 0
        ? sum('target') / outbound
        : null,
    covered,
    planned,
  };
}
