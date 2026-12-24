// Note and section operations on an AppState.
//
// Pure data manipulation: no DOM, no sounds, no persistence — the callers in
// actions.ts add those. Everything here mutates the state it is given and is
// covered by tests/notes.test.ts.

import {
  ARCHIVE_TITLE,
  TRASH_TITLE,
  isArchive,
  isHidden,
  isTrash,
  newId,
} from "../shared/state";
import type { AppState, Note, Section } from "../shared/types";

export interface NoteEntry {
  note: Note;
  section: Section;
}

export type CopyFormat = "plain" | "numbered" | "markdown";

/** Where every new note lands. */
export const INBOX_TITLE = "收件箱";

/** Which slice of the notes the history view shows. */
export type HistoryFilter =
  | { kind: "all" }
  | { kind: "important" }
  | { kind: "section"; sectionId: string }
  | { kind: "archive" }
  | { kind: "trash" };

// ---------------------------------------------------------------------------
// Construction
// ---------------------------------------------------------------------------

export function createSection(title: string, collapsed = false): Section {
  return { id: newId(), title, collapsed, notes: [] };
}

function createNote(text: string): Note {
  // `done` is a legacy field: old data still carries it, nothing writes it now.
  return { id: newId(), text, done: false, createdAt: Date.now() };
}

