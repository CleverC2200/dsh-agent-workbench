import styles from './drill-branch-loading.module.css';
import tableStyles from './table-loading-rows.module.css';

export function TableLoadingRows({
  columns,
  label,
  depth = 0,
  captionOnly = false,
}: {
  columns: number;
  label: string;
  depth?: number;
  captionOnly?: boolean;
}) {
  return (
    <>
      <tr className={tableStyles.captionRow}>
        <td colSpan={columns}>
          <div
            className={styles.caption}
            role="status"
            aria-label={label}
            style={{ paddingInlineStart: 14 + depth * 16 }}
          >
            <i aria-hidden="true" data-loading-dot />
            {label}
          </div>
        </td>
      </tr>
      {!captionOnly &&
        [0, 1, 2].map((row) => (
          <tr key={row} aria-hidden="true" className={tableStyles.row}>
            {Array.from({ length: columns }, (_, column) => (
              <td key={column}>
                <i
                  className={styles.bar}
                  data-skeleton-bar
                  style={{
                    width: column === 0 ? [104, 88, 116][row] : [44, 56, 36][(row + column) % 3],
                    marginInlineStart: column === 0 ? depth * 16 : undefined,
                  }}
                />
              </td>
            ))}
          </tr>
        ))}
    </>
  );
}
