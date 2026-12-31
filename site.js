// Mounts the assistant inside this page. Load it with:
//   <script type="module" src="site.js"></script>
// The page needs the mount markup with #assistant-status and #agent-app.
//
// This page has no irreversible action, so there is no confirmation dialog to
// write: the agent can only read the record and run the verifier.
export class AssistantMount {
  /**
   * The first chat message once the visitor has a key: what the agent can do here.
   */
  static GREETING = "I can read either published SENTINEL bundle and tell you what it records, including which actions were refused and whether any of them produced an effect. I can also run SENTINEL's verifier on a bundle here in your browser and report its verdict. Ask about the limits too: a pass does not settle all of them.";

  /**
   * No irreversible actions on this page.
   */
  static DIALOGS = {};

  /**
   * Boot the runtime and report the result in the status line.
   *
   * :return: The runtime engine, or null when boot failed.
   */
  static async start() {
    const status = document.querySelector("#assistant-status");
    const siteBase = new URL("./", import.meta.url).href;
    try {
      // Load the runtime here, so a missing or broken runtime is reported too.
      const { boot } = await import("./runtime.bundle.js");
      const booted = await boot("#agent-app", {
        originUrl: siteBase,
        sandboxWorkerUrl: new URL("runtime.bundle.js", siteBase).href,
      });
      AssistantMount.engine = booted.engine;
      const needsKey = AssistantMount.needsKey(booted.engine);
      status.textContent = needsKey
        ? "The assistant needs your own AI provider key. Add it in AI model settings below. It stays in this browser."
        : "Assistant connected to this page.";
      if (!needsKey) {
        AssistantMount.greet();
      }
      return booted.engine;
    } catch (error) {
      // The page must keep working without the assistant.
      status.textContent = "The assistant could not load. The verification panel above still works without it.";
      console.error("Assistant startup failed", error);
      return null;
    }
  }

  /**
   * Tell whether the chat needs the visitor's key before it can answer. This is the
   * same test as the runtime's "API key required" badge.
   *
   * :param engine: The runtime's engine.
   * :return: True when the site uses a real model, does not pay for it, and has no key.
   */
  static needsKey(engine) {
    return !engine.mockLLM
      && !engine.publisherFundedLLM
      && (!engine.byokKey || engine.byokKey === "demo");
  }

  /**
   * Replace the runtime's general first chat message with GREETING.
   */
  static greet() {
    const first = document.querySelector("#ns-msgs .ns-msg.bot");
    if (first) {
      first.textContent = AssistantMount.GREETING;
    }
  }
}

// Boot only in a browser. Node tests import this file to check its words.
if (typeof window !== "undefined") {
  await AssistantMount.start();
}
