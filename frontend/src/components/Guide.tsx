import { useEffect, useRef, type ReactNode } from "react";

export function PaperDialog({ label, close, children }: {
  label: string; close: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-label={label} className="level-dialog"
    onCancel={e => { e.preventDefault(); close(); }}>{children}</dialog>;
}

export function GuideNote({ children }: { children: ReactNode }) {
  return <aside className="onboarding-guide">
    <img src="/suoweng.png" alt="" />
    <div><strong>蓑翁</strong>{children}</div>
  </aside>;
}
