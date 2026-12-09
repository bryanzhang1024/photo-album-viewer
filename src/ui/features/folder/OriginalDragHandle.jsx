import React from 'react';
import { DragOriginalIcon } from '../../icons';

export default function OriginalDragHandle({ onDrag }) {
  return <button
    className="original-drag-handle"
    type="button"
    draggable
    title="拖出原图"
    aria-label="拖出原图"
    onPointerDown={event => event.stopPropagation()}
    onClick={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()}
    onDragStart={event => {
      event.preventDefault();
      event.stopPropagation();
      onDrag();
    }}
  ><DragOriginalIcon /></button>;
}
