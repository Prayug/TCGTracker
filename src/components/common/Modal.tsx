import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence, type Variants } from 'motion/react';
import FocusTrap from 'focus-trap-react';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useIsMobileViewport, usePrefersReducedMotion } from '../../hooks/useMotionPreferences';
import { ModalCardScene } from '../three/ModalCardScene';
import { returnFocusTarget } from './focusReturn';

export type ModalVariant = 'inspect' | 'stage' | 'slab' | 'dive' | 'reveal' | 'confirm' | 'default';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  children: React.ReactNode;
  size?: 'small' | 'medium' | 'large' | 'detail' | 'pack';
  /** Sticky action bar pinned below the body. */
  footer?: React.ReactNode;
  hideClose?: boolean;
  /** Chromatic Vault 3D entrance personality */
  variant?: ModalVariant;
  /** Optional card art for inspect CSS-3D scene */
  sceneImageUrl?: string;
  /** Sticky region above the scrolling body (compact identity header). */
  header?: React.ReactNode;
  /** Extra class on the dialog panel */
  className?: string;
  /** Extra class on the scrolling body */
  bodyClassName?: string;
  /** Drop default body padding so the child can own layout (sticky headers). */
  flush?: boolean;
  /** Ref to the scrolling body — used for sticky-header intersection. */
  bodyRef?: React.Ref<HTMLDivElement>;
  /** Accessible name for the dialog when it has no visible heading wired up. */
  ariaLabel?: string;
}

const sizeClasses: Record<NonNullable<ModalProps['size']>, string> = {
  small: 'w-full max-w-[min(24rem,calc(100vw-1.5rem))]',
  medium: 'w-full max-w-[min(32rem,calc(100vw-1.5rem))]',
  large: 'w-full max-w-[min(42rem,calc(100vw-2rem))]',
  detail: 'w-full max-w-[min(48rem,calc(100vw-2rem))]',
  pack: 'w-[min(60rem,calc(100vw-1.5rem))] h-[min(46rem,calc(100dvh-1rem))] sm:h-[min(50rem,calc(100dvh-2rem))]',
};

const VARIANT_PANEL: Record<ModalVariant, Variants> = {
  default: {
    hidden: { opacity: 0, y: 6 },
    visible: { opacity: 1, y: 0 },
    exit: { opacity: 0, y: 4 },
  },
  inspect: {
    hidden: { opacity: 0, rotateY: -28, scale: 0.88, z: -80 },
    visible: { opacity: 1, rotateY: 0, scale: 1, z: 0 },
    exit: { opacity: 0, rotateY: 18, scale: 0.94 },
  },
  stage: {
    hidden: { opacity: 0, scale: 0.92, y: 40 },
    visible: { opacity: 1, scale: 1, y: 0 },
    exit: { opacity: 0, scale: 0.96, y: 24 },
  },
  slab: {
    hidden: { opacity: 0, scale: 1.08, rotateX: 18, y: -30 },
    visible: { opacity: 1, scale: 1, rotateX: 0, y: 0 },
    exit: { opacity: 0, scale: 0.96, rotateX: -8 },
  },
  dive: {
    hidden: { opacity: 0, y: 80, rotateX: 22, scale: 0.94 },
    visible: { opacity: 1, y: 0, rotateX: 0, scale: 1 },
    exit: { opacity: 0, y: 40, rotateX: 10 },
  },
  reveal: {
    hidden: { opacity: 0, scale: 0.6, filter: 'blur(12px)' },
    visible: { opacity: 1, scale: 1, filter: 'blur(0px)' },
    exit: { opacity: 0, scale: 1.04, filter: 'blur(8px)' },
  },
  confirm: {
    hidden: { opacity: 0, scale: 0.85, rotateZ: -3 },
    visible: { opacity: 1, scale: 1, rotateZ: 0 },
    exit: { opacity: 0, scale: 0.9, rotateZ: 2 },
  },
};

