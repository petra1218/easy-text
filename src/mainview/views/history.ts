// The history view: a search box, filter chips and a flat timeline of note
// cards — newest first, grouped by day, across every section.
//
// The chrome (top bar, filter bar) is built once. The timeline itself is
// rebuilt from state on every render — cheap at this size, and it keeps the
// DOM a pure function of the model. Events are delegated to the list
// container, so rebuilding never leaves stale handlers behind, and an
// in-progress edit survives a rebuild because its draft lives in ui state.

import type { Section } from "../../shared/types";
import {
  cancelEdit,
  cancelRename,
  commitEdit,
  commitRename,
  navigateTo,
  setHistoryFilter,
  startEditing,
  startRename,
} from "../actions";
import { allowMotion, DRAG_CLASS, fitTextarea, h, isComposing, NO_DRAG_CLASS } from "../dom";
import { highlightMatches, mdToHtml } from "../markdown";
import { closeMenu, isMenuOpen } from "../menu";
import { showHistoryMenu, showNoteMenu, showSectionMenu } from "../menus";
import { timelineEntries, visibleSections, type NoteEntry } from "../notes";
import { isDesktop, platform } from "../platform";
import { invalidate } from "../render";
import { clearSelection, clickSelect, hasSelection } from "../selection";
import { store } from "../store";
import { searchQuery, ui } from "../ui";

const SEARCH_ICON =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.5" y2="16.5"/></svg>';

let listEl: HTMLElement;
let filterEl: HTMLElement;
// true while the list's children are being swapped: blur events fired by
// removing a focused field are not the user leaving it
let rendering = false;

export interface HistoryView {
  /** Top bar, filter chips, timeline — in panel order. */
  nodes: HTMLElement[];
}

export function createHistoryView(): HistoryView {
  listEl = h("div", "list");
  listEl.id = "list";
  filterEl = h("div", "filters");
  bindListEvents();
  bindBackgroundClick();
  return { nodes: [buildTopbar(), filterEl, listEl] };
}

// ---------------------------------------------------------------------------
// Chrome
// ---------------------------------------------------------------------------

function buildTopbar(): HTMLElement {
  const topbar = h("div", "topbar");
  if (isDesktop) topbar.classList.add(DRAG_CLASS);

  const back = h("button", `iconbtn ${NO_DRAG_CLASS}`, "‹");
  back.title = "返回速记 (Esc)";
  back.addEventListener("click", () => navigateTo("quick"));
  topbar.appendChild(back);

  const searchwrap = h("div", `searchwrap ${NO_DRAG_CLASS}`);
  searchwrap.innerHTML = SEARCH_ICON;
  const search = h("input");
  search.type = "text";
  search.placeholder = "搜索";
  search.value = ui.query;
  search.id = "search";
  search.addEventListener("input", () => {
    ui.query = search.value;
    invalidate();
  });
  search.addEventListener("keydown", (e) => {
    if (isComposing(e)) {
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape") {
      e.stopPropagation();
      if (ui.query) {
        ui.query = "";
        search.value = "";
        invalidate();
      } else {
        search.blur();
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      search.blur();
      focusFirstCard();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      search.blur();
      return;
    }
    e.stopPropagation();
  });
  searchwrap.appendChild(search);
  topbar.appendChild(searchwrap);

  const menuBtn = h("button", `iconbtn ${NO_DRAG_CLASS}`, "⋯");
  menuBtn.title = "菜单";
  menuBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (isMenuOpen()) {
      closeMenu();
      return;
    }
    const r = menuBtn.getBoundingClientRect();
    showHistoryMenu(r.left, r.bottom + 4);
  });
  topbar.appendChild(menuBtn);

  return topbar;
}

