import type { useTableData } from '../hooks/useTableData';

type TableModel = ReturnType<typeof useTableData>;

export function tableGridProps(model: TableModel, editable: boolean) {
  return {
    readOnly: !editable,
    displayCells: model.displayCells,
    cells: model.cells,
    visibleRowIndices: model.visibleRowIndices,
    sort: model.sort,
    filters: model.filters,
    onCellChange: model.updateCell,
    onExpandAndSetCell: model.expandAndSetCell,
    onFillRange: model.fillRange,
    onDeleteRange: model.deleteRange,
    onCopyCells: model.copyCells,
    onCutCells: model.cutCells,
    onPasteCells: model.pasteCells,
    cutRange: model.cutRange,
    onClearCut: model.clearCut,
    onSort: model.setSort,
    onFilter: model.setFilter,
    onUndo: model.undo,
    onRedo: model.redo,
    columnWidths: model.columnWidths,
    onColumnResize: editable ? model.setColumnWidth : undefined,
  };
}

export function notebookTableGridProps(model: TableModel, editable: boolean) {
  return {
    ...tableGridProps(model, editable),
    onPaste: model.pasteCSV,
    onPasteHTML: model.pasteHTMLTable,
    rowHeights: model.rowHeights,
    columnLabels: model.columnLabels,
    showColumnLabels: model.columnLabels.length > 0,
    onRowResize: editable ? model.setRowHeight : undefined,
    onColumnLabelChange: editable ? model.setColumnLabel : undefined,
    onCellFormat: editable ? model.setCellFormat : undefined,
  };
}

export function tableToolbarProps(model: TableModel) {
  const { rows, cols, removeRow, removeColumn } = model;
  return {
    rows,
    cols,
    onAddRow: model.addRow,
    onRemoveRow: () => removeRow(rows - 1),
    onAddColumn: model.addColumn,
    onRemoveColumn: () => removeColumn(cols - 1),
    onExportCSV: model.exportCSV,
    onCopyToClipboard: model.copyToClipboard,
    onReplaceTable: model.replaceTableFromClipboard,
  };
}
