import { ConfirmModal } from "./ConfirmModal";
import { SecurityScanModal } from "./SecurityScanModal";
import { useI18n } from "../lib/i18n";
import type {
  DeletePluginTarget,
  ScanModalState,
} from "../lib/usePluginHubWorkspace";

interface PluginSharedModalsProps {
  deleteTarget: DeletePluginTarget | null;
  onChangeDeleteTarget: (updater: (prev: DeletePluginTarget | null) => DeletePluginTarget | null) => void;
  onConfirmDelete: () => Promise<void>;
  scanModalState: ScanModalState;
  onCloseScanModal: () => void;
}

/**
 * Renders the shared delete confirmation and security scan modals
 * used by both the main desktop app and the embedded Plugin Hub.
 */
export function PluginSharedModals({
  deleteTarget,
  onChangeDeleteTarget,
  onConfirmDelete,
  scanModalState,
  onCloseScanModal,
}: PluginSharedModalsProps) {
  const { t } = useI18n();

  return (
    <>
      <ConfirmModal
        open={Boolean(deleteTarget)}
        title={t("确认移除插件", "Remove Plugin")}
        description={
          deleteTarget
            ? t(
                `确定移除「${deleteTarget.pluginId}」并停止其关联的外部插件进程吗？`,
                `Remove "${deleteTarget.pluginId}" and stop its associated external plugin process?`,
              )
            : ""
        }
        confirmLabel={t("确认移除", "Remove")}
        busy={deleteTarget?.busy ?? false}
        checkboxLabel={
          deleteTarget
            ? t(
                `同时删除本地插件目录文件 (plugins/${deleteTarget.pluginId})`,
                `Also delete local plugin folder (plugins/${deleteTarget.pluginId})`,
              )
            : undefined
        }
        checkboxHint={t(
          "勾选后将永久删除该插件在本地 plugins 目录下的所有文件",
          "Permanently deletes all files in this plugin's local plugins directory",
        )}
        checkboxChecked={deleteTarget?.deleteFiles ?? false}
        onCheckboxChange={(checked) =>
          onChangeDeleteTarget((prev) => (prev ? { ...prev, deleteFiles: checked } : null))
        }
        onCancel={() => onChangeDeleteTarget(() => null)}
        onConfirm={onConfirmDelete}
      />

      <SecurityScanModal
        open={scanModalState.open}
        pluginLabel={scanModalState.pluginLabel}
        pluginId={scanModalState.pluginId}
        report={scanModalState.report}
        allowConfirmHighRisk={Boolean(scanModalState.allowConfirmHighRisk)}
        busy={scanModalState.busy}
        onCancel={onCloseScanModal}
        onConfirmInstall={scanModalState.onConfirm}
      />
    </>
  );
}