/** First-run content. */
export function seedState(): AppState {
  const inbox = createSection(INBOX_TITLE);
  inbox.notes = [
    "**这是 EText** —— 悬浮在屏幕上的随手记录。看着别的东西时想到什么，在这里敲一行回车。",
    "回车 = 记录 + 复制到剪贴板，输入框随即清空；`Shift+Enter` 换行，最多 5 行。",
    "按 `Esc` 缩成胶囊，草稿会留着；点胶囊或按 `Ctrl+Shift+Space` 再展开。",
    "历史在 `⋯` 菜单里（或按 `Ctrl+H`）：可搜索、按分区筛选、归档与恢复。",
  ].map(createNote);
  return { sections: [inbox], activeSectionId: inbox.id };
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** Sections shown in the history view (everything but Archive and Trash). */
export function visibleSections(state: AppState): Section[] {
  return state.sections.filter((section) => !isHidden(section));
}

export function firstVisibleSection(state: AppState): Section | undefined {
  return state.sections.find((section) => !isHidden(section));
}

export function findSection(state: AppState, sectionId: string): Section | undefined {
  return state.sections.find((section) => section.id === sectionId);
}

export function findEntry(state: AppState, id: string): NoteEntry | null {
  for (const section of state.sections) {
    for (const note of section.notes) {
      if (note.id === id) return { note, section };
    }
  }
  return null;
}

/** The given notes with their sections, in storage order. */
export function findEntries(state: AppState, ids: Iterable<string>): NoteEntry[] {
  const want = new Set(ids);
  const out: NoteEntry[] = [];
  if (want.size === 0) return out;
  for (const section of state.sections) {
    for (const note of section.notes) {
      if (want.has(note.id)) out.push({ note, section });
    }
  }
  return out;
}

export function matchesQuery(note: Note, query: string): boolean {
  if (!query) return true;
  return note.text.toLowerCase().includes(query.toLowerCase());
}

/**
 * The history timeline: every note of the filtered slice, newest first,
 * regardless of which section it sits in.
 */
export function timelineEntries(state: AppState, query: string, filter: HistoryFilter): NoteEntry[] {
  let sections: Section[];
  if (filter.kind === "archive") sections = state.sections.filter(isArchive);
  else if (filter.kind === "trash") sections = state.sections.filter(isTrash);
  else sections = visibleSections(state);

  const out: NoteEntry[] = [];
  for (const section of sections) {
    if (filter.kind === "section" && section.id !== filter.sectionId) continue;
    for (const note of section.notes) {
      if (filter.kind === "important" && !note.important) continue;
      if (!matchesQuery(note, query)) continue;
      out.push({ note, section });
    }
  }
  return out.sort((a, b) => b.note.createdAt - a.note.createdAt);
}

export function archivedNotes(state: AppState): Note[] {
  return state.sections.filter(isArchive).flatMap((section) => section.notes);
}

export function trashedNotes(state: AppState): Note[] {
  return state.sections.filter(isTrash).flatMap((section) => section.notes);
}

export function formatForCopy(notes: Note[], format: CopyFormat): string {
  const oneLine = (note: Note) => note.text.replace(/\n+/g, " ");
  if (format === "numbered") return notes.map((note, i) => `${i + 1}. ${oneLine(note)}`).join("\n");
  // markdown bullet list, one item per note
  if (format === "markdown") return notes.map((note) => `- ${oneLine(note)}`).join("\n");
  return notes.map((note) => note.text).join("\n\n");
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

function hiddenSection(state: AppState, find: (s: Section) => boolean, title: string): Section {
  let section = state.sections.find(find);
  if (!section) {
    section = createSection(title, true);
    state.sections.push(section);
  }
  return section;
}

function trashSection(state: AppState): Section {
  return hiddenSection(state, isTrash, TRASH_TITLE);
}

function archiveSection(state: AppState): Section {
  return hiddenSection(state, isArchive, ARCHIVE_TITLE);
}

/** The section new notes land in — created at the front when missing. */
export function inboxSection(state: AppState): Section {
  let section = state.sections.find((s) => !isHidden(s) && s.title === INBOX_TITLE);
  if (!section) {
    section = createSection(INBOX_TITLE);
    state.sections.unshift(section);
  }
  state.activeSectionId = section.id;
  return section;
}

/** Pull notes out of every section (except `keep`), in storage order. */
function takeNotes(state: AppState, ids: Iterable<string>, keep?: Section): Note[] {
  const want = new Set(ids);
  const taken: Note[] = [];
  if (want.size === 0) return taken;
  for (const section of state.sections) {
    if (section === keep) continue;
    const stay: Note[] = [];
    for (const note of section.notes) {
      if (want.has(note.id)) taken.push(note);
      else stay.push(note);
    }
    if (stay.length !== section.notes.length) section.notes = stay;
  }
  return taken;
}

/** Add a note to the inbox. The text keeps its line breaks. */
export function addNote(state: AppState, text: string): Note | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const note = createNote(trimmed);
  inboxSection(state).notes.push(note);
  return note;
}

/** Same any-then-all rule for the important flag. Returns the new flag, or null if nothing matched. */
export function toggleImportant(state: AppState, ids: Iterable<string>): boolean | null {
  const entries = findEntries(state, ids);
  if (entries.length === 0) return null;
  const important = entries.some((entry) => !entry.note.important);
  for (const { note } of entries) {
    if (important) note.important = true;
    else delete note.important;
  }
  return important;
}

/** Soft delete: move notes into the Trash section. Returns the moved notes. */
export function trashNotes(state: AppState, ids: Iterable<string>): Note[] {
  const trash = trashSection(state);
  const moving = takeNotes(state, ids, trash);
  const now = Date.now();
  for (const note of moving) note.deletedAt = now;
  trash.notes.push(...moving);
  return moving;
}

/** Hard delete. */
export function purgeNotes(state: AppState, ids: Iterable<string>): Note[] {
  return takeNotes(state, ids);
}

/** Move notes to the end of a section. Leaving the Trash clears the deleted mark. */
export function moveNotesToSection(state: AppState, ids: Iterable<string>, sectionId: string): Note[] {
  const dest = findSection(state, sectionId);
  if (!dest) return [];
  const moving = takeNotes(state, ids);
  if (!isTrash(dest)) for (const note of moving) delete note.deletedAt;
  dest.notes.push(...moving);
  return moving;
}

/** Insert a copy right after each note. Returns the copies in storage order. */
export function duplicateNotes(state: AppState, ids: Iterable<string>): Note[] {
  const want = new Set(ids);
  const copies: Note[] = [];
  if (want.size === 0) return copies;
  for (const section of state.sections) {
    if (!section.notes.some((note) => want.has(note.id))) continue;
    const next: Note[] = [];
    for (const note of section.notes) {
      next.push(note);
      if (!want.has(note.id)) continue;
      const copy: Note = { ...note, id: newId(), createdAt: Date.now() };
      next.push(copy);
      copies.push(copy);
    }
    section.notes = next;
  }
  return copies;
}

/**
 * Join notes into the first one (storage order), separated by blank lines.
 * The others are removed for good — their text lives on in the merged note.
 */
export function mergeNotes(state: AppState, ids: Iterable<string>): Note | null {
  const entries = findEntries(state, ids);
  if (entries.length < 2) return null;
  const first = entries[0].note;
  first.text = entries.map((entry) => entry.note.text).join("\n\n");
  purgeNotes(
    state,
    entries.slice(1).map((entry) => entry.note.id)
  );
  return first;
}

export function archiveNotes(state: AppState, ids: Iterable<string>): Note[] {
  return moveNotesToSection(state, ids, archiveSection(state).id);
}

/** Bring notes back from Archive/Trash into the inbox. */
export function restoreNotes(state: AppState, ids: Iterable<string>): Note[] {
  return moveNotesToSection(state, ids, inboxSection(state).id);
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

/** Append a section. New notes keep landing in the inbox. */
export function addSection(state: AppState, title: string): Section {
  const section = createSection(title || "新分区");
  state.sections.push(section);
  return section;
}

/**
 * Remove a section. Its notes either go to the Trash (`withNotes`) or move
 * to the inbox.
 */
export function deleteSection(state: AppState, sectionId: string, withNotes: boolean): boolean {
  const index = state.sections.findIndex((section) => section.id === sectionId);
  if (index === -1) return false;
  const [removed] = state.sections.splice(index, 1);
  if (removed.notes.length > 0) {
    if (withNotes) {
      // soft delete: the section's notes survive in the trash
      const now = Date.now();
      for (const note of removed.notes) note.deletedAt = now;
      trashSection(state).notes.push(...removed.notes);
    } else {
      inboxSection(state).notes.push(...removed.notes);
    }
  }
  if (state.activeSectionId === sectionId) {
    state.activeSectionId = firstVisibleSection(state)?.id ?? "";
  }
  return true;
}

// ---------------------------------------------------------------------------
// Undo (delete / archive). Soft-moves are reversible; purges are not.
// ---------------------------------------------------------------------------

export interface Placement {
  note: Note;
  sectionId: string;
  index: number;
}

/** Remember where notes are, so a later move can be reversed. */
export function snapshotPlacements(state: AppState, ids: Iterable<string>): Placement[] {
  const want = new Set(ids);
  const out: Placement[] = [];
  if (want.size === 0) return out;
  for (const section of state.sections) {
    section.notes.forEach((note, index) => {
      if (want.has(note.id)) out.push({ note: { ...note }, sectionId: section.id, index });
    });
  }
  return out;
}

/** Put notes back where a snapshot found them. Returns the restored note ids. */
export function restorePlacements(state: AppState, placements: Placement[]): string[] {
  // the notes as they are now: edits made since the snapshot (e.g. after
  // restoring one from the Trash by hand) must survive the undo
  const live = new Map(
    takeNotes(
      state,
      placements.map((placement) => placement.note.id)
    ).map((note) => [note.id, note])
  );
  const restored: string[] = [];
  for (const placement of placements) {
    const dest = findSection(state, placement.sectionId) ?? firstVisibleSection(state);
    if (!dest) continue;
    const note: Note = { ...(live.get(placement.note.id) ?? placement.note) };
    if (!isTrash(dest)) delete note.deletedAt;
    const index = Math.max(0, Math.min(placement.index, dest.notes.length));
    dest.notes.splice(index, 0, note);
    restored.push(note.id);
  }
  return restored;
}
