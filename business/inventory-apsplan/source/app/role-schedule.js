export const monitorScheduleLabel = function (v) {
  const t = v.time || '09:00';
  switch (v.frequency) {
    case 'daily':
      return '每天 ' + t;
    case 'workdays':
      return '周一至周五 ' + t;
    case 'weekly':
      return (
        '每周 ' +
        (v.days || [])
          .map((d) => '周' + ['一', '二', '三', '四', '五', '六', '日'][Number(d) - 1])
          .join('、') +
        ' ' +
        t
      );
    case 'monthly':
      return '每月 ' + v.monthday + ' 日 ' + t;
    case 'interval':
      return '每隔 ' + v.interval + ' 小时';
    default:
      return '未设置';
  }
};
