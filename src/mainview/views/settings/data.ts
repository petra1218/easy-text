// Settings → Data: Archive and Trash (both hidden from the main list and
// managed here), where the notes are stored, and backups.

import type { Note } from "../../../shared/types";
import { deleteNotes, exportNotesFile, importNotesFile, restoreNotes } from "../../actions";
import { confirmAction } from "../../confirm";
import { h } from "../../dom";
import { archivedNotes, trashedNotes } from "../../notes";
import { isDesktop, platform } from "../../platform";
import { invalidate } from "../../render";
import { env, store } from "../../store";
import { SETTINGS_PAGE_SIZE, ui } from "../../ui";
import { actionRow } from "../controls";

const FOLDER_ICON =
  '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h4l2 2h5A2.5 2.5 0 0 1 20 7.5v10a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5z"/><path d="M4 8h16"/></svg>';

export function dataRows(): HTMLElement[] {
  return [...archiveRows(), ...trashRows(), ...storageRows()];
}

// ---------------------------------------------------------------------------
// Archive + Trash
// ---------------------------------------------------------------------------

/** Group heading with an optional count + clear-all button on the right. */
function binHeader(title: string, count: number, clearLabel: string, onClear: () => void): HTMLElement {
  const head = h("div", "set-group set-group-row");
  head.appendChild(h("span", undefined, count > 0 ? `${title} · ${count}` : title));
  if (count > 0) {
    const btn = h("button", "mini-btn danger", clearLabel);
    btn.addEventListener("click", onClear);
    head.appendChild(btn);
  }
  return head;
}

interface NoteBin {
  title: string;
  notes: Note[];
  emptyText: string;
  clearLabel: string;
  /** Ask before clear-all: only for removals that can't be undone. */
  confirmClear?: (count: number) => Promise<boolean>;
  /** Clear-all and per-note delete. */
  remove(ids: string[]): void;
  deleteLabel: string;
  visibleCount: number;
  showMore(count: number): void;
}

function binRows(bin: NoteBin): HTMLElement[] {
  const { notes } = bin;
  const rows: HTMLElement[] = [
    binHeader(bin.title, notes.length, bin.clearLabel, async () => {
      const ids = notes.map((note) => note.id);
      if (bin.confirmClear && !(await bin.confirmClear(ids.length))) return;
      bin.remove(ids);
      invalidate("settings");
    }),
  ];
  if (notes.length === 0) {
    rows.push(h("div", "set-note", bin.emptyText));
    return rows;
  }

  for (const note of notes.slice(0, bin.visibleCount)) {
    const row = h("div", "set-row");
    row.appendChild(h("div", "set-label ellipsis", note.text.replace(/\n+/g, " ")));

    const restore = h("button", "mini-btn", "恢复");
    restore.addEventListener("click", () => restoreNotes([note.id]));
    row.appendChild(restore);

    const del = h("button", "mini-btn danger", bin.deleteLabel);
    del.addEventListener("click", () => {
      bin.remove([note.id]);
      invalidate("settings");
    });
    row.appendChild(del);
    rows.push(row);
  }

  const remaining = notes.length - bin.visibleCount;
  if (remaining > 0) {
    const moreWrap = h("div", "load-more-wrap");
    const more = h(
      "button",
      "mini-btn load-more",
      `加载更多 · ${Math.min(SETTINGS_PAGE_SIZE, remaining)}`
    );
    more.title = `还有 ${remaining} 项`;
    more.addEventListener("click", () => {
      bin.showMore(Math.min(bin.visibleCount + SETTINGS_PAGE_SIZE, notes.length));
      invalidate("settings");
    });
    moreWrap.appendChild(more);
    rows.push(moreWrap);
  }
  return rows;
}

function archiveRows(): HTMLElement[] {
  return binRows({
    title: "归档",
    notes: archivedNotes(store.state),
    emptyText: "空。右键点击笔记 → 归档，即可存放到这里。",
    clearLabel: "清空归档",
    // "clear" archives → trash, so nothing is lost by accident
    remove: (ids) => deleteNotes(ids, { animate: false }),
    deleteLabel: "删除",
    visibleCount: ui.archiveVisibleCount,
    showMore: (count) => (ui.archiveVisibleCount = count),
  });
}

function trashRows(): HTMLElement[] {
  return binRows({
    title: "回收站",
    notes: trashedNotes(store.state),
    emptyText: "空。删除的笔记会进入这里，方便恢复。",
    clearLabel: "清空回收站",
    confirmClear: (count) =>
      confirmAction({
        title: "清空回收站？",
        message: `${count} 条笔记将被永久删除。此操作不可撤销。`,
        confirmLabel: "清空回收站",
        danger: true,
      }),
    remove: (ids) => deleteNotes(ids, { animate: false, purge: true }),
    deleteLabel: "永久删除",
    visibleCount: ui.trashVisibleCount,
    showMore: (count) => (ui.trashVisibleCount = count),
  });
}

// ---------------------------------------------------------------------------
// Storage + backups
// ---------------------------------------------------------------------------

function storageRows(): HTMLElement[] {
  const card = h("div", "storage-card");
  const icon = h("div", "storage-icon");
  icon.innerHTML = FOLDER_ICON;
  card.appendChild(icon);

  const body = h("div", "storage-body");
  const titleRow = h("div", "storage-title-row");
  titleRow.appendChild(h("div", "storage-title", isDesktop ? "本地数据文件夹" : "浏览器存储"));
  titleRow.appendChild(h("span", "storage-badge", "仅本地"));
  body.appendChild(titleRow);
  body.appendChild(
    h(
      "div",
      "storage-sub",
      isDesktop ? "笔记与设置仅保存在此设备" : "笔记与设置仅保存在此浏览器"
    )
  );
  body.appendChild(h("code", "storage-path", env.dataLocation));
  card.appendChild(body);

  if (isDesktop) {
    const open = h("button", "mini-btn", "打开文件夹");
    open.classList.add("storage-action");
    open.addEventListener("click", () => platform.openDataDir());
    card.appendChild(open);
  }

  return [
    h("div", "set-group", "存储"),
    card,
    actionRow("导出笔记", "将所有分区下载为 JSON 备份", "导出", () => {
      void exportNotesFile();
    }),
    actionRow("导入笔记", "用 JSON 备份替换全部内容", "导入", () => {
      void importNotesFile();
    }),
    h("div", "set-note", "无账号、无同步、无遥测。"),
  ];
}
