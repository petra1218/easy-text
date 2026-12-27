// Context menu / dropdown component. One menu is open at a time.
//
// On the quick strip the HWND is only ~76px tall — a full menu would be
// clipped. Desktop temporarily grows the transparent window (fit_menu) so the
// menu can paint below the strip; the panel itself stays content-sized and is
// restored when the menu closes (restore_menu).

import { h } from "./dom";
import { isDesktop, platform } from "./platform";

export interface MenuItem {
  label?: string;
  kbd?: string;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  // small colored circle before the label (color picker entries)
  swatch?: string;
  sep?: boolean;
  // group: an inline header followed by its items
  children?: MenuItem[];
  action?: () => void;
}

const CLOSE_ANIMATION_MS = 140;
const EDGE_MARGIN = 8;

let openMenu: HTMLElement | null = null;
// when the current menu was opened (guards against transient blur)
let menuShownAt = 0;
/** Desktop grew the HWND for this menu — restore on close. */
let menuGrewWindow = false;

export function isMenuOpen(): boolean {
  return openMenu !== null;
}

export function closeMenu(): void {
  const menu = openMenu;
  if (!menu) return;
  openMenu = null;
  menu.classList.add("closing");
  setTimeout(() => menu.remove(), CLOSE_ANIMATION_MS);
  if (menuGrewWindow) {
    menuGrewWindow = false;
    platform.restoreMenu();
  }
}

function menuItemEl(item: MenuItem): HTMLElement {
  const el = h(
    "div",
    "ctxmenu-item" + (item.danger ? " danger" : "") + (item.disabled ? " disabled" : "")
  );
  const label = h("span", "ctxmenu-label");
  if (item.checked) label.appendChild(document.createTextNode("✓ "));
  if (item.swatch) {
    const swatch = h("span", "ctxmenu-swatch");
    swatch.style.background = item.swatch;
    label.appendChild(swatch);
  }
  label.appendChild(document.createTextNode(item.label ?? ""));
  el.appendChild(label);
  if (item.kbd) el.appendChild(h("span", "ctxmenu-kbd", item.kbd));
  el.addEventListener("click", (e) => {
    e.stopPropagation();
    closeMenu();
    item.action?.();
  });
  el.addEventListener("mouseenter", () => {
    el.parentElement?.querySelector(".ctxmenu-item.active")?.classList.remove("active");
  });
  return el;
}

function placeMenu(menu: HTMLElement, x: number, y: number): void {
  const maxLeft = window.innerWidth - menu.offsetWidth - EDGE_MARGIN;
  const maxTop = window.innerHeight - menu.offsetHeight - EDGE_MARGIN;
  menu.style.left = Math.max(EDGE_MARGIN, Math.min(x, maxLeft)) + "px";
  menu.style.top = Math.max(EDGE_MARGIN, Math.min(y, maxTop)) + "px";
}

function mountMenu(items: MenuItem[]): HTMLElement {
  const menu = h("div", "ctxmenu");
  for (const item of items) {
    if (item.sep) {
      menu.appendChild(h("div", "ctxmenu-sep"));
    } else if (item.children) {
      menu.appendChild(h("div", "ctxmenu-sub", item.label ?? ""));
      for (const child of item.children) menu.appendChild(menuItemEl(child));
    } else {
      menu.appendChild(menuItemEl(item));
    }
  }
  return menu;
}

export function showMenu(x: number, y: number, items: MenuItem[]): void {
  closeMenu();
  const menu = mountMenu(items);
  // Measure off-screen first so we know how tall the HWND must be.
  menu.style.visibility = "hidden";
  menu.style.left = "0";
  menu.style.top = "0";
  document.body.appendChild(menu);
  const needW = Math.ceil(Math.max(window.innerWidth, x + menu.offsetWidth + EDGE_MARGIN));
  const needH = Math.ceil(Math.max(window.innerHeight, y + menu.offsetHeight + EDGE_MARGIN));
  const needsGrow = isDesktop && (needH > window.innerHeight + 1 || needW > window.innerWidth + 1);

  const finish = () => {
    menu.style.visibility = "";
    placeMenu(menu, x, y);
    openMenu = menu;
    menuShownAt = Date.now();
  };

  if (!needsGrow) {
    finish();
    return;
  }

  menuGrewWindow = true;
  void platform
    .fitMenu(needW, needH)
    .then(() => requestAnimationFrame(finish))
    .catch(() => {
      menuGrewWindow = false;
      finish();
    });
}

/**
 * Keyboard control of the open menu: arrows move the highlight, Enter picks,
 * Esc closes. Every other key is swallowed so it can't act on the list behind
 * the menu (Delete with notes selected, Space, …). Returns true when the key
 * was the menu's to handle, i.e. whenever a menu is open.
 */
export function handleMenuKey(e: KeyboardEvent): boolean {
  const menu = openMenu;
  if (!menu) return false;
  const items = [...menu.querySelectorAll<HTMLElement>(".ctxmenu-item:not(.disabled)")];
  const current = menu.querySelector<HTMLElement>(".ctxmenu-item.active");
  const move = (step: number) => {
    if (items.length === 0) return;
    const at = current ? items.indexOf(current) : step > 0 ? -1 : 0;
    const next = items[(at + step + items.length) % items.length]!;
    current?.classList.remove("active");
    next.classList.add("active");
    next.scrollIntoView({ block: "nearest" });
  };
  e.preventDefault();
  e.stopPropagation();
  if (e.key === "Escape") closeMenu();
  else if (e.key === "ArrowDown") move(1);
  else if (e.key === "ArrowUp") move(-1);
  else if ((e.key === "Enter" || e.key === " ") && current) current.click();
  return true;
}

/** Wire up the ways a menu gets dismissed. Call once at boot. */
export function initMenuDismissal(): void {
  document.addEventListener("click", () => closeMenu());
  document.addEventListener("contextmenu", (e) => {
    // close a stale menu when right-clicking empty space
    if (openMenu && !(e.target as HTMLElement).closest(".ctxmenu")) closeMenu();
  });
  window.addEventListener("blur", () => {
    // clicking Oxide while another app has focus fires a transient blur right
    // as the menu opens (activation churn) — don't let it kill the fresh menu
    if (Date.now() - menuShownAt < 300) return;
    closeMenu();
  });
}
