import pino from "pino";
import { expect, test } from "vitest";
import { buildStoredAgentPayload } from "../../agent-projections.js";
import type { AgentSessionConfig } from "../../agent-sdk-types.js";
import { PiRpcAgentClient } from "./agent.js";
import { targetMetadata } from "./service-tier.js";
import { FakePi } from "./test-utils/fake-pi.js";

function createClient(pi: FakePi) {
  return new PiRpcAgentClient({ logger: pino({ level: "silent" }), runtime: pi });
}

function createConfig(overrides: Partial<AgentSessionConfig>): AgentSessionConfig {
  return { provider: "pi", cwd: process.cwd(), ...overrides };
}

test.each([
  ["ws-crs/gpt-6.3-astra", false],
  ["ws-crs/gpt-6.1-terra", false],
  ["ws-crs/gpt-6.2-sol", true],
  ["ws-crs/gpt-6.2-astra", true],
] as const)("offers a single native Speed control for %s", async (model, ultra) => {
  const pi = new FakePi();
  const client = createClient(pi);
  const list = (tier: string) =>
    client.listControls(
      createConfig({
        model,
        providerOptions: { service_tier: tier, rpcTimeoutMs: 5000 },
      }),
    );
  const draft = await list("ultrafast");
  expect(draft.controls).toEqual([
    expect.objectContaining({
      key: "service_tier",
      label: "Speed",
      type: "select",
      defaultValue: "default",
      choices: [
        { label: "Normal", value: "default" },
        { label: "Fast", value: "priority" },
        ...(ultra ? [{ label: "Ultrafast", value: "ultrafast" }] : []),
      ],
    }),
  ]);
  expect(draft.options).toEqual({
    rpcTimeoutMs: 5000,
    service_tier: ultra ? "ultrafast" : "default",
  });
  expect((await list("priority")).options.service_tier).toBe("priority");
  expect(pi.recordedLaunches).toHaveLength(0);
});
test.each([
  { model: "other/gpt-6.3-astra" },
  { model: "ws-crs/gpt-6.3-other" },
  { model: "ws-crs/gpt-6.3-astra", provider: "derived-pi" },
  {},
])("omits Speed without launching Pi for %j", async (config) => {
  const pi = new FakePi();
  const providerOptions = { service_tier: "priority", rpcTimeoutMs: 5000 };
  await expect(
    createClient(pi).listControls(createConfig({ ...config, providerOptions })),
  ).resolves.toEqual({ controls: [], options: { rpcTimeoutMs: 5000 } });
  expect(pi.recordedLaunches).toHaveLength(0);
});

test("a closed Pi record saved by the former plugin still projects Speed", () => {
  const model = "ws-crs/gpt-6.3-astra";
  const now = new Date().toISOString();
  const payload = buildStoredAgentPayload(
    {
      id: "pi-legacy",
      provider: "pi",
      cwd: process.cwd(),
      labels: {},
      createdAt: now,
      updatedAt: now,
      lastStatus: "closed",
      config: { model },
      metadata: { [`paseo-pi-speed.${model}`]: "priority" },
    },
    ["pi"],
    (_provider, own) => own ?? {},
  );
  expect(payload.controls?.map((control) => control.key)).toEqual(["service_tier"]);
  expect(payload.options?.service_tier).toBe("priority");
});

test("only an explicit target tier replaces a previous visit on provider switch", () => {
  const model = "ws-crs/gpt-6.2-sol";
  const key = `paseo-pi-speed.${model}`;
  const metadata = { [key]: "ultrafast", unrelated: "keep" };
  const config = createConfig({ model, providerOptions: { service_tier: "priority" } });
  expect(targetMetadata(config, metadata)).toEqual({ unrelated: "keep" });
  expect(targetMetadata(createConfig({ model }), metadata)).toBe(metadata);
  expect(targetMetadata({ ...config, provider: "codex" }, metadata)).toBe(metadata);
  expect(metadata[key]).toBe("ultrafast");
});
