import { expect, test } from "@playwright/test";

test("reviews a text-only preflight, refreshes a stale plan and presents the commit report", async ({
  mount,
  page,
}) => {
  const component = await mount("components/anki-import/InteractiveImport");
  await expect(component.getByRole("button", { name: "Review archive" })).toBeDisabled();
  await component.getByLabel("Anki archive").setInputFiles({
    name: "test.colpkg",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("archive"),
  });
  await component.getByLabel("Import mode").selectOption("copies");
  await component.getByRole("button", { name: "Review archive" }).click();
  await expect(component.getByRole("heading", { name: "Preflight report" })).toBeVisible();
  await expect(component.getByText("1 Note: Independent Note copy")).toBeVisible();
  await expect(
    component.getByText("<script>window.importPreviewExecuted=true</script>", { exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => Object.hasOwn(window, "importPreviewExecuted"))).toBe(false);
  await expect(component.locator("iframe, script")).toHaveCount(0);
  await component.getByRole("button", { name: "Confirm import" }).click();
  await expect(component.getByRole("alert")).toContainText("Refresh preflight");
  await expect(component.getByRole("button", { name: "Confirm import" })).toBeDisabled();
  await component.getByRole("button", { name: "Refresh preflight" }).click();
  await component.getByRole("button", { name: "Confirm import" }).click();
  await expect(component.getByRole("heading", { name: "Import complete" })).toBeVisible();
  await expect(component.getByText("1 Note: Independent Note copy")).toBeVisible();
});
