import type { ReactNode } from 'react';
import { DndContext, KeyboardSensor, PointerSensor, TouchSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Icon, I } from './icons';
import { cn } from './core';

/** Sürükle-bırak sıralanabilir liste (fare, dokunmatik ve klavye ile). */
export function SortableList<T>({ items, getId, onChange, render, disabled }: { items: T[]; getId: (t: T) => string | number; onChange: (next: T[]) => void; render: (t: T, index: number, handle: ReactNode) => ReactNode; disabled?: boolean }) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const ids = items.map(getId);
  const onEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = ids.indexOf(e.active.id as any);
    const to = ids.indexOf(e.over.id as any);
    if (from >= 0 && to >= 0) onChange(arrayMove(items, from, to));
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onEnd}>
      <SortableContext items={ids} strategy={verticalListSortingStrategy} disabled={disabled}>
        {items.map((it, i) => <Item key={ids[i]} id={ids[i]} disabled={disabled}>{(handle) => render(it, i, handle)}</Item>)}
      </SortableContext>
    </DndContext>
  );
}

function Item({ id, children, disabled }: { id: string | number; children: (handle: ReactNode) => ReactNode; disabled?: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id, disabled });
  const handle = (
    <button type="button" aria-label="Sürükleyerek sırala" className={cn('flex h-9 w-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-ink-3 hover:text-ink-2 active:cursor-grabbing', disabled && 'invisible')} {...attributes} {...listeners}>
      <Icon icon={I.drag} size={18} />
    </button>
  );
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={cn('relative bg-surface', isDragging && 'z-10 shadow-[var(--shadow-pop)] rounded-2xl')}>
      {children(handle)}
    </div>
  );
}
