import path from "node:path";
import { expect, test } from "../support/fixtures";
import { seedWorkspace } from "../support/helpers/seed-client";
import { openAgentRoute } from "../support/helpers/mock-agent";
import {
  expectHostAgentProfiles,
  openAgentProfileEditor,
  openAgentProfileSettings,
  saveOpenAgentProfile,
  seedAgentProfiles,
} from "../support/helpers/agent-profiles";

test.use({
  e2eDaemonConfig: {
    version: 1,
    pluginsEnabled: false,
    agents: {
      providers: {
        pi: {
          enabled: true,
          command: [process.execPath, path.resolve("e2e/fixtures/fake-pi-rpc.mjs")],
        },
      },
    },
  },
});

for (const { model, ultrafast } of [
  { model: "ws-crs/gpt-6.2-sol", ultrafast: true },
  { model: "ws-crs/gpt-6.3-astra", ultrafast: false },
]) {
  test(`${model} profile speed is editable and survives reopening`, async ({ page }) => {
    const profile = { id: "pi-profile-speed-test", name: "Pi speed test", provider: "pi", model };
    const seed = await seedAgentProfiles([profile]);
    try {
      await openAgentProfileSettings(page);
      await openAgentProfileEditor(page, profile.name);
      const speed = page.getByRole("button", { name: /^Speed:/ });
      await expect(speed).toHaveCount(1);
      await page.getByRole("button", { name: "Speed: Normal" }).click();
      const fast = page.getByText("Fast", { exact: true });
      await expect(fast).toBeVisible();
      await expect(page.getByText("Ultrafast", { exact: true })).toBeVisible({
        visible: ultrafast,
      });
      await fast.click();
      await saveOpenAgentProfile(page);
      const tier = { service_tier: "priority" };
      await expectHostAgentProfiles([{ ...profile, options: tier, featureValues: tier }]);
      await openAgentProfileEditor(page, profile.name);
      await expect(page.getByRole("button", { name: "Speed: Fast" })).toBeVisible();
    } finally {
      await seed.restore();
    }
  });
}

test("Pi composer has one native Speed selector and applies changes without plugins", async ({
  page,
}) => {
  const workspace = await seedWorkspace({ repoPrefix: "pi-speed-", title: "Pi Speed" });
  try {
    const agent = await workspace.client.createAgent({
      provider: "pi",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      model: "ws-crs/gpt-6.3-astra",
      title: "Native Speed",
    });
    await page.setViewportSize({ width: 1540, height: 880 });
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: agent.id });
    const speed = page.getByRole("button", { name: "Speed", exact: true });
    await expect(speed).toHaveCount(1);
    await expect(speed).toHaveText("Normal");
    await speed.click();
    await expect(page.getByRole("option")).toHaveText(["Normal", "Fast"]);
    await page.getByRole("option", { name: "Fast", exact: true }).click();
    await expect(speed).toHaveText("Fast");
    await speed.click();
    await page.getByRole("option", { name: "Normal", exact: true }).click();
    await expect(speed).toHaveText("Normal");
  } finally {
    await workspace.cleanup();
  }
});
