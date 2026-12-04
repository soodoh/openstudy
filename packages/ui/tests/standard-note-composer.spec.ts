import { expect, test } from "@playwright/test";

test.describe("StandardNoteComposer live preview, sanitization, sticky fields & duplicate warnings", () => {
  test("updates live Front/Back opaque-iframe preview across all 4 Standard Note Types and blocks zero-Card creation", async ({
    mount,
  }) => {
    const component = await mount("components/standard-note-composer/StandardAuthoring");

    // Initially empty -> 0 cards, Add Note disabled
    await expect(component.getByTestId("preview-card-count")).toHaveText("0 cards");
    await expect(component.getByTestId("zero-card-notice")).toBeVisible();
    await expect(component.getByRole("button", { name: "Add Note" })).toBeDisabled();

    // 1. Fill Basic Front & Back (including disallowed <script>) -> live preview updates in opaque iframe
    await component
      .getByLabel("Front", { exact: true })
      .fill('<b>Capital of Japan</b><script>alert("xss")</script>');
    await component.getByLabel("Back", { exact: true }).fill("Tokyo");

    await expect(component.getByTestId("preview-card-count")).toHaveText("1 card");
    await expect(component.getByRole("button", { name: "Add Note" })).toBeEnabled();

    const iframe = component.locator("iframe");
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
    await expect(iframe).toHaveAttribute("title", "Card front");

    const frame = component.frameLocator("iframe");
    await expect(frame.locator("#qa")).toContainText("Capital of Japan");
    await expect(frame.locator("#qa script")).toHaveCount(0);
    await expect(frame.locator("#qa")).not.toContainText("Tokyo");

    // Flip to Back preview inside the same opaque iframe
    await component.getByRole("button", { name: "Back", exact: true }).click();
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect(frame.locator("#qa")).toContainText("Tokyo");

    // Flip back to Front preview
    await component.getByRole("button", { name: "Front", exact: true }).click();
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(frame.locator("#qa")).toContainText("Capital of Japan");
    await expect(frame.locator("#qa")).not.toContainText("Tokyo");

    // 2. Switch to Basic (and reversed card) -> generates 2 cards and switches between Card 1 and Card 2
    await component.getByLabel("Note Type").selectOption({ label: "Basic (and reversed card)" });
    await expect(component.getByTestId("preview-card-count")).toHaveText("2 cards");
    await component.getByRole("button", { name: "Card 2" }).click();
    await expect(frame.locator("#qa")).toContainText("Tokyo");

    // 3. Switch to Basic (optional reversed card) -> 1 card until Add Reverse is filled
    await component
      .getByLabel("Note Type")
      .selectOption({ label: "Basic (optional reversed card)" });
    await expect(component.getByTestId("preview-card-count")).toHaveText("1 card");
    await component.getByLabel("Add Reverse", { exact: true }).fill("yes");
    await expect(component.getByTestId("preview-card-count")).toHaveText("2 cards");

    // 4. Switch to Basic (type in the answer) -> renders type input on Front without leaking expected answer
    await component.getByLabel("Note Type").selectOption({ label: "Basic (type in the answer)" });
    await expect(component.getByTestId("preview-card-count")).toHaveText("1 card");
    await expect(frame.locator("input#typeans")).toBeVisible();
    const frontHtml = await frame.locator("body").innerHTML();
    expect(frontHtml).not.toContain("Tokyo");
  });

  test("retains sticky fields across consecutive additions, manages hierarchical :: Tags, and shows non-blocking duplicate warning", async ({
    mount,
  }) => {
    const component = await mount("components/standard-note-composer/StandardAuthoring");

    // Select non-default Home Deck (Languages::Japanese) and verify it sticks on submit
    await component.getByLabel("Home Deck").selectOption({ label: "Languages::Japanese" });
    await expect(component.getByLabel("Home Deck")).toHaveValue("deck-jp");

    // Toggle sticky on Back field
    const stickyBack = component.getByRole("button", { name: "Sticky Back" });
    await expect(stickyBack).toHaveAttribute("aria-pressed", "false");
    await stickyBack.click();
    await expect(stickyBack).toHaveAttribute("aria-pressed", "true");

    // Fill Front & Back + add hierarchical :: tag
    await component.getByLabel("Front", { exact: true }).fill("Existing Prompt");
    await component.getByLabel("Back", { exact: true }).fill("Shared Context");

    // Advisory duplicate warning appears for "Existing Prompt" (seeded in story) but does NOT block save
    await expect(component.getByTestId("duplicate-warning")).toBeVisible();
    await expect(component.getByRole("button", { name: "Add Note" })).toBeEnabled();

    // Add and remove hierarchical :: tags
    await component.getByLabel("Add tag").fill("languages::japanese::n5");
    await component.getByRole("button", { name: "Add tag" }).click();
    await component.getByLabel("Add tag").fill("temp::remove");
    await component.getByLabel("Add tag").press("Enter");
    await expect(component.getByText("languages::japanese::n5")).toBeVisible();
    await component.getByRole("button", { name: "Remove tag temp::remove" }).click();
    await expect(component.getByText("temp::remove")).toHaveCount(0);

    // Save Note -> non-sticky Front resets, sticky Back and chosen Home Deck persist across consecutive additions!
    await component.getByRole("button", { name: "Add Note" }).click();
    await expect(component.getByTestId("submitted-count")).toHaveText("1");
    await expect(component.getByTestId("last-submitted-deck")).toHaveText("deck-jp");
    await expect(component.getByLabel("Home Deck")).toHaveValue("deck-jp");
    await expect(component.getByTestId("last-submitted-tags")).toHaveText(
      "languages::japanese::n5",
    );
    await expect(component.getByLabel("Front", { exact: true })).toHaveValue("");
    await expect(component.getByLabel("Back", { exact: true })).toHaveValue("Shared Context");
  });
});
