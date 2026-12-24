// Settings → General: how the panel looks and behaves.

import { h } from "../../dom";
import { isDesktop } from "../../platform";
import { store, updateSettings as update } from "../../store";
import { setTheme } from "../../theme";
import { segmentedRow, toggleRow } from "../controls";

export function generalRows(): HTMLElement[] {
  const { settings } = store;
  const rows: HTMLElement[] = [
    segmentedRow(
      "外观",
      "跟随系统或手动指定外观",
      [
        { value: "system", label: "自动" },
        { value: "light", label: "浅色" },
        { value: "dark", label: "深色" },
      ],
      settings.theme,
      (theme) => setTheme(theme)
    ),
    toggleRow("提示音", "操作时的轻提示音", settings.sounds, (v) =>
      update((s) => (s.sounds = v))
    ),
  ];

  if (isDesktop) {
    rows.push(
      toggleRow("置顶", "悬浮在其他窗口之上", settings.alwaysOnTop, (v) =>
        update((s) => (s.alwaysOnTop = v))
      ),
      toggleRow(
        "开机启动",
        "登录此电脑时自动启动 EText",
        settings.launchAtLogin,
        (v) => update((s) => (s.launchAtLogin = v))
      )
    );
  }

  rows.push(
    toggleRow(
      "捕获后展开",
      "捕获剪贴板内容后从胶囊展开到速记条",
      settings.expandOnCapture,
      (v) => update((s) => (s.expandOnCapture = v))
    )
  );

  if (!isDesktop) {
    rows.push(h("div", "set-note", "全局快捷键仅在桌面端可用。"));
  }
  return rows;
}
