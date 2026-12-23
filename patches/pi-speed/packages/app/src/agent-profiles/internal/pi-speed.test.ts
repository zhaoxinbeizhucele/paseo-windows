import { expect, it } from "vitest";
import { openAgentProfileForm } from "./profile-form-model";

it("saves native Pi Speed and drops a tier the next model does not offer", () => {
  const form = openAgentProfileForm({ mode: "create" });
  form.setName("Test");
  form.setProviderModel("pi", "ws-crs/gpt-6.2-sol", {
    provider: { label: "Pi" },
    model: { label: "Sol" },
  });
  const normal = { value: "default", label: "Normal" };
  const fast = { value: "priority", label: "Fast" };
  const speed = {
    type: "select" as const,
    key: "service_tier",
    label: "Speed",
    choices: [normal, fast],
  };
  form.applyControls(form.getState().controlsRequestKey!, {
    controls: [
      { ...speed, choices: [...speed.choices, { value: "ultrafast", label: "Ultrafast" }] },
    ],
    options: { service_tier: "default" },
  });
  form.setOption("service_tier", "ultrafast");
  expect(form.getState().submitValue?.options).toEqual({ service_tier: "ultrafast" });
  form.setModel("ws-crs/gpt-6.3-astra", { label: "Astra" });
  form.applyControls(form.getState().controlsRequestKey!, {
    controls: [speed],
    options: { service_tier: "default" },
  });
  expect(form.getState().submitValue?.options?.service_tier).toBeUndefined();
  form.setOption("service_tier", "priority");
  expect(form.getState().submitValue?.options).toEqual({ service_tier: "priority" });
});
