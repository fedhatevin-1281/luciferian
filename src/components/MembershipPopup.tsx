import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Emblem } from "./ui";

export const INVITATION_DISMISS_KEY = "luciferian_invitation_dismissed";
const EXIT_ANIMATION_MS = 280;

const MEMBERSHIP_BENEFITS = [
  "An exclusive network of ambitious individuals.",
  "Private discussions, intellectual archives and exclusive events.",
  "A distinguished digital membership identity.",
  "Opportunities to connect, collaborate and build meaningful relationships.",
  "Access to a community inspired by luxury, discipline and the pursuit of greatness.",
];

export function isInvitationDismissed(): boolean {
  try {
    return window.localStorage.getItem(INVITATION_DISMISS_KEY) === "true";
  } catch {
    return false;
  }
}

export function persistInvitationDismissal(): void {
  try {
    window.localStorage.setItem(INVITATION_DISMISS_KEY, "true");
  } catch {
    // Ignore storage errors in restricted browsing contexts.
  }
}

export type PopupVariant = "main" | "exit";

export function MembershipPopup({
  open,
  variant,
  onClose,
  onClaimMembership,
  onExploreCircle,
}: {
  open: boolean;
  variant: PopupVariant;
  onClose: (dontShowAgain: boolean) => void;
  onClaimMembership: (dontShowAgain: boolean) => void;
  onExploreCircle: (dontShowAgain: boolean) => void;
}) {
  const [closing, setClosing] = useState(false);
  const [dontShowAgain, setDontShowAgain] = useState(false);
  const modalRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const closeTimerRef = useRef<number | null>(null);

  const finishWithAnimation = useCallback((action: () => void) => {
    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    if (reducedMotion) {
      action();
      return;
    }
    setClosing(true);
    closeTimerRef.current = window.setTimeout(() => {
      setClosing(false);
      action();
    }, EXIT_ANIMATION_MS);
  }, []);

  const handleClose = useCallback(() => {
    if (closing) return;
    finishWithAnimation(() => onClose(dontShowAgain));
  }, [closing, dontShowAgain, finishWithAnimation, onClose]);

  const handleClaim = useCallback(() => {
    if (closing) return;
    finishWithAnimation(() => onClaimMembership(dontShowAgain));
  }, [closing, dontShowAgain, finishWithAnimation, onClaimMembership]);

  const handleExplore = useCallback(() => {
    if (closing) return;
    finishWithAnimation(() => onExploreCircle(dontShowAgain));
  }, [closing, dontShowAgain, finishWithAnimation, onExploreCircle]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) {
      setClosing(false);
      return;
    }

    const previousOverflow = document.body.style.overflow;
    const previousPaddingRight = document.body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = "hidden";
    if (scrollbarWidth > 0) {
      document.body.style.paddingRight = `${scrollbarWidth}px`;
    }

    const previousFocused = document.activeElement as HTMLElement | null;
    const focusTimer = window.setTimeout(() => {
      closeBtnRef.current?.focus();
    }, 20);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        handleClose();
        return;
      }
      if (event.key !== "Tab" || !modalRef.current) return;

      const focusable = Array.from(
        modalRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      document.body.style.paddingRight = previousPaddingRight;
      previousFocused?.focus?.();
    };
  }, [open, handleClose]);

  if (!open) return null;

  const isExit = variant === "exit";

  return (
    <div
      className={`invite-backdrop${closing ? " closing" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="invite-modal-title"
      aria-describedby="invite-modal-desc"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          handleClose();
        }
      }}
    >
      <div
        ref={modalRef}
        className={`invite-modal${isExit ? " invite-modal-exit" : ""}${closing ? " closing" : ""}`}
      >
        <div className="invite-backdrop-art" aria-hidden="true" />
        <div className="invite-frame" aria-hidden="true" />

        <button
          ref={closeBtnRef}
          type="button"
          className="invite-close"
          aria-label="Close invitation"
          onClick={handleClose}
        >
          <span aria-hidden="true">×</span>
        </button>

        {isExit ? (
          <div className="invite-body invite-body-exit">
            <div className="invite-emblem-wrap">
              <Emblem />
            </div>
            <span className="eyebrow">AN INVITATION TO THE EXCEPTIONAL</span>
            <h2 id="invite-modal-title">THE CIRCLE AWAITS.</h2>
            <p id="invite-modal-desc" className="invite-desc">
              Some opportunities deserve a closer look. Discover what lies beyond the ordinary.
            </p>
            <div className="invite-actions">
              <Button type="button" onClick={handleClaim}>
                EXPLORE MEMBERSHIP
              </Button>
            </div>
            <div className="invite-signature">ORDO LUCIS AETERNAE</div>
          </div>
        ) : (
          <div className="invite-body">
            <div className="invite-emblem-wrap">
              <Emblem />
            </div>
            <span className="eyebrow">AN INVITATION TO THE EXCEPTIONAL</span>
            <h2 id="invite-modal-title">YOUR PLACE AMONG THE EXCEPTIONAL</h2>
            <p className="invite-subheading">“Ordinary membership was never the objective.”</p>

            <div id="invite-modal-desc" className="invite-desc">
              <p>Step beyond the ordinary and enter the world of the Luciferian Circle.</p>
              <p>
                An exclusive community built around ambition, intellectual growth, influential
                connections and the pursuit of excellence.
              </p>
            </div>

            <ul className="invite-benefits">
              {MEMBERSHIP_BENEFITS.map((benefit) => (
                <li key={benefit}>
                  <span aria-hidden="true">◇</span>
                  <span>{benefit}</span>
                </li>
              ))}
            </ul>

            <div className="invite-closing-band">
              <p className="invite-closing-statement">THE DOOR IS OPEN. THE DECISION IS YOURS.</p>
              <p className="invite-price">Starting at $13.33.</p>
            </div>

            <div className="invite-actions">
              <Button type="button" onClick={handleClaim}>
                CLAIM YOUR MEMBERSHIP
              </Button>
              <Button type="button" ghost onClick={handleExplore}>
                EXPLORE THE CIRCLE
              </Button>
            </div>

            <label className="check invite-preference">
              <input
                type="checkbox"
                checked={dontShowAgain}
                onChange={(event) => setDontShowAgain(event.target.checked)}
              />
              <span>Do not show this invitation again</span>
            </label>

            <footer className="invite-footer">
              <p className="invite-motto">“Knowledge is power. Legacy is everything.”</p>
              <strong className="invite-signature">ORDO LUCIS AETERNAE</strong>
              <small className="invite-disclaimer">
                Membership represents access to fictional community features and does not guarantee
                wealth, financial returns or social status.
              </small>
            </footer>
          </div>
        )}
      </div>
    </div>
  );
}
