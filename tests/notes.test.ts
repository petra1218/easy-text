import { describe, expect, test } from "bun:test";
import * as notes from "../src/mainview/notes";
import { isArchive, isTrash } from "../src/shared/state";
import type { AppState, Note, Section } from "../src/shared/types";

function note(id: string, extra: Partial<Note> = {}): Note {
  return { id, text: `text ${id}`, done: false, createdAt: 1, ...extra };
}

function section(id: string, noteIds: string[], extra: Partial<Section> = {}): Section {
  return { id, title: id, collapsed: false, notes: noteIds.map((n) => note(n)), ...extra };
}

/** Two visible sections: A = [a1 a2 a3], B = [b1 b2]. */
function sample(): AppState {
  return {
    sections: [section("A", ["a1", "a2", "a3"]), section("B", ["b1", "b2"])],
    activeSectionId: "B",
  };
}

const ids = (state: AppState, sectionId: string) =>
  notes.findSection(state, sectionId)!.notes.map((n) => n.id);
const trash = (state: AppState) => state.sections.find(isTrash);
const archive = (state: AppState) => state.sections.find(isArchive);
const inbox = (state: AppState) => state.sections.find((s) => s.title === notes.INBOX_TITLE);

describe("addNote", () => {
  test("appends to the inbox, trimmed, line breaks kept", () => {
    const state = sample();
    const added = notes.addNote(state, "  hello\nworld  ");
    expect(added?.text).toBe("hello\nworld");
    expect(inbox(state)!.notes.map((n) => n.id)).toEqual([added!.id]);
    expect(state.activeSectionId).toBe(inbox(state)!.id);
  });

  test("reuses an existing inbox", () => {
    const state = sample();
    state.sections.unshift(section(notes.INBOX_TITLE, ["i1"]));
    const added = notes.addNote(state, "x");
    expect(inbox(state)!.notes.map((n) => n.id)).toEqual(["i1", added!.id]);
  });

  test("ignores blank text", () => {
    const state = sample();
    expect(notes.addNote(state, "   \n ")).toBeNull();
    expect(inbox(state)).toBeUndefined();
  });

  test("never lands in a hidden section", () => {
    const state = sample();
    notes.trashNotes(state, ["a1"]);
    const added = notes.addNote(state, "x");
    expect(inbox(state)!.notes.map((n) => n.id)).toEqual([added!.id]);
    expect(trash(state)!.notes.map((n) => n.id)).toEqual(["a1"]);
  });

  test("creates the inbox when no section is visible", () => {
    const state: AppState = { sections: [], activeSectionId: "" };
    const added = notes.addNote(state, "x");
    expect(state.sections).toHaveLength(1);
    expect(state.sections[0].title).toBe(notes.INBOX_TITLE);
    expect(state.sections[0].notes).toEqual([added!]);
    expect(state.activeSectionId).toBe(state.sections[0].id);
  });
});

