// Native OpenCode 2 server plugin entry for the shan-harness package.
//
// Loaded through package.json exports["."] when the package is installed with
// `opencode plugin add shan-harness` or listed in opencode.json "plugins".
// Only the deterministic guardrail runs. Its optional Gemini judge is part of
// work-state and activates only when a Decisions API key is present.
import workState from "./work-state.js";

export default {
  id: "shan-harness",
  async setup(ctx) {
    const dispose = await workState.setup(ctx);
    return async () => {
      if (typeof dispose === "function") await dispose();
    };
  },
};
