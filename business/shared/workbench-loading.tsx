import styles from './workbench-loading.module.css';
import { TableLoadingRows } from './table-loading-rows';

export function DashboardOverviewSkeleton({
  cards = 5,
  compact = false,
}: { cards?: number; compact?: boolean } = {}) {
  return (
    <section
      className={styles.dashboardSkeleton}
      role="status"
      aria-live="polite"
      aria-label="工作台加载中"
    >
      <div className={styles.loadingStatus}>
        <span className={styles.loadingDot} aria-hidden="true" />
        工作台加载中
      </div>
      <div
        className={`${styles.kpiGrid} ${cards === 8 ? styles.wideMetrics : ''} ${compact ? styles.compactMetrics : ''}`}
        aria-hidden="true"
      >
        {Array.from({ length: cards }, (_, key) => key).map((key) => (
          <article className={`${styles.kpiCard} ${styles.skeletonCard}`} key={key}>
            <div>
              <span className={`${styles.skeletonBlock} ${styles.skeletonLabel}`} />
              <span className={`${styles.skeletonBlock} ${styles.skeletonPill}`} />
            </div>
            <span className={`${styles.skeletonBlock} ${styles.skeletonValue}`} />
            <div className={styles.skeletonHelpers}>
              <span className={styles.skeletonBlock} />
              <span className={styles.skeletonBlock} />
            </div>
          </article>
        ))}
      </div>
      <div className={`${styles.summaryBox} ${styles.skeletonSummary}`} aria-hidden="true">
        <span className={`${styles.skeletonBlock} ${styles.skeletonSummaryTitle}`} />
        <span className={styles.skeletonBlock} />
        <span className={`${styles.skeletonBlock} ${styles.skeletonSummaryLine}`} />
      </div>
    </section>
  );
}

export function DashboardTableSkeleton({
  label,
  embedded = false,
}: {
  label: string;
  embedded?: boolean;
}) {
  return (
    <div
      className={`${styles.tableCard} ${styles.tableSkeleton} ${embedded ? styles.embeddedTable : ''}`}
    >
      <table aria-label={label}>
        <tbody>
          <TableLoadingRows columns={8} label={label} />
        </tbody>
      </table>
    </div>
  );
}

export function WorkbenchLoading({
  title,
  cards = 5,
  compact = false,
  embedded = false,
}: {
  title?: string;
  cards?: number;
  compact?: boolean;
  embedded?: boolean;
}) {
  return (
    <section className={`${styles.workbench} ${embedded ? styles.embedded : ''}`} aria-busy="true">
      {title && (
        <header className={styles.header}>
          <h2>{title}</h2>
        </header>
      )}
      <div className={styles.content}>
        <DashboardOverviewSkeleton cards={cards} compact={compact} />
        <DashboardTableSkeleton label="正在读取明细" />
      </div>
    </section>
  );
}
