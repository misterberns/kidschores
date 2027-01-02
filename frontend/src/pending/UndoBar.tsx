import { undoLast, usePendingState } from './pendingActions';

/** "Take out the trash: sent to a parent  Undo", above the tabs for five seconds. */
export function UndoBar() {
  const { undo, note } = usePendingState();
  return (
    <div className="kc-undo-slot" role="status">
      {undo && (
        <div key={undo.id} className="kc-undo" data-testid="undo-bar">
          <span>{undo.message}</span>
          <button onClick={undoLast}>Undo</button>
        </div>
      )}
      {!undo && note && (
        <div className="kc-undo" data-testid="note-bar">
          <span>{note}</span>
        </div>
      )}
    </div>
  );
}
