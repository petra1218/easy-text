// End-to-end: the Oxide view in a real browser (web mode, localStorage).
// Every test starts from a fresh browser context, i.e. a first run.

import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

const composer = (page: Page) => page.locator("#composer-input");
const card = (page: Page, text: string) => page.locator(".card", { hasText: text });
const section = (page: Page, title: string) =>
  page.locator(".section", { has: page.locator(".section-title", { hasText: title }) });

/** Add a note through the composer. `shown` is the rendered text, when markdown changes it. */
async function addNote(page: Page, text: string, shown = text) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
  await expect(card(page, shown)).toBeVisible();
}

/** Leave the composer so list shortcuts apply. */
async function leaveComposer(page: Page) {
  await composer(page).press("Escape");
  await expect(composer(page)).not.toBeFocused();
}

/** The persisted notes, straight from localStorage (saves are debounced 350ms). */
async function savedState(page: Page) {
  await page.waitForTimeout(500);
  return page.evaluate(() => JSON.parse(localStorage.getItem("oxide-state-v1") ?? "null"));
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".panel")).toBeVisible();
});

test("first run shows the welcome notes and an empty prompt queue", async ({ page }) => {
  await expect(section(page, "Welcome")).toBeVisible();
  await expect(section(page, "Prompt queue")).toBeVisible();
  await expect(card(page, "This is Oxide")).toBeVisible();
  await expect(page.locator(".card")).toHaveCount(4);
  await expect(page.locator("body")).toHaveClass(/web-mode/);
});

test("adds notes from the composer into the capture target and keeps them after a reload", async ({ page }) => {
  await addNote(page, "Ask for a calmer rewrite");
  await expect(section(page, "Prompt queue").locator(".card")).toHaveCount(1);
  await expect(composer(page)).toHaveValue("");
  await expect(composer(page)).toBeFocused();

  const state = await savedState(page);
  expect(JSON.stringify(state)).toContain("Ask for a calmer rewrite");

  await page.reload();
  await expect(card(page, "Ask for a calmer rewrite")).toBeVisible();
});

test("Shift+Enter makes a new line; Ctrl+Shift+Enter adds one note per line", async ({ page }) => {
  const input = composer(page);
  await input.click();
  await input.type("- first idea");
  await input.press("Shift+Enter");
  await expect(page.locator(".composer")).not.toHaveClass(/multiline/);
  await input.type("- second idea");
  await input.press("Shift+Enter");
  await input.type("3. third idea");
  await expect(page.locator(".composer")).toHaveClass(/multiline/);
  await expect(page.locator(".composer-hint")).toBeVisible();
  await input.press("Control+Shift+Enter");

  const queue = section(page, "Prompt queue").locator(".card-text");
  await expect(queue).toHaveText(["first idea", "second idea", "third idea"]);
  await expect(page.locator(".toast")).toContainText("Added 3 notes");
  await expect(input).toHaveValue("");
});

test("keyboard: navigate, mark done, edit in place", async ({ page }) => {
  await addNote(page, "Draft the changelog");
  await leaveComposer(page);

  await page.keyboard.press("Control+2"); // jump to the Prompt queue
  const target = card(page, "Draft the changelog");
  await expect(target).toHaveClass(/selected/);

  await page.keyboard.press("Space");
  await expect(target).toHaveClass(/done/);
  await page.keyboard.press("Space");
  await expect(target).not.toHaveClass(/done/);

  await page.keyboard.press("Enter");
  const editor = page.locator(".card-edit");
  await expect(editor).toBeFocused();
  await editor.fill("Draft the changelog for 2.0");
  await editor.press("Control+Enter");
  await expect(card(page, "Draft the changelog for 2.0")).toBeVisible();
  await expect(page.locator(".card-edit")).toHaveCount(0);
});

test("delete shows an Undo toast that brings the note back", async ({ page }) => {
  await addNote(page, "Temporary thought");
  await card(page, "Temporary thought").click();
  await page.keyboard.press("Delete");
  await expect(card(page, "Temporary thought")).toHaveCount(0);

  const toast = page.locator(".toast.show");
  await expect(toast).toContainText("Moved to Trash");
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(card(page, "Temporary thought")).toBeVisible();
  await expect(page.locator(".toast.show")).toHaveCount(0);
});

