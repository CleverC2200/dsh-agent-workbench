export function MesProductionCutoff({ day }: { day?: string }) {
  return day && day !== '—' ? (
    <>
      MES 截至 <time dateTime={day}>{day}</time>
    </>
  ) : (
    'MES 生产日待更新'
  );
}
