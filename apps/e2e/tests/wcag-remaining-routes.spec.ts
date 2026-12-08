import { expect, type Page, test } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y-audit";
import {
  type A11yAuditServer,
  type A11ySeed,
  newAuditContext,
  startA11yAuditServer,
  THEMES,
  VIEWPORTS,
  type Viewport,
} from "./a11y-fixtures";

const CREDENTIALS = {
  email: "a11y-routes@openstudy.test",
  password: "e2e-wcag-remaining-routes-password-001",
};

interface RouteAudit {
  readonly name: string;
  readonly signedIn: boolean;
  /** Navigates to the route, waits until its content has loaded, and audits each state. */
  run(page: Page, origin: string, seed: A11ySeed, where: string, viewport: Viewport): Promise<void>;
}

async function gotoHeading(page: Page, url: string, heading: string): Promise<void> {
  await page.goto(url);
  await expect(page.getByRole("heading", { level: 1, name: heading, exact: true })).toBeVisible();
}

const ROUTES: readonly RouteAudit[] = [
  {
    name: "Browser",
    signedIn: true,
    async run(page, origin, seed, where, viewport) {
      await gotoHeading(page, `${origin}/app/browser`, "Browser");
      await expect(page.getByTestId("browser-result-count")).toHaveText("3 Cards");
      await expectNoA11yViolations(page, { label: `Browser results (${where})` });

      // Inspector with a Cloze Note, so the Cloze toolbar is in the scan.
      await page.getByTestId(`browser-card-row-${seed.clozeCardId}`).click();
      await expect(page.getByTestId("browser-inspector-note-panel")).toBeVisible();
      await expect(page.getByRole("button", { name: /Cloze next ordinal/ }).first()).toBeVisible();
      await expectNoA11yViolations(page, { label: `Browser Cloze inspector (${where})` });

      if (viewport === "mobile") {
        await page.getByTestId("browser-inspector-close").click();
        await page.getByTestId("browser-mobile-multiselect-toggle").click();
      }
      await page.getByTestId(`browser-select-row-${seed.basicCardId}`).check();
      await expect(page.getByTestId("browser-selected-count")).toHaveText("1 selected");
      await expectNoA11yViolations(page, { label: `Browser bulk selection (${where})` });
    },
  },
  {
    name: "Stats",
    signedIn: true,
    async run(page, origin, _seed, where) {
      await gotoHeading(page, `${origin}/app/stats`, "Stats");
      await page.waitForLoadState("networkidle");
      await expectNoA11yViolations(page, { label: `Stats (${where})` });
    },
  },
  {
    name: "Instance Admin",
    signedIn: true,
    async run(page, origin, seed, where) {
      await gotoHeading(page, `${origin}/app/admin`, "Instance Admin");
      await expect(page.getByText(seed.inviteEmail).first()).toBeVisible();
      await expectNoA11yViolations(page, { label: `Instance Admin (${where})` });
    },
  },
  {
    name: "Settings",
    signedIn: true,
    async run(page, origin, _seed, where) {
      await gotoHeading(page, `${origin}/app/settings`, "Settings");
      await expectNoA11yViolations(page, { label: `Settings (${where})` });
    },
  },
  {
    name: "Deck Presets",
    signedIn: true,
    async run(page, origin, _seed, where) {
      await page.goto(`${origin}/app/deck-presets`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoA11yViolations(page, { label: `Deck Presets (${where})` });
    },
  },
  {
    name: "Sync Hub",
    signedIn: true,
    async run(page, origin, _seed, where) {
      await gotoHeading(page, `${origin}/app/sync`, "Sync Hub");
      await page.waitForLoadState("networkidle");
      await expectNoA11yViolations(page, { label: `Sync Hub (${where})` });
    },
  },
  {
    name: "Trash",
    signedIn: true,
    async run(page, origin, seed, where) {
      await gotoHeading(page, `${origin}/app/trash`, "Trash");
      await page.getByTestId("trash-tab-notes").click();
      await expect(page.getByTestId(`trash-item-note-${seed.trashedNoteId}`)).toBeVisible();
      await expectNoA11yViolations(page, { label: `Trash (${where})` });
    },
  },
  {
    name: "Anki import/export",
    signedIn: true,
    async run(page, origin, _seed, where) {
      await gotoHeading(page, `${origin}/app/import-export`, "Import / Export");
      await expect(page.getByRole("heading", { level: 1, name: "Export" })).toBeVisible();
      await expectNoA11yViolations(page, { label: `Anki import/export (${where})` });
    },
  },
  {
    name: "API Tokens",
    signedIn: true,
    async run(page, origin, seed, where) {
      await gotoHeading(page, `${origin}/app/tokens`, "API Tokens");
      await expect(page.getByTestId(`pat-row-${seed.patLabel}`)).toBeVisible();
      await expectNoA11yViolations(page, { label: `API Tokens (${where})` });
    },
  },
  {
    name: "Note Types",
    signedIn: true,
    async run(page, origin, _seed, where) {
      await gotoHeading(page, `${origin}/app/note-types`, "Note Types");
      await page.waitForLoadState("networkidle");
      await expectNoA11yViolations(page, { label: `Note Types (${where})` });
    },
  },
  {
    name: "User hub",
    signedIn: true,
    async run(page, origin, _seed, where) {
      await page.goto(`${origin}/app/user`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expectNoA11yViolations(page, { label: `User hub (${where})` });
    },
  },
  {
    name: "Invitation",
    signedIn: false,
    async run(page, origin, seed, where) {
      await gotoHeading(page, `${origin}/invite/${seed.inviteToken}`, "Accept invitation");
      await expectNoA11yViolations(page, { label: `Invitation (${where})` });
    },
  },
  {
    name: "Password reset",
    signedIn: false,
    async run(page, origin, _seed, where) {
      await gotoHeading(page, `${origin}/reset-password`, "Password reset unavailable");
      await expectNoA11yViolations(page, { label: `Password reset (${where})` });
    },
  },
];

test.describe("WCAG 2.1 AA automated audit of the remaining routes (#138)", () => {
  let audit: A11yAuditServer;

  test.beforeAll(async ({ browser }) => {
    audit = await startA11yAuditServer(browser, CREDENTIALS);
  });

  test.afterAll(async () => {
    await audit?.server.stop();
  });

  for (const route of ROUTES) {
    for (const theme of THEMES) {
      for (const viewport of Object.keys(VIEWPORTS) as Viewport[]) {
        test(`${route.name} passes in ${theme} theme at ${viewport} viewport`, async ({
          browser,
        }) => {
          const context = await newAuditContext(
            browser,
            theme,
            viewport,
            route.signedIn ? audit.signedInState : undefined,
          );
          const page = await context.newPage();
          const where = `${theme}/${viewport}`;
          await route.run(page, audit.server.origin, audit.seed, where, viewport);
          await context.close();
        });
      }
    }
  }
});
