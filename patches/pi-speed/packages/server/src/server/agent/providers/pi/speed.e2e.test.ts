import { readFile } from "node:fs/promises";
import { join } from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { DaemonClient } from "../../../test-utils/daemon-client.js";
import { createTestPaseoDaemon } from "../../../test-utils/paseo-daemon.js";
import { PiRpcAgentClient } from "./agent.js";
import { FakePi } from "./test-utils/fake-pi.js";

test("native Pi Speed follows the model and reaches WS-CRS without plugins", async () => {
  const astra = { provider: "ws-crs", id: "gpt-6.3-astra", name: "Astra", reasoning: true };
  const sol = { ...astra, id: "gpt-6.2-sol", name: "Sol" };
  const model = "ws-crs/gpt-6.3-astra";
  const key = `paseo-pi-speed.${model}`;
  const solKey = "paseo-pi-speed.ws-crs/gpt-6.2-sol";
  // Catalog probes can interleave with agent launches.
  const pi = new (class extends FakePi {
    override async startSession(input: Parameters<FakePi["startSession"]>[0]) {
      const session = await super.startSession(input);
      session.state.model = astra;
      session.state.sessionFile = join(input.cwd, "pi.jsonl");
      session.models = [astra, sol];
      return session;
    }
  })();
  const daemon = await createTestPaseoDaemon({
    pluginsEnabled: false,
    mcpEnabled: false,
    agentClients: {
      pi: new PiRpcAgentClient({
        logger: pino({ level: "silent" }),
        runtime: pi,
        runtimeSettings: { command: { mode: "replace", argv: [process.execPath] } },
      }),
    },
  });
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
  });
  try {
    await client.connect();
    await client.fetchAgents({ subscribe: {} });
    const profile = {
      id: "pi-speed",
      name: "Pi",
      provider: "pi",
      model,
      options: { service_tier: "priority" },
    };
    await client.patchDaemonConfig({ agentProfiles: [profile] });
    const saved = (await client.getDaemonConfig()).config.agentProfiles![0];
    const cwd = daemon.paseoHome;
    const draft = await client.listProviderControls({
      provider: "pi",
      cwd,
      model,
      providerOptions: saved.options,
    });
    expect(draft.controls).toHaveLength(1);
    expect(draft.options?.service_tier).toBe("priority");
    const { id } = await client.createAgent({
      provider: saved.provider,
      cwd,
      model: saved.model,
      providerOptions: saved.options,
      metadata: { [solKey]: "ultrafast", unrelated: "keep" },
    });
    expect(pi.latestSession().state.model).toEqual(astra);
    const env = pi.recordedLaunches.at(-1)!.env!;
    expect(JSON.parse(env.PI_PASEO_SPEED_INITIAL)).toEqual({
      [key]: "priority",
      [solKey]: "ultrafast",
    });
    const file = env.PI_PASEO_SPEED_RECORD;
    expect(file.startsWith(join(cwd, "agents"))).toBe(true);
    async function expectTier(tier: string) {
      const snapshot = (await client.fetchAgent(id))!.agent;
      expect(snapshot.controls?.map((control) => control.key)).toEqual(["service_tier"]);
      expect(snapshot.options?.service_tier).toBe(tier);
      const record = JSON.parse(await readFile(file, "utf8"));
      expect(record.metadata[`paseo-pi-speed.${snapshot.model}`]).toBe(tier);
      expect(record.metadata.unrelated).toBe("keep");
    }
    await expectTier("priority");
    await client.setAgentOptions(id, { service_tier: "default" });
    await expectTier("default");
    await expect(client.setAgentOptions(id, { service_tier: "ultrafast" })).rejects.toThrow();
    await expectTier("default");
    pi.latestSession().setModelResult = sol;
    await client.setAgentModel(id, "ws-crs/gpt-6.2-sol");
    await expectTier("ultrafast");
    pi.latestSession().setModelResult = { ...sol, id: "gpt-6.2-astra" };
    await client.setAgentModel(id, "ws-crs/gpt-6.2-astra");
    await expectTier("default");
    await client.setAgentOptions(id, { service_tier: "ultrafast" });
    await expectTier("ultrafast");
    pi.latestSession().setModelResult = { ...sol, provider: "other" };
    await client.setAgentModel(id, "other/gpt-6.2-sol");
    const other = (await client.fetchAgent(id))!.agent;
    expect(other.controls).toEqual([]);
    expect(other.options?.service_tier).toBeUndefined();
    pi.latestSession().setModelResult = astra;
    await client.setAgentModel(id, model);
    await expectTier("default");
    await client.applyAgentConfig(id, { options: saved.options });
    await expectTier("priority");
    await daemon.daemon.agentManager.reloadAgentSession(id);
    await expectTier("priority");
    const resumed = pi.recordedLaunches.at(-1)!;
    expect(resumed.env?.PI_PASEO_SPEED_RECORD).toBe(file);
    expect(JSON.parse(resumed.env!.PI_PASEO_SPEED_INITIAL)[key]).toBe("priority");
    await client.setAgentMetadata(id, { [key]: "default" });
    await expectTier("default");
    await client.setAgentOptions(id, { service_tier: "priority" });
    await expectTier("priority");
    await client.setAgentOptions(id, { service_tier: null });
    await expectTier("default");
    await expect(
      client.setAgentOptions(id, { rpcTimeoutMs: 5000, service_tier: "priority" }),
    ).rejects.toThrow();
    await expectTier("default");
    const filtered = await client.createAgent({
      provider: "pi",
      cwd,
      model,
      providerOptions: { service_tier: "ultrafast" },
    });
    expect(filtered.options?.service_tier).toBe("default");
    expect(filtered.metadata?.[key]).toBe("default");
  } finally {
    await client.close();
    await daemon.close();
  }
}, 60_000);
