import { forwardRef, type ComponentProps, type ReactNode } from "react";
import { Table, TableCell } from "@/components/ui/table";
import { cn } from "@/lib/utils";

/**
 * A table that becomes one card per row on phones (below 768px; CSS in styles.css). Use it for
 * every list table. Give each cell a `label` (its column name), except the row's title cell,
 * which leads the card, and the actions cell (`actions`), which goes to the card's corner.
 */
export const StackedTable = forwardRef<HTMLTableElement, ComponentProps<typeof Table>>(
  (props, ref) => <Table ref={ref} data-stack="" {...props} />,
);
StackedTable.displayName = "StackedTable";

/** A cell of a `StackedTable`. Its children are wrapped so they stay together beside the label. */
export function StackedCell({
  label,
  actions,
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof TableCell>, "children"> & {
  /** The column name shown beside the value on phones. Leave out for the title cell. */
  label?: string;
  /** The row's menu or buttons: top-right of the card on phones. */
  actions?: boolean;
  children?: ReactNode;
}) {
  return (
    <TableCell
      data-label={label}
      data-actions={actions ? "" : undefined}
      className={cn(className)}
      {...props}
    >
      {label ? <div className="min-w-0">{children}</div> : children}
    </TableCell>
  );
}
