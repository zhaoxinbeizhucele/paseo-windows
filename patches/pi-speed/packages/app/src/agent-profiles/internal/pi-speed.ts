import type { ProviderOptions } from "@getpaseo/protocol/agent-types";
import type { AgentProfileFormState } from "./profile-form-model";

// A model change can remove Ultrafast without removing the Speed control itself.
export function reconcilePiSpeed(current: AgentProfileFormState, resolved: ProviderOptions) {
  const tier = current.optionEdits.service_tier ?? current.options.service_tier;
  if (current.provider !== "pi" || tier === undefined || tier === resolved.service_tier) {
    return current;
  }
  const { service_tier: _stored, ...options } = current.options;
  const { service_tier: _edited, ...optionEdits } = current.optionEdits;
  return { ...current, options, optionEdits };
}
