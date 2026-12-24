// The context menus: note, section, and the two app menus (quick strip and
// history view).

import type { Section } from "../shared/types";
import { displayAccelerator } from "./accelerator";
import {
  addSection,
  archiveNotes,
  canUndo,
  copyNotes,
  deleteNotes,
  deleteSection,
  duplicateNotes,
  mergeNotes,
  moveNotes,
  openHistory,
  openSettings,
  restoreNotes,
  setSectionColor,
  startEditing,
  startRename,
  toggleExpanded,
  toggleImportant,
  undo,
} from "./actions";
import { toggleCheatSheet } from "./cheatsheet";
import { showMenu, type MenuItem } from "./menu";
import * as notes from "./notes";
import { isDesktop, platform } from "./platform";
import { targetIds } from "./selection";
import { flushState, store } from "./store";
import { ui } from "./ui";

export function showNoteMenu(x: number, y: number): void {
  const ids = targetIds();
  if (ids.length === 0) return;
  const multi = ids.length > 1;
  const entries = notes.findEntries(store.state, ids);
  const first = notes.findEntry(store.state, ids[0]);
  const inBin = ui.filter.kind === "archive" || ui.filter.kind === "trash";

  const items: MenuItem[] = [
    { label: multi ? `复制 ${ids.length} 条记录` : "复制", kbd: "Ctrl C", action: () => void copyNotes(ids, "plain") },
    { label: "复制为列表", kbd: "Ctrl Alt C", action: () => void copyNotes(ids, "numbered") },
    { label: "复制为 Markdown", action: () => void copyNotes(ids, "markdown") },
    { sep: true },
  ];

  if (inBin) {
    items.push(
      { label: multi ? `恢复 ${ids.length} 条记录` : "恢复", action: () => restoreNotes(ids) },
      { sep: true },
      {
        label: multi ? `永久删除 ${ids.length} 条记录` : "永久删除",
        kbd: "Del",
        danger: true,
        action: () => deleteNotes(ids, { purge: true }),
      }
    );
    showMenu(x, y, items);
    return;
  }

  items.push(
    {
      label: entries.every((entry) => entry.note.important) ? "取消重要标记" : "标记为重要",
      kbd: "Ctrl I",
      action: () => toggleImportant(ids),
    },
    {
      label: ui.expanded.has(ids[0]) ? "收起" : "展开",
      action: () => toggleExpanded(ids),
    },
    { label: "编辑", kbd: "Enter", disabled: multi, action: () => startEditing(ids[0]) },
    { label: multi ? `创建 ${ids.length} 个副本` : "创建副本", kbd: "Ctrl D", action: () => duplicateNotes(ids) },
    { label: "合并笔记", disabled: !multi, action: () => mergeNotes(ids) },
    { label: multi ? `归档 ${ids.length} 条记录` : "归档", kbd: "Ctrl E", action: () => archiveNotes(ids) },
    { sep: true },
    {
      label: "移动到…",
      children: notes.visibleSections(store.state).map<MenuItem>((section) => ({
        label: section.title,
        disabled: !multi && first?.section.id === section.id,
        action: () => moveNotes(ids, section.id),
      })),
    },
    { sep: true },
    { label: multi ? `删除 ${ids.length} 条记录` : "删除", kbd: "Del", danger: true, action: () => deleteNotes(ids) }
  );
  showMenu(x, y, items);
}

// light pastel palette — used as a soft chip behind the section title, so it
// stays readable (dark text on pastel) in both light and dark themes
const SECTION_COLORS: { name: string; value: string }[] = [
  { name: "默认", value: "" },
  { name: "腮红", value: "#ffb3ba" },
  { name: "蜜桃", value: "#ffd6a5" },
  { name: "柠檬", value: "#fdffb6" },
  { name: "薄荷", value: "#caffbf" },
  { name: "天蓝", value: "#9bf6ff" },
  { name: "长春花蓝", value: "#a0c4ff" },
  { name: "薰衣草", value: "#bdb2ff" },
  { name: "玫瑰", value: "#ffc6ff" },
];

export function showSectionMenu(x: number, y: number, section: Section): void {
  const { state } = store;
  const items: MenuItem[] = [
    { label: "重命名", action: () => startRename(section) },
    {
      label: "颜色",
      children: SECTION_COLORS.map<MenuItem>((color) => ({
        label: color.name,
        swatch: color.value || undefined,
        checked: (section.color ?? "") === color.value,
        action: () => setSectionColor(section, color.value),
      })),
    },
    { sep: true },
    {
      label: "删除分区（保留记录）",
      disabled: state.sections.length < 2 && section.notes.length > 0,
      action: () => deleteSection(section.id, false),
    },
    {
      label: "删除分区及记录",
      danger: true,
      action: () => deleteSection(section.id, true),
    },
  ];
  showMenu(x, y, items);
}

/** "隐藏面板" / "退出 EText" — desktop only. */
function pushDesktopItems(items: MenuItem[]): void {
  if (!isDesktop) return;
  const toggleKeys = store.settings.shortcuts.togglePanel;
  items.push(
    { sep: true },
    {
      label: "隐藏面板",
      kbd: toggleKeys ? displayAccelerator(toggleKeys).replace(/\+/g, " ") : undefined,
      action: () => {
        void flushState();
        platform.hide();
      },
    },
    {
      label: "退出 EText",
      danger: true,
      // make sure the last edit is on its way to disk before the app goes
      action: () => void flushState().finally(() => platform.quit()),
    }
  );
}

/** The quick strip's ⋯ menu. */
export function showQuickMenu(x: number, y: number): void {
  const items: MenuItem[] = [
    { label: "历史…", kbd: "Ctrl H", action: () => openHistory() },
    { label: "撤销", kbd: "Ctrl+Z", disabled: !canUndo(), action: () => undo() },
    { sep: true },
    { label: "快捷键", kbd: "?", action: () => toggleCheatSheet() },
    { label: "设置…", kbd: "Ctrl+,", action: () => openSettings() },
  ];
  pushDesktopItems(items);
  showMenu(x, y, items);
}

/** The history view's ⋯ menu. */
export function showHistoryMenu(x: number, y: number): void {
  const items: MenuItem[] = [
    { label: "新建分区", action: () => addSection() },
    { label: "撤销", kbd: "Ctrl+Z", disabled: !canUndo(), action: () => undo() },
    { sep: true },
    { label: "快捷键", kbd: "?", action: () => toggleCheatSheet() },
    { label: "设置…", kbd: "Ctrl+,", action: () => openSettings() },
  ];
  pushDesktopItems(items);
  showMenu(x, y, items);
}
