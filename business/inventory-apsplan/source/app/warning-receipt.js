export const feishuReceiptHint =
  '已发送表示飞书接口已受理，尚未确认已读。请在飞书搜索「思念GEA-测试」查看原卡片。';

export const notificationState = (job) =>
  job.status === '已发送' &&
  job.transport === 'shared-feishu-app' &&
  !(typeof job.messageId === 'string' && /^om_[A-Za-z0-9_-]+$/.test(job.messageId))
    ? '待核实'
    : job.status;