test("Ctrl+Z undoes an archive; archived notes can be restored from Settings", async ({ page }) => {
  await addNote(page, "Park this for later");
  await card(page, "Park this for later").click();
  await page.keyboard.press("Control+e");
  await expect(card(page, "Park this for later")).toHaveCount(0);
  await expect(page.locator(".toast.show")).toContainText("Archived");

  await page.keyboard.press("Control+z");
  await expect(card(page, "Park this for later")).toBeVisible();

  await card(page, "Park this for later").click();
  await page.keyboard.press("Control+e");
  await page.keyboard.press("Control+,");
  await page.locator(".seg-btn", { hasText: "Data" }).click();
  const row = page.locator(".set-row", { hasText: "Park this for later" });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Restore" }).click();
  await page.keyboard.press("Escape");
  await expect(card(page, "Park this for later")).toBeVisible();
});

test("search filters and highlights; Esc clears it", async ({ page }) => {
  await addNote(page, "Refactor the storage layer");
  await addNote(page, "Write release notes");
  await leaveComposer(page);
  await page.keyboard.press("/");
  await expect(page.locator("#search")).toBeFocused();
  await page.keyboard.type("storage");
  await expect(page.locator(".card")).toHaveCount(1);
  await expect(page.locator(".card mark")).toHaveText("storage");

  await page.keyboard.type("zzz");
  await expect(page.locator(".empty-hint")).toContainText("No notes match");

  await page.keyboard.press("Escape");
  await expect(page.locator("#search")).toHaveValue("");
  await expect(page.locator(".card")).toHaveCount(6);
});

test("? opens the keyboard cheat sheet; Esc closes it", async ({ page }) => {
  await page.locator(".list").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("?");
  const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("Jump to a section");
  await expect(sheet).toContainText("Add one note per line");
  await page.keyboard.press("Escape");
  await expect(page.locator(".keys-overlay")).toHaveCount(0);

  // also reachable from the ⋯ menu
  await page.getByTitle("Menu").click();
  await page.locator(".ctxmenu-item", { hasText: "Keyboard shortcuts" }).click();
  await expect(sheet).toBeVisible();
  await page.locator(".keys-close").click();
  await expect(page.locator(".keys-overlay")).toHaveCount(0);
});

test("right-click menu marks a note important and copies it", async ({ page }) => {
  await addNote(page, "Ship the **Tauri** build", "Ship the Tauri build");
  await card(page, "Ship the Tauri build").click({ button: "right" });
  await page.locator(".ctxmenu-item", { hasText: "Mark as Important" }).click();
  await expect(card(page, "Ship the Tauri build")).toHaveClass(/important/);
  await expect(card(page, "Ship the Tauri build").locator("strong")).toHaveText("Tauri");

  // the right-click left it selected
  await expect(card(page, "Ship the Tauri build")).toHaveClass(/selected/);
  await page.keyboard.press("Control+c");
  await expect(page.locator(".toast.show")).toContainText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Ship the **Tauri** build");
});

test("copy as a numbered list marks the notes done", async ({ page }) => {
  await addNote(page, "alpha step");
  await addNote(page, "beta step");
  await card(page, "alpha step").click();
  await card(page, "beta step").click({ modifiers: ["Shift"] });
  await page.keyboard.press("Control+Alt+c");
  await expect(page.locator(".toast.show")).toContainText("marked done");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("1. alpha step\n2. beta step");
  await expect(card(page, "alpha step")).toHaveClass(/done/);
  await expect(card(page, "beta step")).toHaveClass(/done/);
});

test("new sections can be created, renamed and jumped to", async ({ page }) => {
  await page.getByTitle("Menu").click();
  await page.locator(".ctxmenu-item", { hasText: "New section" }).click();
  const input = page.locator(".section-title-input");
  await expect(input).toBeFocused();
  await input.fill("Research");
  await input.press("Enter");
  await expect(section(page, "Research")).toBeVisible();

  // a reserved name is refused
  await section(page, "Research").locator(".section-title").dblclick();
  await page.locator(".section-title-input").fill("Trash");
  await page.locator(".section-title-input").press("Enter");
  await expect(page.locator(".toast.show")).toContainText("reserved");
  await expect(section(page, "Research")).toBeVisible();
});

/** A keydown sent while an IME composition is open (Enter/Esc confirm or cancel the candidate). */
async function composingKey(page: Page, selector: string, key: string, mods: { ctrlKey?: boolean } = {}) {
  await page.locator(selector).evaluate(
    (el, { key, mods }) =>
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key, isComposing: true, keyCode: 229, bubbles: true, cancelable: true, ...mods })
      ),
    { key, mods }
  );
}

