import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { MOTION_EASE } from "./MotionPrimitives";
import { useI18n } from "../lib/i18n";
import type { CustomizationContextBudget } from "../types/ipc";

export function ContextBudgetMeter({ budget }: { budget: CustomizationContextBudget }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);

  const cap = Math.max(budget.budgetTokens, 1);
  const scale = Math.max(cap, budget.totalTokens, 1);
  const skillsBarPct = (budget.skillsTokens / scale) * 100;
  const subagentsBarPct = (budget.subagentsTokens / scale) * 100;
  const mcpBarPct = (budget.mcpTokens / scale) * 100;

  const totalPct = (budget.totalTokens / cap) * 100;
  const skillsSharePct = (budget.skillsTokens / cap) * 100;
  const subagentsSharePct = (budget.subagentsTokens / cap) * 100;
  const mcpSharePct = (budget.mcpTokens / cap) * 100;
  const approxMoreSkills = Math.floor(budget.remainingTokens / 130);

  return (
    <div
      className="relative flex min-w-0 items-center"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`flex h-8 cursor-pointer items-center gap-2.5 rounded-[10px] border px-2.5 transition-colors ${
          budget.overBudget
            ? "border-[var(--warn)]/40 bg-[var(--warn-bg)]/60"
            : "border-[var(--border-hairline)] bg-[var(--bg-surface-soft)] hover:border-[var(--border-strong)]"
        }`}
      >
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2 text-[11px] leading-none">
            <span className="flex items-center gap-1 font-medium text-[var(--text-muted)]">
              {budget.overBudget && (
                <AlertTriangle className="h-3 w-3 shrink-0 text-[var(--warn)]" />
              )}
              <span>{t("上下文容量", "Context")}</span>
            </span>
            <span
              className={`font-medium tabular-nums ${
                budget.overBudget ? "text-[var(--warn)]" : "text-[var(--text-primary)]"
              }`}
            >
              {budget.totalTokens.toLocaleString()} / {budget.budgetTokens.toLocaleString()} Token
            </span>
          </div>
          <div className="flex h-[5px] w-[170px] overflow-hidden rounded-full bg-[var(--bg-subtle)] sm:w-[200px] lg:w-[220px]">
            {skillsBarPct > 0 && (
              <div
                style={{ width: `${skillsBarPct}%`, backgroundColor: "#22C55E" }}
                className="h-full transition-[width] duration-300"
              />
            )}
            {subagentsBarPct > 0 && (
              <div
                style={{ width: `${subagentsBarPct}%`, backgroundColor: "#A855F7" }}
                className="h-full transition-[width] duration-300"
              />
            )}
            {mcpBarPct > 0 && (
              <div
                style={{ width: `${mcpBarPct}%`, backgroundColor: "#EAB308" }}
                className="h-full transition-[width] duration-300"
              />
            )}
          </div>
        </div>
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            key="context-budget-popover"
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.14, ease: MOTION_EASE }}
            className="absolute top-full left-0 z-50 mt-1.5 w-[330px] rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3.5 shadow-[var(--shadow-floating)]"
          >
            <div className="flex items-center justify-between gap-2 text-[12px]">
              <span className="font-semibold text-[var(--text-primary)]">
                {t("其他扩展与定制", "Other Customizations")}
              </span>
              <span className="tabular-nums text-[var(--text-muted)]">
                {budget.totalTokens.toLocaleString()} / {budget.budgetTokens.toLocaleString()} Token (
                {totalPct.toFixed(1)}%)
              </span>
            </div>

            <div className="mt-2 flex h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
              {skillsBarPct > 0 && (
                <div style={{ width: `${skillsBarPct}%`, backgroundColor: "#22C55E" }} className="h-full" />
              )}
              {subagentsBarPct > 0 && (
                <div style={{ width: `${subagentsBarPct}%`, backgroundColor: "#A855F7" }} className="h-full" />
              )}
              {mcpBarPct > 0 && (
                <div style={{ width: `${mcpBarPct}%`, backgroundColor: "#EAB308" }} className="h-full" />
              )}
            </div>

            {budget.overBudget ? (
              <div
                className="mt-2.5 flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px]"
                style={{ backgroundColor: "var(--warn-bg)", color: "var(--warn)" }}
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  {t(
                    `上下文预算已超出 ${budget.overflowTokens.toLocaleString()} Token，继续安装的较大项可能会被 Antigravity 自动排除。`,
                    `Over budget by ${budget.overflowTokens.toLocaleString()} tokens. Larger items may be excluded automatically.`,
                  )}
                </span>
              </div>
            ) : (
              <div
                className="mt-2.5 rounded-lg px-2.5 py-1.5 text-[11.5px]"
                style={{ backgroundColor: "var(--ok-bg)", color: "var(--ok)" }}
              >
                {t(
                  `当前还剩约 ${budget.remainingTokens.toLocaleString()} Token 容量（约可再装 ${approxMoreSkills} 个 Skill 或若干 MCP）`,
                  `Approx. ${budget.remainingTokens.toLocaleString()} tokens left (~${approxMoreSkills} more Skills or several MCPs)`,
                )}
              </div>
            )}

            <div className="mt-2.5 space-y-1.5 text-[12px]">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[var(--text-primary)]">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: "#22C55E" }} />
                  <span>{t("技能 (Skill)", "Skills")}</span>
                  <span className="tabular-nums text-[var(--text-muted)]">
                    ({budget.skillsTokens.toLocaleString()} Token) {skillsSharePct.toFixed(1)}%
                  </span>
                </span>
                <span className="tabular-nums text-[11px] text-[var(--text-faint)]">
                  {t(`${budget.skillsCount} 项`, `${budget.skillsCount}`)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[var(--text-primary)]">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: "#A855F7" }} />
                  <span>{t("子智能体", "Subagents")}</span>
                  <span className="tabular-nums text-[var(--text-muted)]">
                    ({budget.subagentsTokens.toLocaleString()} Token) {subagentsSharePct.toFixed(1)}%
                  </span>
                </span>
                <span className="tabular-nums text-[11px] text-[var(--text-faint)]">
                  {t(`${budget.subagentsCount} 项`, `${budget.subagentsCount}`)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[var(--text-primary)]">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: "#EAB308" }} />
                  <span>{t("MCP 工具", "MCP Tools")}</span>
                  <span className="tabular-nums text-[var(--text-muted)]">
                    ({budget.mcpTokens.toLocaleString()} Token) {mcpSharePct.toFixed(1)}%
                  </span>
                </span>
                <span className="tabular-nums text-[11px] text-[var(--text-faint)]">
                  {t(`${budget.mcpCount} 项`, `${budget.mcpCount}`)}
                </span>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
