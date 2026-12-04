import styles from '../inventory-aqkc/source/inventory-light-plugins/src/dsh-ui/workbench-loading.module.css';

export function TableLoadingRows({ columns, label }: { columns: number; label: string }) {
  return (
    <>
      {Array.from({ length: 5 }, (_, row) => (
        <tr key={row}>
          {Array.from({ length: columns }, (_, column) => (
            <td key={column}>
              <span
                role={row === 0 && column === 0 ? 'status' : undefined}
                aria-label={row === 0 && column === 0 ? label : undefined}
                aria-hidden={row !== 0 || column !== 0}
                className={
                  styles.skeletonBlock +
                  ' ' +
                  (column ? styles.skeletonTableCell : styles.skeletonTablePrimary)
                }
              />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}
