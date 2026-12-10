import type { DragEvent } from "react";

// Native HTML5 drag-and-drop props for one row of a reorderable list.
// ids = the list's current order; onReorder gets the new order.
// The dragged id rides in dataTransfer, so no component state is needed;
// a drop from another list (id not in ids) is ignored.
export function dragProps(id: string, ids: string[], onReorder: (ids: string[]) => void) {
  return {
    draggable: true,
    onDragStart: (e: DragEvent) => {
      e.stopPropagation();
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", id);
    },
    onDragOver: (e: DragEvent) => e.preventDefault(),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const next = moveId(ids, e.dataTransfer.getData("text/plain"), id);
      if (next) onReorder(next);
    },
  };
}

// Moves `from` onto `to`'s slot: dragging down lands after `to`, dragging up lands before it.
export function moveId(ids: string[], from: string, to: string): string[] | null {
  const fromIdx = ids.indexOf(from);
  const toIdx = ids.indexOf(to);
  if (fromIdx === -1 || toIdx === -1 || from === to) return null;
  const next = ids.filter((x) => x !== from);
  next.splice(next.indexOf(to) + (fromIdx < toIdx ? 1 : 0), 0, from);
  return next;
}

export const DRAG_HANDLE_STYLE = { cursor: "grab", color: "#b5bac4", userSelect: "none" } as const;
