// 快捷键速查表：按 ?（或 ⋯ → 快捷键）打开，列出所有按键
// listing every key. Esc, ?, or a click outside the card closes it.
//
// On the quick strip the HWND is only ~76px tall — the overlay would crush
// into a header pill. Desktop temporarily grows the window (fit_menu) and
// the panel fills it (.keys-open) for the duration of the sheet.

import { displayAccelerator } from "./accelerator";
import { h, panelEl } from "./dom";
import { isDesktop, platform } from "./platform";
import { store } from "./store";

const PANEL_KEYS: [string, string][] = [
  ["↑ ↓", "在记录间移动 · Shift 扩展选择"],
  ["Enter", "编辑选中的记录"],
  ["Ctrl C", "复制 · Ctrl Alt C 复制为列表"],
  ["Ctrl A", "全选可见记录"],
  ["Ctrl D", "创建副本"],
  ["Ctrl I", "标记重要"],
  ["Ctrl M", "合并选中的记录"],
  ["Ctrl E", "归档"],
  ["Del", "移入回收站（回收站内为永久删除）"],
  ["Ctrl Z", "撤销删除或归档"],
  ["Ctrl 1–9", "筛选到第 N 个分区"],
  ["/ 或 Ctrl F", "搜索"],
  ["Ctrl H", "打开 / 关闭历史"],
  ["Esc", "清搜索 → 清选择 → 回速记条"],
  ["Ctrl ,", "设置"],
  ["?", "显示此快捷键表"],
];

const COMPOSER_KEYS: [string, string][] = [
  ["Enter", "保存并复制到剪贴板"],
  ["Shift Enter", "换行（最多 5 行）"],
  ["Esc", "缩成胶囊（草稿保留）"],
];

/** Logical size that fits the sheet on the quick strip. */
const CHEAT_FIT_W = 360;
const CHEAT_FIT_H = 460;

let overlay: HTMLElement | null = null;
let cheatGrewWindow = false;

export function isCheatSheetOpen(): boolean {
  return overlay !== null;
}

export function closeCheatSheet(): void {
  if (!overlay) return;
  const leaving = overlay;
  overlay = null;
  leaving.classList.remove("show");
  setTimeout(() => leaving.remove(), 180);
  panelEl()?.classList.remove("keys-open");
  if (cheatGrewWindow) {
    cheatGrewWindow = false;
    platform.restoreMenu();
  }
}

function group(title: string, rows: [string, string][]): HTMLElement[] {
  const nodes: HTMLElement[] = [h("div", "keys-group", title)];
  for (const [keys, what] of rows) {
    const row = h("div", "keys-row");
    const kbd = h("span", "keys-kbd");
    for (const part of keys.split(" ")) kbd.appendChild(h("kbd", undefined, part));
    row.appendChild(kbd);
    row.appendChild(h("span", "keys-what", what));
    nodes.push(row);
  }
  return nodes;
}

function globalKeys(): [string, string][] {
  const s = store.settings.shortcuts;
  const rows: [string, string][] = [];
  const add = (acc: string, what: string) => {
    if (acc) rows.push([displayAccelerator(acc).replace(/\+/g, " "), what]);
  };
  add(s.togglePanel, "显示 / 隐藏 EText");
  add(s.captureClipboard, "捕获剪贴板");
  add(s.snapWindow, "吸附到指定位置");
  if (s.doubleShiftCapture) {
    const key = s.doubleTapKey === "ctrl" ? "Ctrl" : s.doubleTapKey === "alt" ? "Alt" : "Shift";
    rows.push([`${key} ${key}`, "捕获选中文本（Windows）"]);
  }
  return rows;
}

function mountSheet(panel: HTMLElement): void {
  const backdrop = h("div", "keys-overlay");
  const card = h("div", "keys-card");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "快捷键");
  const head = h("div", "keys-head");
  head.appendChild(h("div", "keys-title", "快捷键"));
  const close = h("button", "iconbtn keys-close", "×");
  close.title = "关闭 (Esc)";
  close.addEventListener("click", closeCheatSheet);
  head.appendChild(close);
  card.appendChild(head);
  const body = h("div", "keys-body");
  body.append(...group("在历史中", PANEL_KEYS), ...group("在速记条中", COMPOSER_KEYS));
  if (isDesktop) body.append(...group("全局", globalKeys()));
  card.appendChild(body);
  backdrop.appendChild(card);
  backdrop.addEventListener("mousedown", (e) => {
    if (e.target === backdrop) closeCheatSheet();
  });
  panel.appendChild(backdrop);
  overlay = backdrop;
  requestAnimationFrame(() => backdrop.classList.add("show"));
}

export function toggleCheatSheet(): void {
  if (overlay) {
    closeCheatSheet();
    return;
  }
  const panel = panelEl();
  if (!panel) return;

  const needsGrow =
    isDesktop && (window.innerHeight < 380 || window.innerWidth < 300);
  if (needsGrow) {
    cheatGrewWindow = true;
    panel.classList.add("keys-open");
    void platform
      .fitMenu(Math.max(CHEAT_FIT_W, window.innerWidth), CHEAT_FIT_H)
      .then(() => requestAnimationFrame(() => mountSheet(panel)))
      .catch(() => {
        cheatGrewWindow = false;
        panel.classList.remove("keys-open");
        mountSheet(panel);
      });
    return;
  }
  mountSheet(panel);
}