/** Rebuild the filter chips from state. */
function renderFilters(): void {
  const chips: HTMLElement[] = [];
  const filter = ui.filter;
  const chip = (label: string, on: boolean, run: () => void, section?: Section) => {
    const el = h("button", "chip" + (on ? " on" : ""));
    if (section?.color) {
      const dot = h("span", "chip-dot");
      dot.style.background = section.color;
      el.appendChild(dot);
    }
    el.appendChild(h("span", undefined, label));
    el.addEventListener("click", run);
    chips.push(el);
    return el;
  };

  chip("全部", filter.kind === "all", () => setHistoryFilter({ kind: "all" }));
  chip("重要", filter.kind === "important", () => setHistoryFilter({ kind: "important" }));

  for (const section of visibleSections(store.state)) {
    const renaming = ui.renaming?.id === section.id ? ui.renaming : null;
    if (renaming) {
      const input = h("input", "chip-input");
      input.value = renaming.draft;
      input.addEventListener("input", () => {
        renaming.draft = input.value;
      });
      input.addEventListener("blur", () => {
        if (rendering || !input.isConnected) return;
        commitRename(renaming);
      });
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (isComposing(e)) return;
        if (e.key === "Enter") commitRename(renaming);
        if (e.key === "Escape") cancelRename(renaming);
      });
      chips.push(input);
      continue;
    }
    const el = chip(
      section.title,
      filter.kind === "section" && filter.sectionId === section.id,
      () => setHistoryFilter({ kind: "section", sectionId: section.id }),
      section
    );
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      showSectionMenu(e.clientX, e.clientY, section);
    });
    el.addEventListener("dblclick", (e) => {
      e.preventDefault();
      e.stopPropagation();
      startRename(section);
    });
  }

  chip("归档", filter.kind === "archive", () => setHistoryFilter({ kind: "archive" }));
  chip("回收站", filter.kind === "trash", () => setHistoryFilter({ kind: "trash" }));

  filterEl.replaceChildren(...chips);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/** Rebuild the timeline from state (top bar is left alone). */
export function renderHistory(): void {
  const query = searchQuery();
  const previousRects = captureCardRects();
  const fieldSelection = activeFieldSelection();

  const entries = timelineEntries(store.state, query, ui.filter);
  const content = document.createDocumentFragment();
  let editingShown = false;
  let bucket = "";
  for (const entry of entries) {
    const label = dayBucket(entry.note.createdAt);
    if (label !== bucket) {
      bucket = label;
      content.appendChild(h("div", "daygroup", label));
    }
    content.appendChild(buildCard(entry));
    if (ui.editing?.id === entry.note.id) editingShown = true;
  }
  if (entries.length === 0) {
    content.appendChild(h("div", "empty-hint", query ? "没有匹配的记录。" : emptyText()));
  }

  rendering = true;
  try {
    listEl.replaceChildren(content);
    renderFilters();
  } finally {
    rendering = false;
  }

  // the one-shot animation flags were for this render only
  ui.animEnter.clear();
  ui.animPop.clear();
  // an edit whose note is no longer listed can't be finished — drop it
  if (ui.editing && !editingShown) ui.editing = null;
  if (ui.renaming && !store.state.sections.some((s) => s.id === ui.renaming?.id)) ui.renaming = null;

  focusEditField(fieldSelection);
  playCardMoves(previousRects);
}

/**
 * Selection / focus changed, nothing else: update the cards in place. A
 * rebuild here would cost a full list render per arrow key, and would swap
 * the card out between the two clicks of a double-click (no dblclick fires).
 */
export function renderSelection(): void {
  listEl.querySelectorAll<HTMLElement>(".card[data-id]").forEach((card) => {
    const id = card.dataset.id!;
    card.classList.toggle("selected", ui.selected.has(id));
    card.classList.toggle("focused", ui.focusedId === id);
  });
}

function emptyText(): string {
  switch (ui.filter.kind) {
    case "important":
      return "还没有标记重要的记录。";
    case "archive":
      return "归档是空的。";
    case "trash":
      return "回收站是空的。";
    case "section":
      return "这个分区还没有记录。";
    default:
      return "还没有记录。\n在速记条里输入，回车保存。";
  }
}

