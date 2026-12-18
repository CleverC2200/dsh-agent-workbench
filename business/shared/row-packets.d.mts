export function rowPacketSql(
  sql: string,
  columns: string[],
  order: string[],
  packetSize?: number,
): string;
export function unpackRowPackets(
  packets: Record<string, unknown>[],
  columns: string[],
  keyFields: string[],
  maxRows?: number,
  packetSize?: number,
): Record<string, string | null>[];
