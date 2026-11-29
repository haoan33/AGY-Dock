import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { useI18n } from "../lib/i18n";
import type { RemoteInstallPhase } from "../types/ipc";

export interface InstallProgressState {
  phase: RemoteInstallPhase;
  percent: number;
}

interface InstallProgressButtonProps {
  label: string;
  variant: "primary" | "secondary";
  disabled?: boolean;
  progress?: InstallProgressState | null;
  onClick: () => void;
  onCancel?: () => void;
  title?: string;
}

const RING_SIZE = 36;
const RING_STROKE = 2.6;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export function InstallProgressButton({
  label,
  variant,
  disabled = false,
  progress = null,
  onClick,
  onCancel,
  title,
}: InstallProgressButtonProps) {
  const { isEn, t } = useI18n();
  const measureRef = useRef<HTMLSpanElement | null>(null);
  const [idleWidth, setIdleWidth] = useState<number>(76);
  const [hovered, setHovered] = useState(false);

  useLayoutEffect(() => {
    const el = measureRef.current;
    if (!el) return;
    const measured = Math.ceil(el.getBoundingClientRect().width + 26);
    if (measured > 40) {
      setIdleWidth(measured);
    }
  }, [label]);

  const phase = progress?.phase ?? null;
  const isActive = phase === "connecting" || phase === "downloading" || phase === "installing";
  const isDone = phase === "done";
  const isCircular = isActive || isDone;
  const canCancel = isActive && Boolean(onCancel);
  const showCancel = canCancel && hovered;

  useEffect(() => {
    if (!isActive) {
      setHovered(false);
    }
  }, [isActive]);

  const pct = Math.max(0, Math.min(100, Math.round(progress?.percent ?? 0)));
  const isSpinning = phase === "connecting";
  const dashOffset = isSpinning
    ? RING_CIRCUMFERENCE * 0.72
    : RING_CIRCUMFERENCE * (1 - pct / 100);

  const shellClass = isDone
    ? "agy-install-morph is-done"
    : isActive
      ? `agy-install-morph is-ring${canCancel ? " is-cancellable" : ""}`
      : variant === "primary"
        ? "agy-install-morph is-primary"
        : "agy-install-morph is-secondary";

  const resolvedTitle = canCancel
    ? t("点击取消下载并清理临时文件", "Click to cancel download and clean up temporary files")
    : title;

  const handlePress = () => {
    if (canCancel) {
      onCancel?.();
      return;
    }
    if (!isCircular && !disabled) {
      onClick();
    }
  };

  return (
    <span
      className="relative inline-flex shrink-0 items-center justify-center"
      style={{ height: `${RING_SIZE}px` }}
    >
      {/* Hidden label measurer so width morphs smoothly across zh/en and label changes */}
      <span
        ref={measureRef}
        aria-hidden="true"
        className="pointer-events-none invisible absolute inline-flex items-center gap-1.5 text-[12.5px] font-semibold whitespace-nowrap"
      >
        <Download className="h-3.5 w-3.5 shrink-0" />
        <span>{label}</span>
      </span>

      <button
        type="button"
        disabled={canCancel ? false : disabled || isCircular}
        onClick={handlePress}
        onMouseEnter={() => {
          if (canCancel) setHovered(true);
        }}
        onMouseLeave={() => setHovered(false)}
        onBlur={() => setHovered(false)}
        title={resolvedTitle}
        aria-busy={isActive}
        aria-label={
          canCancel
            ? t(`取消下载（当前 ${pct}%）`, `Cancel download (${pct}%)`)
            : isActive
              ? `${label} ${pct}%`
              : label
        }
        className={shellClass}
        style={{
          width: isCircular ? `${RING_SIZE}px` : `${idleWidth}px`,
          height: isCircular ? `${RING_SIZE}px` : "33px",
        }}
      >
        {/* Button label layer */}
        <span className="agy-install-morph-label">
          <Download className="h-3.5 w-3.5 shrink-0" />
          <span>{label}</span>
        </span>

        {/* Circular SVG progress / cancel / checkmark layer */}
        <span className="agy-install-morph-overlay" aria-hidden={!isCircular}>
          {isDone ? (
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="var(--ok)"
              strokeWidth="2.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="agy-install-check-pop"
            >
              <polyline points="20 6 9 17 4 12" />
            </svg>
          ) : isActive ? (
            <svg
              width={RING_SIZE}
              height={RING_SIZE}
              viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
              className="overflow-visible"
            >
              <circle
                cx={RING_SIZE / 2}
                cy={RING_SIZE / 2}
                r={RING_RADIUS}
                fill="none"
                stroke={showCancel ? "var(--danger-border)" : "var(--border-strong)"}
                strokeWidth={RING_STROKE}
                opacity={showCancel ? "0.7" : "0.45"}
              />
              <circle
                cx={RING_SIZE / 2}
                cy={RING_SIZE / 2}
                r={RING_RADIUS}
                fill="none"
                stroke={showCancel ? "var(--danger)" : "var(--accent)"}
                strokeWidth={RING_STROKE}
                strokeLinecap="round"
                strokeDasharray={RING_CIRCUMFERENCE.toFixed(2)}
                strokeDashoffset={dashOffset.toFixed(2)}
                className={isSpinning ? "agy-install-ring-spin" : "agy-install-ring-arc"}
              />
              <text
                x="50%"
                y="50%"
                textAnchor="middle"
                dominantBaseline="central"
                fill={showCancel ? "var(--danger)" : "var(--text-primary)"}
                fontSize={
                  showCancel
                    ? isEn
                      ? "7.5"
                      : "9.5"
                    : pct >= 100
                      ? "8.5"
                      : "9.5"
                }
                fontWeight="650"
                style={{ fontVariantNumeric: "tabular-nums" }}
              >
                {showCancel ? t("取消", "Cancel") : isSpinning ? "···" : `${pct}%`}
              </text>
            </svg>
          ) : null}
        </span>
      </button>
    </span>
  );
}
