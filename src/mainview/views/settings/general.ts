// Settings → General: how the panel looks and behaves.

import { setCaptureTarget } from "../../actions";
import { h } from "../../dom";
import { visibleSections } from "../../notes";
import { isDesktop } from "../../platform";
import { store, updateSettings as update } from "../../store";
import { setTheme } from "../../theme";
import { segmentedRow, selectRow, toggleRow } from "../controls";

export function generalRows(): HTMLElement[] {
  const { settings, state } = store;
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
      ),
      toggleRow(
        "Esc 隐藏面板",
        "当没有可关闭或取消选择的内容时",
        settings.hideOnEscape,
        (v) => update((s) => (s.hideOnEscape = v))
      )
    );
  }

  rows.push(h("div", "set-group", "笔记"));
  const targets = visibleSections(state);
  if (targets.length > 0) {
    const active = targets.find((section) => section.id === state.activeSectionId) ?? targets[0];
    rows.push(
      selectRow(
        "默认分区",
        "捕获内容和新建笔记存入的位置",
        targets.map((section) => ({ value: section.id, label: section.title })),
        active.id,
        (sectionId) => setCaptureTarget(sectionId)
      )
    );
  }
  rows.push(
    toggleRow("隐藏已完成", "在主列表中隐藏已完成的笔记", settings.hideCompleted, (v) =>
      update((s) => (s.hideCompleted = v))
    ),
    toggleRow(
      "复制后标记完成",
      "将笔记复制为列表后标记为完成",
      settings.autoCompleteOnCopy,
      (v) => update((s) => (s.autoCompleteOnCopy = v))
    )
  );

  if (!isDesktop) {
    rows.push(h("div", "set-note", "全局快捷键仅在桌面端可用。"));
  }
  return rows;
}
