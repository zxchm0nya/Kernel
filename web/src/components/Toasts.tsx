import { AlertTriangle, Check, Info, X } from "lucide-react";
import { cn } from "../utils";

export type ToastKind = "info" | "success" | "error";

export interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
}

export function Toasts({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
}) {
  return (
    <div className="toast-host">
      {toasts.map((toast) => {
        const Icon = toast.kind === "success" ? Check : toast.kind === "error" ? AlertTriangle : Info;
        return (
          <div className={cn("toast", `is-${toast.kind}`)} key={toast.id}>
            <Icon size={15} />
            <span>{toast.message}</span>
            <button
              type="button"
              className="toast-close"
              onClick={() => onDismiss(toast.id)}
              aria-label="Закрыть уведомление"
            >
              <X size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