test("IME: Enter and Esc that only finish a composition don't add, commit or cancel", async ({ page }) => {
  // composer: confirming a candidate with Enter must not add the half-typed note
  await composer(page).fill("にほん");
  await composingKey(page, "#composer-input", "Enter");
  await expect(composer(page)).toHaveValue("にほん");
  await expect(card(page, "にほん")).toHaveCount(0);
  await composer(page).press("Enter");
  await expect(card(page, "にほん")).toBeVisible();

  // editing a note: Esc closes the candidate list, not the editor (the draft survives)
  await leaveComposer(page);
  await card(page, "にほん").click();
  await page.keyboard.press("Enter");
  const editor = page.locator(".card-edit");
  await editor.fill("にほんご");
  await composingKey(page, ".card-edit", "Escape");
  await composingKey(page, ".card-edit", "Enter", { ctrlKey: true });
  await expect(editor).toHaveCount(1);
  await expect(editor).toHaveValue("にほんご");
  await editor.press("Control+Enter");
  await expect(card(page, "にほんご")).toBeVisible();

  // renaming a section
  await section(page, "Prompt queue").locator(".section-title").dblclick();
  const rename = page.locator(".section-title-input");
  await rename.fill("キュー");
  await composingKey(page, ".section-title-input", "Enter");
  await composingKey(page, ".section-title-input", "Escape");
  await expect(rename).toHaveCount(1);
  await rename.press("Enter");
  await expect(section(page, "キュー")).toBeVisible();

  // search: Esc mid-composition keeps the query
  await page.locator("#search").fill("にほ");
  await composingKey(page, "#search", "Escape");
  await expect(page.locator("#search")).toHaveValue("にほ");
});

test("double-click edits a note; selecting doesn't rebuild the cards", async ({ page }) => {
  const target = card(page, "Right-click a card");
  await target.evaluate((el) => ((el as HTMLElement & { marked?: boolean }).marked = true));
  await target.click();
  await expect(target).toHaveClass(/selected/);
  await page.keyboard.press("ArrowDown");
  await expect(target).not.toHaveClass(/selected/);
  // the same DOM node: a selection change only flips classes
  expect(await target.evaluate((el) => (el as HTMLElement & { marked?: boolean }).marked)).toBe(true);

  await target.dblclick();
  await expect(page.locator(".card-edit")).toBeFocused();
});

test("a list of 2,000 notes stays responsive while searching and moving the selection", async ({ page }) => {
  await page.waitForTimeout(500); // let the first-run save land before replacing it
  await page.evaluate(() => {
    const notes = Array.from({ length: 2000 }, (_, i) => ({ id: `n${i}`, text: `Note **${i}**`, done: false, createdAt: 1 }));
    localStorage.setItem(
      "oxide-state-v1",
      JSON.stringify({ sections: [{ id: "s", title: "Big", collapsed: false, notes }], activeSectionId: "s" })
    );
  });
  await page.reload();
  await expect(page.locator(".card")).toHaveCount(2000, { timeout: 15_000 });
  const timed = async (fn: () => Promise<void>) => {
    const start = Date.now();
    await fn();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r))));
    return Date.now() - start;
  };
  // filtering used to interleave layout reads and animation writes per card (~20s here)
  const search = await timed(() => page.locator("#search").fill("1"));
  await page.locator("#search").press("ArrowDown");
  const arrows = await timed(async () => {
    for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowDown");
  });
  expect(search).toBeLessThan(8000);
  expect(arrows).toBeLessThan(2000);
});

test("web: two open tabs don't overwrite each other's notes", async ({ page, context }) => {
  await page.waitForTimeout(500); // first-run save
  const other = await context.newPage();
  await other.goto("/");
  await expect(other.locator(".panel")).toBeVisible();

  await addNote(page, "Written in the first tab");
  await page.waitForTimeout(500); // saved
  // the second tab picks it up instead of holding on to its stale copy
  await expect(card(other, "Written in the first tab")).toBeVisible();
  await addNote(other, "Written in the second tab");
  await other.waitForTimeout(500);

  await page.reload();
  await expect(card(page, "Written in the first tab")).toBeVisible();
  await expect(card(page, "Written in the second tab")).toBeVisible();
});

test("an open edit is saved when the window loses focus or hides", async ({ page }) => {
  await addNote(page, "Half-finished thought");
  await card(page, "Half-finished thought").dblclick();
  const editor = page.locator(".card-edit");
  await expect(editor).toBeFocused();
  await editor.fill("Half-finished thought, now finished");
  // no blur of the field itself: the whole window goes away
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.waitForTimeout(100);
  const saved = await page.evaluate(() => localStorage.getItem("oxide-state-v1") ?? "");
  expect(saved).toContain("now finished");
  // still editing: nothing jumped under the cursor
  await expect(editor).toBeFocused();
});

