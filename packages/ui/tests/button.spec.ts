import { expect, test } from "@playwright/test";
import type { Parametric } from "../src/components/button.story";

test("renders primary Button story with Tailwind styling in Chromium", async ({ mount }) => {
  const component = await mount("components/button/Primary");
  const button = component.getByRole("button", { name: "Start studying" });

  await expect(button).toBeVisible();
  await expect(button).toHaveCSS("display", "inline-flex");
  await expect(button).toHaveCSS("border-radius", "6px");
});

test("tracks clicks inside a stateful story and updates props without remounting", async ({
  mount,
}) => {
  const interactive = await mount("components/button/Interactive");
  await interactive.getByRole("button", { name: "Review card" }).click();
  await interactive.getByRole("button", { name: "Review card" }).click();
  await expect(interactive.getByTestId("click-count")).toHaveValue("2");

  const parametric = await mount<typeof Parametric>("components/button/Parametric", {
    label: "Again",
    variant: "destructive",
  });
  await expect(parametric.getByRole("button")).toHaveText("Again");

  await parametric.update({ label: "Good", variant: "default" });
  await expect(parametric.getByRole("button")).toHaveText("Good");
});

test("renders disabled Button story as non-interactive", async ({ mount }) => {
  const component = await mount("components/button/Disabled");
  await expect(component.getByRole("button", { name: "Syncing..." })).toBeDisabled();
});