const REDUCED: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1 },
  exit: { opacity: 0 },
};

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  children,
  size = 'medium',
  footer,
  hideClose = false,
  variant = 'default',
  sceneImageUrl,
  header,
  className,
  bodyClassName,
  flush = false,
  bodyRef,
  ariaLabel,
}) => {
  const previousActiveElement = useRef<Element | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const isPack = size === 'pack' || variant === 'stage';
  const reducedMotion = usePrefersReducedMotion();
  const isMobile = useIsMobileViewport();
  // Only the playful pack experience keeps expressive entrances; every other
  // dialog opens with a short, flat fade so it reads as a tool, not a show.
  const expressive = variant === 'stage' || variant === 'reveal';
  const showScene = !reducedMotion && variant === 'reveal' && isOpen;
  const showFoil = false;
  const sheetOnMobile = isMobile && !isPack;

  const panelVariants = useMemo(() => {
    if (reducedMotion) return REDUCED;
    if (expressive) return VARIANT_PANEL[variant];
    return sheetOnMobile
      ? {
          hidden: { opacity: 0, y: 24 },
          visible: { opacity: 1, y: 0 },
          exit: { opacity: 0, y: 16 },
        }
      : VARIANT_PANEL.default;
  }, [reducedMotion, variant, expressive, sheetOnMobile]);

  useEffect(() => {
    if (!isOpen) return;
    previousActiveElement.current = document.activeElement;
    document.body.style.overflow = 'hidden';
    // Only the open dialog hands focus back; a closed one has nothing to return.
    return () => {
      document.body.style.overflow = '';
      const target = returnFocusTarget(previousActiveElement.current);
      if (target) target.focus();
    };
  }, [isOpen]);

  // Enter the dialog when it opens, so keyboard and screen-reader users are in
  // it rather than on the page behind. A control inside that already took
  // focus (autoFocus) keeps it.
  useEffect(() => {
    if (!isOpen) return;
    const frame = requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (panel && !panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isOpen, onClose]);

  const handleBackdropClick = useCallback(
    (e: React.MouseEvent) => {
      if (e.target === e.currentTarget) onClose();
    },
    [onClose]
  );

  const maxHeight = isPack
    ? undefined
    : size === 'detail'
      ? 'max-h-[min(calc(100dvh-1.5rem),52rem)]'
      : 'max-h-[min(calc(100dvh-1rem),40rem)]';

  const borderAccent = variant === 'confirm' ? 'border-loss/40' : 'border-border-default';

  const modal = (
    <AnimatePresence>
      {isOpen && (
        <FocusTrap
          focusTrapOptions={{
            initialFocus: false,
            allowOutsideClick: true,
            setReturnFocus: (opener: HTMLElement | SVGElement) =>
              returnFocusTarget(opener) ?? false,
          }}
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reducedMotion ? 0.12 : 0.2 }}
            className={cn(
              'fixed inset-0 z-[70] flex justify-center bg-[rgb(18_22_25/0.55)] sm:items-center sm:p-4',
              sheetOnMobile ? 'items-end p-0' : 'items-center p-2'
            )}
            style={expressive ? { perspective: 1400 } : undefined}
            onClick={handleBackdropClick}
            role="presentation"
          >
            {showFoil ? (
              <div
                className="pointer-events-none absolute inset-0 -z-10 opacity-25"
                style={{
                  background:
                    'radial-gradient(ellipse at 50% 0%, rgba(110,231,183,0.08), transparent 42%)',
                }}
                aria-hidden
              />
            ) : null}

            <motion.div
              variants={panelVariants}
              initial="hidden"
              animate="visible"
              exit="exit"
              transition={
                reducedMotion
                  ? { duration: 0.15 }
                  : !expressive
                    ? { type: 'tween', duration: 0.18, ease: [0.23, 1, 0.32, 1] }
                    : {
                        type: 'spring',
                        stiffness: 420,
                        damping: 34,
                        // Blur cannot go negative — spring overshoot would
                        // produce invalid keyframes like blur(-0.1px).
                        filter: { type: 'tween', duration: 0.3, ease: 'easeOut' },
                      }
              }
              style={{ transformStyle: 'preserve-3d' }}
              className={cn(
                'relative flex flex-col overflow-hidden border bg-surface-overlay shadow-popover focus:outline-none',
                sheetOnMobile ? 'w-full max-w-none rounded-b-none rounded-t-xl' : 'rounded-xl',
                borderAccent,
                !sheetOnMobile && sizeClasses[size],
                sheetOnMobile ? 'max-h-[92dvh]' : maxHeight,
                className
              )}
              role="dialog"
              aria-modal="true"
              aria-label={ariaLabel}
              ref={panelRef}
              tabIndex={-1}
              onClick={(e) => e.stopPropagation()}
            >
              {!hideClose && (
                <button
                  type="button"
                  onClick={onClose}
                  // 44 px to tap on a phone; the compact size from sm up.
                  className={`absolute right-3 top-3 z-30 inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-md bg-surface-overlay text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary sm:h-auto sm:w-auto ${
                    isPack ? 'sm:p-1.5' : 'sm:p-2'
                  }`}
                  aria-label="Close dialog"
                >
                  <X className={isPack ? 'h-4 w-4' : 'h-5 w-5'} aria-hidden="true" />
                </button>
              )}

              {showScene ? (
                <div className="border-b border-border-subtle bg-surface-inset/80">
                  <ModalCardScene imageUrl={sceneImageUrl} />
                </div>
              ) : null}

              {header ? <div className="shrink-0">{header}</div> : null}

              <div
                ref={bodyRef}
                className={cn(
                  'custom-scrollbar min-h-0 flex-1 overflow-x-hidden',
                  isPack
                    ? 'flex flex-col overflow-y-auto overscroll-contain pt-8 sm:pt-10'
                    : 'overflow-y-auto overscroll-contain',
                  flush ? 'px-0 pb-0 pt-0' : 'px-4 pt-12 pb-4 sm:px-8 sm:pt-14 sm:pb-5',
                  showScene && !flush && 'pt-4 sm:pt-5',
                  bodyClassName
                )}
              >
                <div className="min-h-0 flex-1">{children}</div>
              </div>

              {footer ? (
                <div className="shrink-0 border-t border-border-default bg-surface-overlay px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-8 sm:py-4">
                  {footer}
                </div>
              ) : null}
            </motion.div>
          </motion.div>
        </FocusTrap>
      )}
    </AnimatePresence>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(modal, document.body);
};
