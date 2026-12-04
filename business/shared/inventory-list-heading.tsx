import styles from './inventory-list-heading.module.css';

export function InventoryListHeading({
  title,
  count,
  path,
}: {
  title: string;
  count?: number | null;
  path?: string;
}) {
  return (
    <header className={styles.toolbar}>
      <h3>{title}</h3>
      {count != null && <span>共 {count.toLocaleString('zh-CN')} 条</span>}
      {path && <span className={styles.path}>{path}</span>}
    </header>
  );
}