function startOfDay(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** 今天 / 昨天 / 本周 / 本月 / 更早 */
function dayBucket(ts: number): string {
  const now = Date.now();
  const days = Math.round((startOfDay(now) - startOfDay(ts)) / 86_400_000);
  if (days <= 0) return "今天";
  if (days === 1) return "昨天";
  if (days < 7) return "本周";
  const d = new Date(ts);
  const n = new Date(now);
  if (d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth()) return "本月";
  return "更早";
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.getFullYear() === new Date().getFullYear() ? `${date} ${time}` : `${d.getFullYear()}-${date} ${time}`;
}

function buildCard({ note, section }: NoteEntry): HTMLElement {
  const card = h("div", "card");
  card.dataset.id = note.id;
  if (note.important) card.classList.add("important");
  if (ui.selected.has(note.id)) card.classList.add("selected");
  if (ui.focusedId === note.id) card.classList.add("focused");
  if (ui.expanded.has(note.id)) card.classList.add("expanded");
  card.tabIndex = -1;
  if (ui.animEnter.has(note.id)) card.classList.add("anim-in");
  if (ui.animPop.has(note.id)) card.classList.add("anim-settle");

  const editing = ui.editing?.id === note.id ? ui.editing : null;
  if (editing) {
    const ta = h("textarea", "card-edit");
    ta.value = editing.draft;
    ta.addEventListener("input", () => {
      editing.draft = ta.value;
      fitTextarea(ta);
    });
    ta.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (isComposing(e)) return;
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) commitEdit(editing);
      if (e.key === "Escape") cancelEdit(editing);
    });
    ta.addEventListener("blur", () => {
      if (rendering || !ta.isConnected) return;
      commitEdit(editing);
    });
    card.appendChild(ta);
    return card;
  }

  const body = h("div", "card-body");
  const textEl = h("div", "card-text");
  textEl.innerHTML = mdToHtml(note.text);
  highlightMatches(textEl, searchQuery());
  body.appendChild(textEl);

  // time and section are always visible — they are what makes it a history
  const meta = h("div", "card-meta");
  const when = h("span", "card-when", formatTime(note.createdAt));
  when.title = new Date(note.createdAt).toLocaleString();
  meta.appendChild(when);
  const sec = h("span", "card-section", section.title);
  if (section.color) {
    sec.classList.add("tinted");
    sec.style.background = section.color;
  }
  meta.appendChild(sec);
  body.appendChild(meta);
  card.appendChild(body);

  return card;
}

// ---------------------------------------------------------------------------
// Edit-field focus across rebuilds
// ---------------------------------------------------------------------------

interface FieldSelection {
  start: number;
  end: number;
}

/** Caret/selection of the focused edit field, so a rebuild can restore it. */
function activeFieldSelection(): FieldSelection | null {
  const el = document.activeElement;
  if (!(el instanceof HTMLTextAreaElement) || !el.classList.contains("card-edit")) return null;
  const end = el.value.length;
  return { start: el.selectionStart ?? end, end: el.selectionEnd ?? end };
}

function focusEditField(previous: FieldSelection | null): void {
  const field = listEl.querySelector<HTMLTextAreaElement>(".card-edit");
  if (!field) return;
  // a field that just opened may scroll into view; one that was merely
  // rebuilt must not yank the list around
  field.focus({ preventScroll: previous !== null });
  const end = field.value.length;
  field.setSelectionRange(previous?.start ?? end, previous?.end ?? end);
  fitTextarea(field);
}

// ---------------------------------------------------------------------------
// FLIP move animations
// ---------------------------------------------------------------------------

/** Positions of every visible card, for FLIP move animations. */
function captureCardRects(): Map<string, DOMRect> {
  const rects = new Map<string, DOMRect>();
  listEl.querySelectorAll<HTMLElement>(".card[data-id]").forEach((el) => {
    if (el.classList.contains("anim-out")) return;
    rects.set(el.dataset.id!, el.getBoundingClientRect());
  });
  return rects;
}

