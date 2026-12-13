import { useLayoutEffect, useRef, type ReactNode } from "react";

export function PaperDialog({ label, close, children, className = "level-dialog", dismissOnBackdrop = false }: {
  label: string;
  close: () => void;
  children: ReactNode;
  className?: string;
  dismissOnBackdrop?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-dialog-focus]")?.focus();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={label}
      className={className}
      onCancel={event => { event.preventDefault(); close(); }}
      onClick={event => {
        const dialog = event.currentTarget;
        if (!dismissOnBackdrop || event.target !== dialog || event.detail === 0) return;
        const { left, top, right, bottom } = dialog.getBoundingClientRect();
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) close();
      }}
    >
      {children}
    </dialog>
  );
}

export function GuideNote({ children }: { children: ReactNode }) {
  return <aside className="onboarding-guide">
    <img src="/suoweng.png" alt="" />
    <div><strong>蓑翁</strong>{children}</div>
  </aside>;
}
