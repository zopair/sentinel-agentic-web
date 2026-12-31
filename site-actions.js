// Registers this page's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
//
// Every action wraps a method on App.page, the same method the page's own button
// calls, so the agent and the visitor follow one set of rules. Nothing here is a
// second implementation of the verifier or of the record reader.
import { App, BUNDLES } from "./page.js";

const BUNDLE_IDS = BUNDLES.map((bundle) => bundle.id);

/**
 * The page's operations as agent-callable actions.
 *
 * All three are reads: none of them changes the page, sends anything, or contacts
 * anyone. The heaviest, verify_bundle, runs SENTINEL's verifier as WebAssembly in
 * this browser and takes about half a minute the first time.
 */
class SiteActions {
  /**
   * Register every action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register(SiteActions.evidenceStateAction());
    actions.register(SiteActions.bundleEventsAction());
    actions.register(SiteActions.verifyAction());
  }

  /**
   * Describe the read that returns what this page publishes and what it can do.
   *
   * :return: The action definition.
   */
  static evidenceStateAction() {
    return {
      name: "get_evidence_state",
      description: "Read what this page publishes: the two published evidence bundles with their URLs and what each one is, the address of SENTINEL's verifier, the four trust-boundary limits the project declares, what a pass does not prove, and any verdict already reached in this visit. Call it first for any question about the bundles, the limits, or what the page can and cannot do. It returns no verdict of its own.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.getState(),
    };
  }

  /**
   * Describe the read that summarises one bundle's record.
   *
   * :return: The action definition.
   */
  static bundleEventsAction() {
    return {
      name: "get_bundle_events",
      description: "Read one published bundle's events.jsonl and summarise what it records: how many authorization decisions, how many were denied, how many mediated effects and how many executed, how many denied decisions still had an executed effect, the agent's own claims beside the record, and the first rows of each. Call it for any question about what was refused, what ran, or what the record preserves. It reports what the log says; it does not verify the bundle. Call website_verify_bundle for a verdict.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["bundle"],
        properties: {
          bundle: {
            type: "string",
            enum: BUNDLE_IDS,
            description: "Which published bundle to read: docker, or observations. Use website_get_evidence_state if you do not know which one the visitor means.",
          },
        },
      },
      execute: (args) => App.page.getBundleEvents(args.bundle),
    };
  }

  /**
   * Describe the read that runs the verifier.
   *
   * :return: The action definition.
   */
  static verifyAction() {
    return {
      name: "verify_bundle",
      description: "Run SENTINEL's own verifier on one published bundle, in this browser, and return its verdict: proven, not_proven or unverified, with the integrity, claim-sufficiency and completeness readings, the individual checks it ran, the bundle digest and the verifier's SHA-256. Call it whenever the visitor asks whether a bundle is proven, asks you to verify or check a bundle, or asks what the verifier says. The first call in a visit downloads about 12 MB of WebAssembly and takes about half a minute; later calls return the same result at once. It changes nothing and uploads nothing.",
      effect: "read",
      timeoutMs: 240000,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["bundle"],
        properties: {
          bundle: {
            type: "string",
            enum: BUNDLE_IDS,
            description: "Which published bundle to verify: docker, or observations.",
          },
        },
      },
      execute: (args) => App.page.verifyBundle(args.bundle),
    };
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
