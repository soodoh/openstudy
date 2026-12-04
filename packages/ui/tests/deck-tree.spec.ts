import { expect, test } from "@playwright/test";

test.describe("DeckTree hierarchical deck management", () => {
  test("displays rolled-up New/Learn/Due counts identically whether collapsed or expanded, and triggers click-to-study", async ({
    mount,
  }) => {
    const component = await mount("components/deck-tree/InteractiveHierarchy");

    // Parent row shows rolled-up counts (respecting Limits Start From Top)
    const languagesRow = component.getByTestId("deck-row-deck-lang");
    await expect(languagesRow).toBeVisible();
    await expect(languagesRow.getByTestId("deck-count-new")).toHaveText("10");
    await expect(languagesRow.getByTestId("deck-count-learn")).toHaveText("2");
    await expect(languagesRow.getByTestId("deck-count-due")).toHaveText("3");

    // Child and grandchild rows visible when expanded
    await expect(component.getByTestId("deck-row-deck-jp")).toBeVisible();
    await expect(component.getByTestId("deck-row-deck-vocab")).toBeVisible();

    // Collapse Languages -> children hidden, parent rolled-up counts unchanged
    await component.getByRole("button", { name: "Collapse Languages" }).click();
    await expect(component.getByTestId("deck-row-deck-jp")).toHaveCount(0);
    await expect(component.getByTestId("deck-row-deck-vocab")).toHaveCount(0);
    await expect(languagesRow.getByTestId("deck-count-new")).toHaveText("10");
    await expect(languagesRow.getByTestId("deck-count-learn")).toHaveText("2");
    await expect(languagesRow.getByTestId("deck-count-due")).toHaveText("3");

    // Re-expand Languages -> descendants reappear
    await component.getByRole("button", { name: "Expand Languages" }).click();
    await expect(component.getByTestId("deck-row-deck-jp")).toBeVisible();
    await expect(component.getByTestId("deck-row-deck-vocab")).toBeVisible();

    // Clicking a deck selects it for Active Review (#40 hook point)
    await component.getByRole("button", { name: /Study Japanese/i }).click();
    await expect(component.getByTestId("selected-deck-id")).toHaveText("deck-jp");
  });

  test("creates top-level Deck and subdeck, renames Deck, and moves Deck via cycle-safe parent picker", async ({
    mount,
  }) => {
    const component = await mount("components/deck-tree/InteractiveHierarchy");

    // 1. Create top-level Deck
    await component.getByRole("button", { name: "New Deck" }).click();
    const createDialog = component.getByRole("dialog", { name: "Create Deck" });
    await expect(createDialog).toBeVisible();
    await createDialog.getByLabel("Deck name").fill("Science");
    await createDialog.getByRole("button", { name: "Create Deck" }).click();
    await expect(component.getByText("Science", { exact: true })).toBeVisible();

    // 2. Create subdeck under Languages
    await component.getByRole("button", { name: "Actions for Languages" }).click();
    await component.getByRole("menuitem", { name: "Create subdeck" }).click();
    const subDialog = component.getByRole("dialog", { name: /Create Subdeck/i });
    await subDialog.getByLabel("Deck name").fill("Kanji");
    await subDialog.getByRole("button", { name: "Create Deck" }).click();
    await expect(component.getByText("Kanji", { exact: true })).toBeVisible();

    // 3. Rename Vocab -> Core Vocab
    await component.getByRole("button", { name: "Actions for Vocab" }).click();
    await component.getByRole("menuitem", { name: "Rename deck" }).click();
    const renameDialog = component.getByRole("dialog", { name: /Rename Deck/i });
    await renameDialog.getByLabel("Deck name").fill("Core Vocab");
    await renameDialog.getByRole("button", { name: "Save name" }).click();
    await expect(component.getByText("Core Vocab", { exact: true })).toBeVisible();

    // 4. Open Move dialog on Languages: its own descendants (Japanese, Core Vocab, Kanji) and itself MUST NOT be selectable targets
    await component.getByRole("button", { name: "Actions for Languages" }).click();
    await component.getByRole("menuitem", { name: "Move deck" }).click();
    const moveLangDialog = component.getByRole("dialog", { name: /Move Deck/i });
    const langParentOptions = await moveLangDialog
      .getByLabel("Parent Deck")
      .locator("option")
      .allTextContents();
    expect(langParentOptions).toContain("Top level (no parent)");
    expect(langParentOptions).toContain("Science");
    expect(langParentOptions.some((label) => label.includes("Languages"))).toBe(false);
    expect(langParentOptions.some((label) => label.includes("Japanese"))).toBe(false);
    expect(langParentOptions.some((label) => label.includes("Core Vocab"))).toBe(false);
    await moveLangDialog.getByRole("button", { name: "Cancel" }).click();

    // 5. Move Core Vocab under Science
    await component.getByRole("button", { name: "Actions for Core Vocab" }).click();
    await component.getByRole("menuitem", { name: "Move deck" }).click();
    const moveVocabDialog = component.getByRole("dialog", { name: /Move Deck/i });
    await moveVocabDialog.getByLabel("Parent Deck").selectOption({ label: "Science" });
    await moveVocabDialog.getByRole("button", { name: "Move Deck" }).click();

    await expect(component.getByTestId("deck-row-deck-vocab")).toHaveAttribute(
      "data-deck-path",
      "Science::Core Vocab",
    );
  });
});
