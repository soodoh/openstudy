import { expect, type Page, test } from "@playwright/test";

/** Records whether `duplicate-warning` is ever rendered, even briefly, from now on. */
async function watchDuplicateWarning(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __duplicateWarningSeen: boolean };
    w.__duplicateWarningSeen = false;
    const check = () => {
      if (document.querySelector('[data-testid="duplicate-warning"]')) {
        w.__duplicateWarningSeen = true;
      }
    };
    new MutationObserver(check).observe(document.body, { childList: true, subtree: true });
    check();
  });
  return () =>
    page.evaluate(
      () => (window as unknown as { __duplicateWarningSeen: boolean }).__duplicateWarningSeen,
    );
}

test.describe("StandardNoteComposer live preview, sanitization, sticky fields & duplicate warnings", () => {
  test("updates live Front/Back opaque-iframe preview across all 4 Standard Note Types and blocks zero-Card creation", async ({
    mount,
  }) => {
    const component = await mount("components/standard-note-composer/StandardAuthoring");

    // Initially empty -> 0 cards, Add Note disabled
    await expect(component.getByTestId("preview-card-count")).toHaveText("0 cards");
    await expect(component.getByTestId("zero-card-notice")).toBeVisible();
    await expect(component.getByRole("button", { name: "Add Note" })).toBeDisabled();

    // 1. Toggle Raw HTML on Front, fill HTML including disallowed <script> -> live preview updates & strips <script>
    await component.getByRole("button", { name: "Raw HTML (Front)" }).click();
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
    await expect(component.getByLabel("Front", { exact: true })).toHaveText("");
    await expect(component.getByLabel("Back", { exact: true })).toContainText("Shared Context");
  });

  test("authors a nested/multi-ordinal Cloze Note, blocks zero-cloze saves, and previews each generated Cloze Card Front/Back", async ({
    mount,
  }) => {
    const component = await mount("components/standard-note-composer/StandardAuthoring");

    // Select Cloze Note Type
    await component.getByLabel("Note Type").selectOption({ label: "Cloze" });

    // Plain text without cloze syntax -> 0 cards, Add Note disabled
    await component.getByLabel("Text", { exact: true }).fill("No cloze deletions yet");
    await expect(component.getByTestId("preview-card-count")).toHaveText("0 cards");
    await expect(component.getByTestId("zero-card-notice")).toBeVisible();
    await expect(component.getByRole("button", { name: "Add Note" })).toBeDisabled();

    // Enter nested + multi-ordinal Cloze Note -> generates 3 Cards (Cloze 1, Cloze 2, Cloze 3)
    await component
      .getByLabel("Text", { exact: true })
      .fill("{{c1::The {{c2::mitochondria::organelle}} produces {{c1,3::ATP}}::cell energy}}");
    await component.getByLabel("Back Extra", { exact: true }).fill("Cellular respiration");

    await expect(component.getByTestId("preview-card-count")).toHaveText("3 cards");
    await expect(component.getByRole("button", { name: "Add Note" })).toBeEnabled();

    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");

    // Card 1 (Cloze 1) Front hides everything under [cell energy] without leaking inner answers
    await expect(component.getByRole("button", { name: "Cloze 1" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(frame.locator("#qa .cloze")).toHaveText("[cell energy]");
    await expect(frame.locator("#qa")).not.toContainText("mitochondria");
    await expect(frame.locator("#qa")).not.toContainText("ATP");

    // Flip Cloze 1 to Back -> reveals full outer answer + Back Extra
    await component.getByRole("button", { name: "Back", exact: true }).click();
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect(frame.locator("#qa .cloze")).toContainText("The mitochondria produces ATP");
    await expect(frame.locator("#qa")).toContainText("Cellular respiration");

    // Switch to Cloze 2 -> resets to Front with [organelle] hint and visible surrounding text
    await component.getByRole("button", { name: "Cloze 2" }).click();
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(frame.locator("#qa")).toContainText("The [organelle] produces ATP");
    await expect(frame.locator("#qa")).not.toContainText("mitochondria");

    // Switch to Cloze 3 -> multi-card c1,3 masks ATP on Front and reveals ATP on Back
    await component.getByRole("button", { name: "Cloze 3" }).click();
    await expect(frame.locator("#qa")).toContainText("The mitochondria produces [...]");
    await expect(frame.locator("#qa")).not.toContainText("ATP");
    await component.getByRole("button", { name: "Back", exact: true }).click();
    await expect(frame.locator("#qa .cloze")).toHaveText("ATP");

    // Submit Cloze Note
    await component.getByRole("button", { name: "Add Note" }).click();
    await expect(component.getByTestId("submitted-count")).toHaveText("1");
  });

  test.describe("advisory duplicate check racing a submit", () => {
    test("pending check timer never flags the Note being added", async ({ mount, page }) => {
      const component = await mount("components/standard-note-composer/DuplicateRacePendingTimer");
      const warningSeen = await watchDuplicateWarning(page);

      await component.getByLabel("Back", { exact: true }).fill("Tokyo");
      await component.getByLabel("Front", { exact: true }).fill("Capital of Japan");
      await component.getByRole("button", { name: "Add Note" }).click();

      await expect(component.getByTestId("submit-settled")).toHaveText("true");
      await expect(component.getByText(/Added Note/)).toBeVisible();
      await expect(component.getByLabel("Front", { exact: true })).toHaveText("");
      // Give a leaked timer or check time to land before asserting nothing appeared.
      await page.waitForTimeout(400);
      expect(await warningSeen()).toBe(false);
      await expect(component.getByTestId("duplicate-warning")).toHaveCount(0);
    });

    test("in-flight check resolving during submit never flags the Note being added", async ({
      mount,
      page,
    }) => {
      const component = await mount("components/standard-note-composer/DuplicateRaceInFlightCheck");
      const warningSeen = await watchDuplicateWarning(page);

      await component.getByLabel("Back", { exact: true }).fill("Tokyo");
      await component.getByLabel("Front", { exact: true }).fill("Capital of Japan");
      await expect(component.getByTestId("checks-started")).toHaveText("1");
      await component.getByRole("button", { name: "Add Note" }).click();

      // Check answers ~200 ms after it started, i.e. while onSubmit (400 ms) is pending.
      await expect(component.getByTestId("submit-settled")).toHaveText("true");
      await expect(component.getByText(/Added Note/)).toBeVisible();
      await expect(component.getByLabel("Front", { exact: true })).toHaveText("");
      await page.waitForTimeout(300);
      expect(await warningSeen()).toBe(false);
    });

    test("sticky sort field still re-checks the kept value after a successful add", async ({
      mount,
    }) => {
      const component = await mount("components/standard-note-composer/DuplicateRacePendingTimer");

      await component.getByRole("button", { name: "Sticky Front" }).click();
      await component.getByLabel("Back", { exact: true }).fill("Tokyo");
      await component.getByLabel("Front", { exact: true }).fill("Capital of Japan");
      await component.getByRole("button", { name: "Add Note" }).click();

      await expect(component.getByTestId("submit-settled")).toHaveText("true");
      await expect(component.getByTestId("duplicate-warning")).toBeVisible();
      await expect(component.getByLabel("Front", { exact: true })).toContainText(
        "Capital of Japan",
      );
    });

    test("failed submit keeps showing a real duplicate", async ({ mount }) => {
      const component = await mount("components/standard-note-composer/DuplicateRaceFailedSubmit");
      const warning = component.getByTestId("duplicate-warning");

      await component.getByLabel("Back", { exact: true }).fill("Tokyo");
      await component.getByLabel("Front", { exact: true }).fill("Existing Prompt");
      await expect(warning).toBeVisible();
      await component.getByRole("button", { name: "Add Note" }).click();

      await expect(component.getByTestId("submit-settled")).toHaveText("true");
      await expect(component.getByText("Server unavailable")).toBeVisible();
      await expect(warning).toBeVisible();
    });

    test("failed submit re-shows a duplicate whose check was cancelled by the submit", async ({
      mount,
    }) => {
      const component = await mount("components/standard-note-composer/DuplicateRaceFailedSubmit");
      const warning = component.getByTestId("duplicate-warning");

      await component.getByLabel("Back", { exact: true }).fill("Tokyo");
      // Submit right after typing: the check timer is still pending and gets cancelled.
      await component.getByLabel("Front", { exact: true }).fill("Existing Prompt");
      await component.getByRole("button", { name: "Add Note" }).click();

      await expect(component.getByTestId("submit-settled")).toHaveText("true");
      await expect(component.getByText("Server unavailable")).toBeVisible();
      await expect(warning).toBeVisible();
    });
  });
});
