import { useRef, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";

/**
 * 共享纸面弹窗：Radix Dialog 负责 Portal、焦点圈定、Esc 关闭与关闭后焦点归还，
 * 视觉样式沿用纸面 modal / level-dialog 类。
 */
export function PaperDialog({ label, close, children, className = "level-dialog", dismissOnBackdrop = false }: {
  label: string;
  close: () => void;
  children: ReactNode;
  className?: string;
  dismissOnBackdrop?: boolean;
}) {
  const opener = useRef<HTMLElement | null>(null);
  return <Dialog.Root open onOpenChange={(open) => { if (!open) close(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-overlay">
        <Dialog.Content
          className={className}
          aria-label={label}
          onOpenAutoFocus={(event) => {
            opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            const field = (event.currentTarget as HTMLElement).querySelector<HTMLElement>("[data-dialog-focus]:enabled");
            if (!field) return;
            event.preventDefault();
            field.focus();
          }}
          onCloseAutoFocus={(event) => {
            if (!opener.current?.isConnected) return;
            event.preventDefault();
            opener.current.focus();
          }}
          {...(dismissOnBackdrop ? {} : { onInteractOutside: (event) => event.preventDefault() })}
        >
          <Dialog.Title className="sr-only">{label}</Dialog.Title>
          {children}
        </Dialog.Content>
      </Dialog.Overlay>
    </Dialog.Portal>
  </Dialog.Root>;
}

export function GuideNote({ children }: { children: ReactNode }) {
  return <aside className="onboarding-guide">
    <img src="/suoweng.png" alt="" />
    <div><strong>蓑翁</strong>{children}</div>
  </aside>;
}