describe("trash / purge / restore", () => {
  test("trashNotes moves notes into a Trash section and stamps them", () => {
    const state = sample();
    const moved = notes.trashNotes(state, ["a2", "b1"]);
    expect(moved.map((n) => n.id)).toEqual(["a2", "b1"]);
    expect(ids(state, "A")).toEqual(["a1", "a3"]);
    expect(ids(state, "B")).toEqual(["b2"]);
    expect(trash(state)!.notes.every((n) => typeof n.deletedAt === "number")).toBe(true);
  });

  test("trashing an already trashed note leaves it alone", () => {
    const state = sample();
    notes.trashNotes(state, ["a1"]);
    const stamp = trash(state)!.notes[0].deletedAt;
    expect(notes.trashNotes(state, ["a1"])).toEqual([]);
    expect(trash(state)!.notes).toHaveLength(1);
    expect(trash(state)!.notes[0].deletedAt).toBe(stamp);
  });

  test("purgeNotes removes for good", () => {
    const state = sample();
    notes.purgeNotes(state, ["a1", "b2"]);
    expect(notes.findEntry(state, "a1")).toBeNull();
    expect(notes.findEntry(state, "b2")).toBeNull();
    expect(trash(state)).toBeUndefined();
  });

  test("restoreNotes brings a trashed note back into the inbox", () => {
    const state = sample();
    notes.trashNotes(state, ["b1"]);
    notes.restoreNotes(state, ["b1"]);
    expect(inbox(state)!.notes.map((n) => n.id)).toEqual(["b1"]);
    expect(notes.findEntry(state, "b1")!.note.deletedAt).toBeUndefined();
  });

  test("restoreNotes creates the inbox when only hidden sections remain", () => {
    const state: AppState = { sections: [section("A", ["a1"])], activeSectionId: "A" };
    notes.deleteSection(state, "A", true);
    notes.restoreNotes(state, ["a1"]);
    const visible = notes.visibleSections(state);
    expect(visible).toHaveLength(1);
    expect(visible[0].title).toBe(notes.INBOX_TITLE);
    expect(visible[0].notes.map((n) => n.id)).toEqual(["a1"]);
  });

  test("archiveNotes moves notes into an Archive section", () => {
    const state = sample();
    notes.archiveNotes(state, ["a1"]);
    expect(archive(state)!.notes.map((n) => n.id)).toEqual(["a1"]);
    expect(notes.archivedNotes(state)).toHaveLength(1);
    expect(notes.visibleSections(state).map((s) => s.id)).toEqual(["A", "B"]);
  });
});

describe("undo placements", () => {
  test("a trashed note returns to its exact slot", () => {
    const state = sample();
    const snapshot = notes.snapshotPlacements(state, ["a2", "b1"]);
    notes.trashNotes(state, ["a2", "b1"]);
    const restored = notes.restorePlacements(state, snapshot);
    expect(restored).toEqual(["a2", "b1"]);
    expect(ids(state, "A")).toEqual(["a1", "a2", "a3"]);
    expect(ids(state, "B")).toEqual(["b1", "b2"]);
    expect(notes.findEntry(state, "a2")!.note.deletedAt).toBeUndefined();
    expect(trash(state)!.notes).toHaveLength(0);
  });

  test("keeps changes made to the note after the snapshot", () => {
    // delete, restore it from the Trash, edit it — then a late Ctrl+Z
    const state = sample();
    const snapshot = notes.snapshotPlacements(state, ["a2"]);
    notes.trashNotes(state, ["a2"]);
    notes.restoreNotes(state, ["a2"]);
    const live = notes.findEntry(state, "a2")!.note;
    live.text = "edited after restore";
    notes.restorePlacements(state, snapshot);
    const back = notes.findEntry(state, "a2")!;
    expect(back.section.id).toBe("A");
    expect(back.note.text).toBe("edited after restore");
    expect(ids(state, "A")).toEqual(["a1", "a2", "a3"]);
  });

  test("falls back to the first visible section when the origin is gone", () => {
    const state = sample();
    const snapshot = notes.snapshotPlacements(state, ["b1"]);
    notes.trashNotes(state, ["b1"]);
    notes.deleteSection(state, "B", true);
    notes.restorePlacements(state, snapshot);
    expect(ids(state, "A")).toContain("b1");
  });
});

describe("moving", () => {
  test("moveNotesToSection appends in storage order", () => {
    const state = sample();
    notes.moveNotesToSection(state, ["a3", "a1"], "B");
    expect(ids(state, "A")).toEqual(["a2"]);
    expect(ids(state, "B")).toEqual(["b1", "b2", "a1", "a3"]);
  });
});

describe("duplicate / merge", () => {
  test("duplicateNotes inserts each copy right after its original", () => {
    const state = sample();
    const copies = notes.duplicateNotes(state, ["a1", "a3"]);
    expect(copies).toHaveLength(2);
    expect(ids(state, "A")).toEqual(["a1", copies[0].id, "a2", "a3", copies[1].id]);
    expect(copies[0].text).toBe("text a1");
    expect(new Set(ids(state, "A")).size).toBe(5);
  });

  test("mergeNotes joins into the first note in storage order", () => {
    const state = sample();
    const merged = notes.mergeNotes(state, ["b1", "a1", "a3"]);
    expect(merged?.id).toBe("a1");
    expect(merged?.text).toBe("text a1\n\ntext a3\n\ntext b1");
    expect(ids(state, "A")).toEqual(["a1", "a2"]);
    expect(ids(state, "B")).toEqual(["b2"]);
    expect(trash(state)).toBeUndefined();
  });

  test("mergeNotes needs at least two notes", () => {
    expect(notes.mergeNotes(sample(), ["a1"])).toBeNull();
  });
});

