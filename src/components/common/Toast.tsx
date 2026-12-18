import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';

type ToastType = 'success' | 'error' | 'info';

interface Toast {
  id: number;
  message: string;
  type: ToastType;
}

interface ToastContextValue {
  showToast: (message: string, type?: ToastType) => void;
}

const ToastContext = createContext<ToastContextValue>({ showToast: () => {} });

export const useToast = () => useContext(ToastContext);

let nextId = 0;

const typeStyles: Record<ToastType, string> = {
  success: 'bg-gain-muted text-gain border-gain/25',
  error: 'bg-loss-muted text-loss border-loss/25',
  info: 'bg-accent-muted text-accent border-accent/25',
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const showToast = useCallback((message: string, type: ToastType = 'info') => {
    const id = nextId++;
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      {/* Phones: under the header, clear of the bottom nav and of the actions at
          the foot of bottom-sheet dialogs. Wider screens: bottom right. Toasts carry
          no controls, so taps pass through them to whatever they overlap. */}
      <div
        className="pointer-events-none fixed inset-x-3 top-[calc(var(--header-h)+0.5rem)] z-[100] flex flex-col items-center gap-2 md:inset-x-auto md:bottom-4 md:right-4 md:top-auto md:items-end"
        role="status"
        aria-live="polite"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`max-w-full rounded-lg border px-4 py-3 text-sm font-medium shadow-lg transition-all md:max-w-sm ${typeStyles[toast.type]}`}
          >
            {toast.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
