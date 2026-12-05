import { expect, test } from "@playwright/test";

test("reviews export omissions and the template sandbox disclaimer before enabling download", async ({
  mount,
  page,
}) => {
  const component = await mount("components/anki-export/InteractiveExport");
  await expect(component.getByLabel("Include Media Assets")).toBeChecked();
  const scheduling = component.getByLabel("Include Scheduling State and Reviews");
  await expect(scheduling).not.toBeChecked();
  await expect(component.getByRole("button", { name: "Review export" })).toBeDisabled();
  await component.getByLabel("Parent::Child").check();
  await component.getByLabel("Include Media Assets").uncheck();
  await component.getByRole("button", { name: "Review export" }).click();
  await expect(component.getByRole("heading", { name: "Export report" })).toBeVisible();
  await expect(component.getByText(/Media Assets intentionally omitted/)).toBeVisible();
  await expect(component.getByText(/Anki may regenerate missing Sibling/)).toBeVisible();
  await expect(
    component.getByText(/no longer subject to OpenStudy's iframe sandbox/),
  ).toBeVisible();
  const downloadEvent = page.waitForEvent("download");
  await component.getByRole("button", { name: "Download .apkg" }).click();
  expect((await downloadEvent).suggestedFilename()).toBe("openstudy.apkg");
  await component.getByLabel("Archive format").selectOption("colpkg");
  await expect(component.getByRole("heading", { name: "Export report" })).toHaveCount(0);
  await expect(component.getByLabel("Parent::Child")).toHaveCount(0);
  await expect(scheduling).toBeChecked();
  await component.getByRole("button", { name: "Review export" }).click();
  await expect(component.getByText(/Reviews: 2/)).toBeVisible();
  await scheduling.uncheck();
  await expect(component.getByRole("heading", { name: "Export report" })).toHaveCount(0);
});