describe("sections", () => {
  test("deleteSection with notes sends them to the Trash", () => {
    const state = sample();
    notes.deleteSection(state, "B", true);
    expect(notes.findSection(state, "B")).toBeUndefined();
    expect(trash(state)!.notes.map((n) => n.id)).toEqual(["b1", "b2"]);
    expect(state.activeSectionId).toBe("A");
  });

  test("deleteSection keeping notes moves them to the inbox", () => {
    const state = sample();
    notes.deleteSection(state, "B", false);
    expect(inbox(state)!.notes.map((n) => n.id)).toEqual(["b1", "b2"]);
    expect(ids(state, "A")).toEqual(["a1", "a2", "a3"]);
  });

  test("deleteSection keeping notes of the last visible section makes a new home", () => {
    const state: AppState = { sections: [section("A", ["a1"])], activeSectionId: "A" };
    notes.deleteSection(state, "A", false);
    const visible = notes.visibleSections(state);
    expect(visible).toHaveLength(1);
    expect(visible[0].title).toBe(notes.INBOX_TITLE);
    expect(visible[0].notes.map((n) => n.id)).toEqual(["a1"]);
    expect(state.activeSectionId).toBe(visible[0].id);
  });
});

describe("queries", () => {
  test("timelineEntries returns every visible note, newest first", () => {
    const state = sample();
    notes.findEntry(state, "a1")!.note.createdAt = 300;
    notes.findEntry(state, "a2")!.note.createdAt = 100;
    notes.findEntry(state, "a3")!.note.createdAt = 200;
    notes.findEntry(state, "b1")!.note.createdAt = 400;
    notes.findEntry(state, "b2")!.note.createdAt = 50;
    expect(notes.timelineEntries(state, "", { kind: "all" }).map((e) => e.note.id)).toEqual([
      "b1",
      "a1",
      "a3",
      "a2",
      "b2",
    ]);
  });

  test("timelineEntries applies the search", () => {
    const state = sample();
    notes.findEntry(state, "a2")!.note.text = "Needle here";
    expect(notes.timelineEntries(state, "needle", { kind: "all" }).map((e) => e.note.id)).toEqual(["a2"]);
    expect(notes.timelineEntries(state, "TEXT B", { kind: "all" }).map((e) => e.note.id)).toEqual(["b1", "b2"]);
  });

  test("timelineEntries filters by section, important, archive and trash", () => {
    const state = sample();
    notes.findEntry(state, "a1")!.note.important = true;
    notes.archiveNotes(state, ["b1"]);
    notes.trashNotes(state, ["a2"]);
    expect(notes.timelineEntries(state, "", { kind: "section", sectionId: "B" }).map((e) => e.note.id)).toEqual(["b2"]);
    expect(notes.timelineEntries(state, "", { kind: "important" }).map((e) => e.note.id)).toEqual(["a1"]);
    expect(notes.timelineEntries(state, "", { kind: "archive" }).map((e) => e.note.id)).toEqual(["b1"]);
    expect(notes.timelineEntries(state, "", { kind: "trash" }).map((e) => e.note.id)).toEqual(["a2"]);
  });

  test("formatForCopy", () => {
    const list = [note("1", { text: "one\ntwo" }), note("2", { text: "three" })];
    expect(notes.formatForCopy(list, "plain")).toBe("one\ntwo\n\nthree");
    expect(notes.formatForCopy(list, "numbered")).toBe("1. one two\n2. three");
    expect(notes.formatForCopy(list, "markdown")).toBe("- one two\n- three");
  });
});