/** Slide cards from their old position to the new one (delete-shift). */
function playCardMoves(previous: Map<string, DOMRect>): void {
  if (previous.size === 0 || !allowMotion()) return;
  // measure every card first, then animate: interleaving the two forces a
  // layout per card (seconds with a few thousand notes)
  const view = listEl.getBoundingClientRect();
  const onScreen = (r: DOMRect) => r.bottom >= view.top && r.top <= view.bottom;
  const moves: { el: HTMLElement; dx: number; dy: number }[] = [];
  listEl.querySelectorAll<HTMLElement>(".card[data-id]").forEach((el) => {
    if (el.classList.contains("anim-in")) return; // brand new, has its own entrance
    const old = previous.get(el.dataset.id!);
    if (!old) return;
    const now = el.getBoundingClientRect();
    // a move that starts and ends out of sight needn't play
    if (!onScreen(old) && !onScreen(now)) return;
    const dx = old.left - now.left;
    const dy = old.top - now.top;
    if (Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
    moves.push({ el, dx, dy });
  });
  for (const { el, dx, dy } of moves) {
    // glide past the target a touch and settle back, instead of a hard stop
    el.animate(
      [
        { transform: `translate(${dx}px, ${dy}px)` },
        { transform: `translate(${-dx * 0.06}px, ${-dy * 0.06}px)`, offset: 0.7 },
        { transform: "none" },
      ],
      { duration: 400, easing: "cubic-bezier(0.3, 0.75, 0.35, 1)" }
    );
  }
}

// ---------------------------------------------------------------------------
// Events (delegated to the list container)
// ---------------------------------------------------------------------------

function cardAt(target: EventTarget | null): { el: HTMLElement; id: string } | null {
  const el = (target as HTMLElement | null)?.closest?.<HTMLElement>(".card");
  const id = el?.dataset.id;
  return el && id ? { el, id } : null;
}

/** A card with an open editor behaves like a plain text field, not like a card. */
function isEditing(id: string): boolean {
  return ui.editing?.id === id;
}

function focusFirstCard(): void {
  const first = listEl.querySelector<HTMLElement>(".card[data-id]");
  if (!first?.dataset.id) return;
  clickSelect(first.dataset.id, { toggle: false, range: false });
}

function bindListEvents(): void {
  listEl.addEventListener("click", (e) => {
    const card = cardAt(e.target);
    if (!card || isEditing(card.id)) return;
    const target = e.target as HTMLElement;
    const link = target.closest("a");
    if (link) {
      e.preventDefault();
      e.stopPropagation();
      const href = link.getAttribute("href");
      if (href) platform.openExternal(href);
      return;
    }
    clickSelect(card.id, { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey });
  });

  listEl.addEventListener("dblclick", (e) => {
    const card = cardAt(e.target);
    if (card && !isEditing(card.id)) startEditing(card.id);
  });

  listEl.addEventListener("contextmenu", (e) => {
    const card = cardAt(e.target);
    if (!card || isEditing(card.id)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!ui.selected.has(card.id)) clickSelect(card.id, { toggle: false, range: false });
    showNoteMenu(e.clientX, e.clientY);
  });
}

/**
 * Clicking bare space (list gaps, panel padding) releases the selection —
 * but grab-anywhere window drags also end in a click, so only when the mouse
 * didn't actually travel.
 */
function bindBackgroundClick(): void {
  let downAt: { x: number; y: number } | null = null;
  window.addEventListener(
    "mousedown",
    (e) => {
      downAt = { x: e.screenX, y: e.screenY };
    },
    true
  );
  document.addEventListener("click", (e) => {
    if (!hasSelection()) return;
    const target = e.target as HTMLElement | null;
    if (!target?.matches?.(".panel, .list, .daygroup")) return;
    if (downAt && Math.abs(e.screenX - downAt.x) + Math.abs(e.screenY - downAt.y) > 4) return;
    clearSelection();
    invalidate("selection");
  });
}