test("an open menu owns the keyboard: Delete doesn't reach the list; arrows + Enter pick", async ({ page }) => {
  await addNote(page, "Menu keyboard note");
  await card(page, "Menu keyboard note").click({ button: "right" });
  await expect(page.locator(".ctxmenu")).toBeVisible();
  await page.keyboard.press("Delete");
  await page.keyboard.press(" ");
  await expect(card(page, "Menu keyboard note")).toBeVisible();
  await expect(card(page, "Menu keyboard note")).not.toHaveClass(/done/);
  await expect(page.locator(".ctxmenu")).toBeVisible();

  // ↓ ↓ … reaches "Mark as Important"; Enter picks it
  const items = page.locator(".ctxmenu .ctxmenu-item:not(.disabled)");
  const labels = await items.allTextContents();
  const target = labels.findIndex((l) => l.startsWith("Mark as Important"));
  expect(target).toBeGreaterThan(-1);
  for (let i = 0; i <= target; i++) await page.keyboard.press("ArrowDown");
  await expect(items.nth(target)).toHaveClass(/active/);
  await page.keyboard.press("Enter");
  await expect(page.locator(".ctxmenu:not(.closing)")).toHaveCount(0);
  await expect(card(page, "Menu keyboard note")).toHaveClass(/important/);
});

test("Empty trash asks first; Cancel keeps the notes", async ({ page }) => {
  await addNote(page, "Trash me eventually");
  await card(page, "Trash me eventually").click();
  await page.keyboard.press("Delete");
  // straight to Settings, while the card is still animating out: the Trash
  // must pick the note up once the delete lands
  await page.keyboard.press("Control+,");
  await page.locator(".settings-tabs .seg-btn", { hasText: "Data" }).click();
  const row = page.locator(".set-row", { hasText: "Trash me eventually" });
  await expect(row).toBeVisible();

  await page.getByRole("button", { name: "Empty trash" }).click();
  const ask = page.getByRole("alertdialog", { name: "Empty the Trash?" });
  await expect(ask).toContainText("1 note is deleted for good");
  await page.keyboard.press("Escape");
  await expect(ask).toHaveCount(0);
  await expect(row).toBeVisible();
  // Esc closed only the dialog, not Settings
  await expect(page.locator(".settings-title")).toBeVisible();

  await page.getByRole("button", { name: "Empty trash" }).click();
  await ask.getByRole("button", { name: "Empty trash" }).click();
  await expect(row).toHaveCount(0);
});

test("drag and drop moves a note into another section", async ({ page }) => {
  await addNote(page, "Move me");
  await card(page, "Move me").dragTo(section(page, "Welcome").locator(".section-header"));
  await expect(section(page, "Welcome").locator(".card", { hasText: "Move me" })).toBeVisible();
  await expect(section(page, "Prompt queue").locator(".card")).toHaveCount(0);
});

test("minimize to the pill and back", async ({ page }) => {
  await addNote(page, "Open task");
  await page.getByTitle("Minimize to pill").click();
  await expect(page.locator(".panel")).toHaveClass(/pill/);
  await expect(page.locator("#pill-label")).toHaveText("oxidized - 5 tasks");
  await page.locator("#pill-label").click();
  await expect(page.locator(".panel")).not.toHaveClass(/pill/);
  await expect(card(page, "Open task")).toBeVisible();
});

