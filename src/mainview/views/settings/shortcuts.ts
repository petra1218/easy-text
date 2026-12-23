// Settings → Shortcuts (desktop): the global hotkeys and what they do.

import type { DisplayInfo } from "../../../shared/ipc";
import type { SnapDisplay, SnapPosition } from "../../../shared/types";
import { TAP_WINDOW_MS } from "../../../shared/types";
import { h } from "../../dom";
import { env, store, updateSettings as update } from "../../store";
import { ui } from "../../ui";
import {
  numberRow,
  segmentedRow,
  selectRow,
  shortcutRow,
  toggleRow,
  type Option,
} from "../controls";

const SNAP_POSITION_OPTIONS: Option<SnapPosition>[] = [
  { value: "left", label: "左边缘" },
  { value: "right", label: "右边缘" },
  { value: "top-left", label: "左上角" },
  { value: "top-right", label: "右上角" },
  { value: "bottom-left", label: "左下角" },
  { value: "bottom-right", label: "右下角" },
];

function displayLabel(display: DisplayInfo, index: number): string {
  const name = display.label || `显示器 ${index + 1}`;
  const tags: string[] = [];
  if (display.primary) tags.push("主显示器");
  if (display.internal) tags.push("内置");
  return tags.length ? `${name} · ${tags.join(" · ")}` : name;
}

function snapDisplayOptions(selected: SnapDisplay): Option[] {
  const options: Option[] = [
    { value: "primary", label: "主显示器" },
    { value: "current", label: "当前显示器" },
    ...ui.displays.map((display, i) => ({
      value: String(display.id),
      label: displayLabel(display, i),
    })),
  ];
  // keep a chosen monitor selectable while it is unplugged
  if (typeof selected === "number" && !options.some((o) => o.value === String(selected))) {
    options.push({ value: String(selected), label: "未连接的显示器" });
  }
  return options;
}

function parseSnapDisplay(value: string): SnapDisplay {
  if (value === "primary" || value === "current") return value;
  const id = Number(value);
  return Number.isInteger(id) ? id : "primary";
}

/**
 * Rows that only matter while another option is on. They stay in the page
 * (so a flipped switch still animates) and are shown or hidden in place.
 */
function dependentRows(rows: HTMLElement[], visible: boolean): (visible: boolean) => void {
  const show = (on: boolean) => {
    for (const row of rows) row.style.display = on ? "" : "none";
  };
  show(visible);
  return show;
}

export function shortcutRows(): HTMLElement[] {
  const { settings } = store;
  const keys = settings.shortcuts;

  // how the snap shortcut behaves — only relevant once it has a key
  const snapDetails = [
    selectRow(
      "吸附位置",
      "吸附快捷键将面板移动到的位置",
      SNAP_POSITION_OPTIONS,
      settings.snapPosition,
      (position) => update((s) => (s.snapPosition = position))
    ),
    selectRow(
      "吸附显示器",
      "吸附快捷键使用的显示器",
      snapDisplayOptions(settings.snapDisplay),
      String(settings.snapDisplay),
      (value) => update((s) => (s.snapDisplay = parseSnapDisplay(value)))
    ),
  ];
  const showSnapDetails = dependentRows(snapDetails, keys.snapWindow !== "");

  const tapDetails = [
    segmentedRow(
      "捕获键",
      "需要双击的按键",
      [
        { value: "shift", label: "Shift" },
        { value: "ctrl", label: "Ctrl" },
        { value: "alt", label: "Alt" },
      ],
      keys.doubleTapKey,
      (key) => update((s) => (s.shortcuts.doubleTapKey = key))
    ),
    numberRow(
      "双击间隔",
      "两次按键之间的最长间隔",
      keys.doubleShiftWindowMs,
      { ...TAP_WINDOW_MS, step: 50, suffix: "ms" },
      (ms) => update((s) => (s.shortcuts.doubleShiftWindowMs = ms))
    ),
  ];
  const showTapDetails = dependentRows(tapDetails, keys.doubleShiftCapture);

  return [
    h("div", "set-group", "面板"),
    shortcutRow("显示 / 隐藏面板", "在任意位置显示 / 隐藏 EText", keys.togglePanel, (acc) =>
      update((s) => (s.shortcuts.togglePanel = acc))
    ),
    shortcutRow(
      "吸附到指定位置",
      "在任意位置将面板移动到指定位置",
      keys.snapWindow,
      (acc) => {
        update((s) => (s.shortcuts.snapWindow = acc));
        showSnapDetails(acc !== "");
      }
    ),
    ...snapDetails,

    h("div", "set-group", "捕获"),
    shortcutRow("捕获剪贴板", "将剪贴板文本添加为笔记", keys.captureClipboard, (acc) =>
      update((s) => (s.shortcuts.captureClipboard = acc))
    ),
    toggleRow(
      "双击捕获",
      env.doubleTap
        ? "连按两次捕获键以获取当前选中文本"
        : "目前仅支持 Windows —— 请在此使用剪贴板快捷键",
      keys.doubleShiftCapture,
      (v) => {
        update((s) => (s.shortcuts.doubleShiftCapture = v));
        showTapDetails(v);
      }
    ),
    ...tapDetails,
    toggleRow(
      "跳过重复捕获",
      "忽略 30 秒内捕获的相同文本",
      settings.dedupeCaptures,
      (v) => update((s) => (s.dedupeCaptures = v))
    ),
    toggleRow(
      "捕获时展开",
      "捕获笔记时从胶囊状态展开窗口",
      settings.expandOnCapture,
      (v) => update((s) => (s.expandOnCapture = v))
    ),
  ];
}
