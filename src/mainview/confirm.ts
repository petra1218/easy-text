// 面板内确认框，用于不可撤销的操作（清空回收站、导入）。
// window.confirm() is no use here: the macOS webview (WKWebView under wry)
// implements no JavaScript dialogs, so it returns false without asking.
// Enter confirms, Esc or a click outside cancels.

import { h, panelEl } from "./dom";

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
}

let open: { overlay: HTMLElement; settle: (ok: boolean) => void } | null = null;

export function isConfirmOpen(): boolean {
  return open !== null;
}

function close(ok: boolean): void {
  if (!open) return;
  const { overlay, settle } = open;
  open = null;
  document.removeEventListener("keydown", onKey, true);
  overlay.classList.remove("show");
  setTimeout(() => overlay.remove(), 180);
  settle(ok);
}

function onKey(e: KeyboardEvent): void {
  if (!open) return;
  // the dialog owns the keyboard while it is up
  e.stopPropagation();
  if (e.key === "Escape") {
    e.preventDefault();
    close(false);
  } else if (e.key === "Enter") {
    e.preventDefault();
    close(true);
  } else if (e.key !== "Tab") {
    e.preventDefault();
  }
}

/** Ask before doing something that can't be undone. Resolves true on confirm. */
export function confirmAction(opts: ConfirmOptions): Promise<boolean> {
  close(false); // one at a time
  const panel = panelEl() ?? document.body;
  return new Promise((resolve) => {
    const overlay = h("div", "keys-overlay confirm-overlay");
    const card = h("div", "keys-card confirm-card");
    card.setAttribute("role", "alertdialog");
    card.setAttribute("aria-label", opts.title);
    card.appendChild(h("div", "confirm-title", opts.title));
    card.appendChild(h("div", "confirm-message", opts.message));
    const actions = h("div", "confirm-actions");
    const cancel = h("button", "mini-btn", "取消");
    cancel.addEventListener("click", () => close(false));
    const ok = h("button", "mini-btn " + (opts.danger ? "danger-solid" : "primary"), opts.confirmLabel);
    ok.addEventListener("click", () => close(true));
    actions.append(cancel, ok);
    card.appendChild(actions);
    overlay.appendChild(card);
    overlay.addEventListener("mousedown", (e) => {
      if (e.target === overlay) close(false);
    });
    // keep clicks inside from reaching the list's click-to-deselect and menus
    overlay.addEventListener("click", (e) => e.stopPropagation());
    panel.appendChild(overlay);
    open = { overlay, settle: resolve };
    document.addEventListener("keydown", onKey, true);
    requestAnimationFrame(() => {
      overlay.classList.add("show");
      ok.focus();
    });
  });
}
