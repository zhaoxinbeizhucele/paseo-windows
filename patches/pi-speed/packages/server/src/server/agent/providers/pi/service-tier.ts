import type { AgentOptionSelectControl, ProviderOptions } from "@getpaseo/protocol/agent-types";
import { z } from "zod";
import type { AgentManager, ManagedAgent } from "../../agent-manager.js";
import type { AgentDraftControls, AgentSessionConfig } from "../../agent-sdk-types.js";
import type { AgentStorage, StoredAgentRecord } from "../../agent-storage.js";
import { applyProviderOptionsPatch, type ProviderOptionsPatch } from "../../option-controls.js";
import { ProviderOptionsValidationError } from "../../provider-options.js";

type AgentMetadata = ManagedAgent["metadata"];

export const tierSchema = z.enum(["default", "priority", "ultrafast"]).optional();

const normalAndFast = [
  { value: "default", label: "Normal" },
  { value: "priority", label: "Fast" },
];
const allSpeeds = [...normalAndFast, { value: "ultrafast", label: "Ultrafast" }];
const speeds = new Map([
  ["ws-crs/gpt-6.3-astra", normalAndFast],
  ["ws-crs/gpt-6.1-terra", normalAndFast],
  ["ws-crs/gpt-6.2-sol", allSpeeds],
  ["ws-crs/gpt-6.2-astra", allSpeeds],
]);

function speedControl(model: string | null | undefined): AgentOptionSelectControl | undefined {
  const choices = speeds.get(model ?? "");
  if (!choices) return undefined;
  return {
    key: "service_tier",
    type: "select",
    label: "Speed",
    icon: "zap",
    description: "Choose processing speed. Faster tiers increase usage.",
    defaultValue: "default",
    choices,
  };
}

function speedKey(model: string) {
  return `paseo-pi-speed.${model}`;
}

interface PiSpeedInput {
  model?: string | null;
  options?: ProviderOptions;
  metadata?: AgentMetadata;
}

function resolveSpeed(input: PiSpeedInput): AgentDraftControls {
  const { model, metadata } = input;
  const { service_tier, ...rest } = input.options ?? {};
  const control = speedControl(model);
  if (!control || !model) return { controls: [], options: rest };
  const value = metadata?.[speedKey(model)] ?? service_tier;
  const tier = control.choices.find((choice) => choice.value === value)?.value ?? "default";
  return { controls: [control], options: { ...rest, service_tier: tier } };
}

export function draft(config: AgentSessionConfig): AgentDraftControls {
  return resolveSpeed({
    model: config.provider === "pi" ? config.model : undefined,
    options: config.providerOptions,
  });
}

export function sessionControls(model: string | null, env: Record<string, string>) {
  const control = env.PI_PASEO_SPEED_RECORD && speedControl(model);
  return control ? [control] : [];
}

export function validate(
  control: AgentOptionSelectControl | undefined,
  patch: ProviderOptionsPatch,
): ProviderOptionsPatch {
  for (const [key, value] of Object.entries(patch)) {
    if (
      !control ||
      key !== control.key ||
      (value !== null && !control.choices.some((choice) => choice.value === value))
    ) {
      throw new ProviderOptionsValidationError("pi", [
        { path: [key], message: "cannot apply this setting to the current Pi model" },
      ]);
    }
  }
  return patch.service_tier === null ? { service_tier: "default" } : {};
}

// Old plugin sessions stored only per-model metadata, without a native control.
export function stored(record: StoredAgentRecord, options: ProviderOptions) {
  if (record.provider !== "pi") return { controls: record.controls, options };
  return resolveSpeed({
    model: record.runtimeInfo?.model ?? record.config?.model,
    metadata: record.metadata,
    options,
  });
}

// A target profile's explicit tier supersedes an earlier visit to this model.
export function targetMetadata(config: AgentSessionConfig, metadata: AgentMetadata) {
  if (
    config.provider !== "pi" ||
    !config.model ||
    config.providerOptions?.service_tier === undefined
  ) {
    return metadata;
  }
  const { [speedKey(config.model)]: _previous, ...remaining } = metadata;
  return remaining;
}

export function launchEnv(
  config: AgentSessionConfig,
  options: ProviderOptions,
  metadata: AgentMetadata | undefined,
  storage: AgentStorage | undefined,
  agentId: string,
): Record<string, string> {
  if (config.provider !== "pi" || !storage) return {};
  // Before the first atomic write, expose only valid speed entries to WS-CRS.
  const initial: Record<string, string> = {};
  const current = resolveSpeed({ model: config.model, metadata, options });
  for (const [model, choices] of speeds) {
    const key = speedKey(model);
    const tier = config.model === model ? current.options.service_tier : metadata?.[key];
    const choice = choices.find(({ value }) => value === tier);
    if (choice) initial[key] = choice.value;
  }
  return {
    PI_PASEO_SPEED_RECORD: storage.buildRecordPath({ id: agentId, cwd: config.cwd }),
    PI_PASEO_SPEED_INITIAL: JSON.stringify(initial),
  };
}

// Only an explicit edit takes precedence over the remembered tier. On a model change
// fall back to provider defaults, never the previous model's session options.
export function sync(
  agent: ManagedAgent,
  source: "open" | "model" | "apply",
  manager: Pick<AgentManager, "effectiveOptionsFor">,
): boolean {
  if (agent.provider !== "pi" || agent.internal) return false;
  const model = agent.runtimeInfo?.model ?? agent.config.model;
  const { controls, options } = resolveSpeed({
    model,
    metadata: source === "apply" ? undefined : agent.metadata,
    options:
      source === "model" ? manager.effectiveOptionsFor("pi", undefined) : agent.effectiveOptions,
  });
  const tier = options.service_tier;
  const patch = { service_tier: tier ?? null };
  const own = applyProviderOptionsPatch({ options: agent.config.providerOptions, patch });
  agent.config.providerOptions = Object.keys(own).length ? own : undefined;
  agent.effectiveOptions = applyProviderOptionsPatch({ options: agent.effectiveOptions, patch });
  agent.controls = controls;
  if (model && typeof tier === "string") {
    agent.metadata = { ...agent.metadata, [speedKey(model)]: tier };
  }
  return true;
}