test("settings: tabs, theme, and they persist", async ({ page }) => {
  await page.keyboard.press("Control+,");
  await expect(page.locator(".settings-title")).toHaveText("Settings");
  // global shortcuts are desktop-only
  await expect(page.locator(".settings-tabs .seg-btn")).toHaveText(["General", "Data", "About"]);

  await page.locator(".set-row", { hasText: "Appearance" }).locator(".seg-btn", { hasText: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  await page.locator(".set-row", { hasText: "Hide completed" }).locator(".switch").click();

  await page.locator(".seg-btn", { hasText: "About" }).click();
  await expect(page.locator(".info-version")).toContainText(/^v\d+\.\d+\.\d+/);
  await expect(page.locator(".set-row", { hasText: "Updates" })).toBeVisible();

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const settings = await page.evaluate(() => JSON.parse(localStorage.getItem("oxide-settings-v1") ?? "{}"));
  expect(settings.theme).toBe("dark");
  expect(settings.hideCompleted).toBe(true);
});

test("check for updates reports a newer release", async ({ page }) => {
  await page.route("https://api.github.com/**", (route) =>
    route.fulfill({
      json: { tag_name: "v99.0.0", html_url: "https://github.com/HologramSteve/oxidized/releases/tag/v99.0.0" },
    })
  );
  await page.keyboard.press("Control+,");
  await page.locator(".seg-btn", { hasText: "About" }).click();
  const row = page.locator(".set-row", { hasText: "Updates" });
  await row.getByRole("button", { name: "Check" }).click();
  await expect(row).toContainText("v99.0.0 is available");
  await expect(row.getByRole("button", { name: "Download" })).toBeVisible();
});

test("export and import a backup", async ({ page }) => {
  await addNote(page, "Back me up");
  await page.keyboard.press("Control+,");
  await page.locator(".seg-btn", { hasText: "Data" }).click();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(".set-row", { hasText: "Export notes" }).getByRole("button").click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^etext-notes-\d{4}-\d{2}-\d{2}\.json$/);
  const path = await download.path();
  const backup = JSON.parse(readFileSync(path, "utf8"));
  expect(JSON.stringify(backup.state)).toContain("Back me up");

  // wipe the note, then import the backup
  backup.state.sections.forEach((s: { notes: { text: string }[] }) => {
    for (const n of s.notes) if (n.text === "Back me up") n.text = "Restored from backup";
  });
  // no native dialogs: the macOS webview can't show them
  page.on("dialog", () => {
    throw new Error("unexpected native dialog");
  });
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator(".set-row", { hasText: "Import notes" }).getByRole("button").click(),
  ]);
  await chooser.setFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  const ask = page.getByRole("alertdialog", { name: "Replace all notes?" });
  await expect(ask).toContainText("can't be undone");
  await ask.getByRole("button", { name: "Replace" }).click();
  await expect(page.locator(".toast.show")).toContainText("Notes imported");
  await page.keyboard.press("Escape");
  await expect(card(page, "Restored from backup")).toBeVisible();
});

test("an unreadable saved state is kept aside and the app still starts", async ({ page }) => {
  await savedState(page); // let the first-run save land before replacing it
  await page.evaluate(() => localStorage.setItem("oxide-state-v1", "{ definitely not json"));
  await page.reload();
  await expect(card(page, "This is Oxide")).toBeVisible();
  const stashed = await page.evaluate(() => localStorage.getItem("oxide-state-v1.unreadable"));
  expect(stashed).toBe("{ definitely not json");
});

test.describe("in a desktop-sized window", () => {
  test.use({ viewport: { width: 380, height: 680 } });

  test("a tall context menu stays inside the window", async ({ page }) => {
    // the section menu (colors, move, delete…) is the tallest one
    await section(page, "Prompt queue").locator(".section-title").click({ button: "right" });
    const menu = page.locator(".ctxmenu");
    await expect(menu).toBeVisible();
    await page.waitForTimeout(250); // let the open animation finish
    const box = (await menu.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(680);
    expect(box.x + box.width).toBeLessThanOrEqual(380);
    await expect(page.locator(".ctxmenu-item", { hasText: "Delete section and notes" })).toBeInViewport();
  });

  test("toasts sit above the composer, even when it grows", async ({ page }) => {
    await addNote(page, "Toast anchor note");
    // leave a multi-line draft in the composer so it is taller than usual
    const input = composer(page);
    await input.type("draft line one");
    await input.press("Shift+Enter");
    await input.type("draft line two");
    await card(page, "Toast anchor note").click();
    await page.keyboard.press("Delete");
    const toast = page.locator(".toast.show");
    await expect(toast).toContainText("Moved to Trash");
    await page.waitForTimeout(250); // let the slide-in finish
    const t = (await toast.boundingBox())!;
    const c = (await page.locator(".composer").boundingBox())!;
    expect(c.height).toBeGreaterThan(50);
    expect(t.y + t.height).toBeLessThanOrEqual(c.y);
  });

  test("a showing toast moves up when the composer grows", async ({ page }) => {
    await addNote(page, "Grow test note");
    await card(page, "Grow test note").click();
    await page.keyboard.press("Delete");
    const toast = page.locator(".toast.show");
    await expect(toast).toContainText("Moved to Trash");
    const input = composer(page);
    await input.click();
    for (const line of ["one", "two", "three"]) {
      await input.type(line);
      await input.press("Shift+Enter");
    }
    await page.waitForTimeout(250);
    const t = (await toast.boundingBox())!;
    const c = (await page.locator(".composer").boundingBox())!;
    expect(c.height).toBeGreaterThan(60);
    expect(t.y + t.height).toBeLessThanOrEqual(c.y);
  });
});
