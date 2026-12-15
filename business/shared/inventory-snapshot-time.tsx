import React from 'react';

export function InventorySnapshotTime({ day }: { day: string }) {
  return <time dateTime={day + 'T09:00:00+08:00'}>{day} 09:00</time>;
}
