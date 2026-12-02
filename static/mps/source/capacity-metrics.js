export const capacityBalanceColumn = '产能结余（吨）';

export const cappedTunnelUtilization = (value) => (value == null ? null : Math.min(value, 1));

export const capacityBalance = (capacity, demand) =>
  capacity == null || demand == null ? null : capacity - demand;
