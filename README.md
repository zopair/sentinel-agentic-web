# SENTINEL: open agentic web entry

A standalone, public open agentic website for SENTINEL. It meets the four parts of the
Worldwide Agentic Web minimum viable profile: a public `agent-manifest.json`, a runtime
that runs the published agent network in the browser with no server-side agent code, an
interface a visitor talks to, and a panel where a visitor sets their own LLM provider and
key.

The verification step is the point. A visitor, or the agent, can run SENTINEL's own
verifier on a published evidence bundle, in the browser, as WebAssembly, and read the
verdict: what the record proves, and which actions the agent was refused.

- Live site: https://zopair.github.io/sentinel-agentic-web/
- Network URL: https://zopair.github.io/sentinel-agentic-web/sentinel_evidence
- Manifest: `agent-manifest.json`
- Network: `sentinel_evidence.network.json` (built from `sentinel_evidence.hocon`)
- Verifier used: https://zopair.github.io/SENTINEL/verify/, source at
  https://github.com/zopair/SENTINEL

## What runs where

| File | What it does |
| --- | --- |
| `index.html` | The page: what the site is, the verification panel, the assistant. |
| `page.js` | The page's own operations: read a published bundle's record, run the verifier, render the verdict. |
| `site-actions.js` | Registers those operations as the agent's `website_*` tools. |
| `site.js` | Mounts the assistant. |
| `runtime.bundle.js` | The browser runtime from the challenge's `agentify-website` skill, bundled unchanged into one ES module so the site is a flat static folder. It is nsdeploy's runtime (Apache 2.0, see `runtime-LICENSE.txt`). |
| `bridge/` | The action bridge other agent sites load. This site shares no actions with other sites. |

The bundles and the verifier's source are fetched over CORS from
`https://zopair.github.io/SENTINEL/`, the project's public repository. Nothing is
uploaded, and no key is sent anywhere except the model provider the visitor chooses.

## The four declared limits

Process independence and supervisor trust are not established, and key separation and
observation independence are partial. A pass does not remove them; the page and the agent
say so.

## Licence

The SENTINEL core (runtime, broker, policy) is proprietary, all rights reserved. This
repository contains none of it. It carries the public browser runtime from the challenge
skill, this page's own code, and links to the public verifier, evidence specifications
and published evidence bundles.

SENTINEL is by Aly Hussein Zopair.
