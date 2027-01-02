import { ClipboardCheck } from 'lucide-react';
import { useIsWide } from '../../hooks/useMediaQuery';
import { NeedsYou } from '../today/NeedsYou';

export function ApprovalsList() {
  return (
    <NeedsYou
      wide={useIsWide()}
      caughtUp={
        <div className="text-center py-12">
          <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-primary-50 flex items-center justify-center">
            <ClipboardCheck size={28} className="text-primary-500" />
          </div>
          <p className="text-lg font-bold text-text-primary">You're all caught up</p>
          <p className="text-text-secondary">New requests show up here and on Home.</p>
        </div>
      }
    />
  );
}
