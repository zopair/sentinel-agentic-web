// ../site/runtime/actions.js
var plain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
var badKeys = /* @__PURE__ */ new Set(["__proto__", "prototype", "constructor"]);
function cloneData(value) {
  const text = JSON.stringify(value);
  if (!text || text.length > 65536) throw new Error("Action data exceeds 64 KB.");
  return JSON.parse(text, (key, v) => {
    if (badKeys.has(key)) throw new Error("Unsafe object key.");
    return v;
  });
}
var keywords = /* @__PURE__ */ new Set(["type", "properties", "required", "additionalProperties", "items", "enum", "minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems", "format", "title", "description", "default"]);
function checkSchema(schema, depth = 0) {
  if (!plain(schema) || depth > 8) throw new Error("Invalid action schema.");
  for (const key of Object.keys(schema)) if (!keywords.has(key) && !key.startsWith("x-")) throw new Error(`Unsupported action schema keyword: ${key}`);
  if (!["object", "array", "string", "integer", "number", "boolean"].includes(schema.type)) throw new Error("Action schema requires a supported type.");
  if (schema.enum && (!Array.isArray(schema.enum) || !schema.enum.length)) throw new Error("Invalid enum.");
  if (schema.format && !["date", "email"].includes(schema.format)) throw new Error("Supported formats: date, email.");
  for (const key of ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems"]) {
    if (schema[key] !== void 0 && !Number.isFinite(schema[key])) throw new Error(`Invalid ${key}.`);
  }
  if (schema.type === "object") {
    if (!plain(schema.properties)) throw new Error("Object schema requires properties.");
    if (schema.additionalProperties !== void 0 && schema.additionalProperties !== false) throw new Error("Action objects must reject extra fields.");
    if (schema.required && (!Array.isArray(schema.required) || schema.required.some((k) => !Object.hasOwn(schema.properties, k)))) throw new Error("Invalid required fields.");
    Object.values(schema.properties).forEach((s) => checkSchema(s, depth + 1));
  }
  if (schema.type === "array") checkSchema(schema.items, depth + 1);
}
function validateData(schema, value, path = "arguments") {
  const fail = () => {
    throw new Error(`Invalid ${path}.`);
  };
  if (schema.type === "object") {
    if (!plain(value)) fail();
    for (const key of schema.required || []) if (!Object.hasOwn(value, key)) throw new Error(`Missing ${path}.${key}.`);
    for (const [key, v] of Object.entries(value)) {
      if (badKeys.has(key) || !Object.hasOwn(schema.properties, key)) throw new Error(`Unexpected ${path}.${key}.`);
      validateData(schema.properties[key], v, `${path}.${key}`);
    }
  } else if (schema.type === "array") {
    if (!Array.isArray(value) || value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? 1e3)) fail();
    value.forEach((v, i) => validateData(schema.items, v, `${path}[${i}]`));
  } else if (schema.type === "integer" || schema.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value) || schema.type === "integer" && !Number.isInteger(value) || value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity)) fail();
  } else if (schema.type === "string") {
    if (typeof value !== "string" || value.length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? 65536)) fail();
    if (schema.format === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) fail();
    if (schema.format === "date" && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)) fail();
  } else if (typeof value !== "boolean") fail();
  if (schema.enum && !schema.enum.some((v) => JSON.stringify(v) === JSON.stringify(value))) fail();
}
function actionBindings(component) {
  if (component.kind === "action") return [{ action: component.action, arguments: component.arguments || {} }];
  return component.submit?.actions || [];
}
var slyKey = /^[A-Za-z_][\w-]{0,63}$/;
function slyDataPolicy(policy2) {
  const lists = { reads: [], writes: [] };
  if (policy2 === void 0 || policy2 === null) return lists;
  if (!plain(policy2)) throw new Error("slyData must be an object with reads and writes.");
  for (const kind of ["reads", "writes"]) {
    const keys = policy2[kind] ?? [];
    if (!Array.isArray(keys) || keys.some((k) => typeof k !== "string" || !slyKey.test(k) || badKeys.has(k))) throw new Error(`slyData.${kind} must list sly_data keys.`);
    lists[kind] = [...new Set(keys)];
  }
  return lists;
}
function pickSlyData(slyData, keys) {
  const out = {};
  if (!plain(slyData)) return out;
  for (const key of keys || []) {
    if (Object.hasOwn(slyData, key) && slyData[key] !== null && slyData[key] !== void 0) out[key] = slyData[key];
  }
  return out;
}
var ActionRegistry = class {
  constructor() {
    this.entries = /* @__PURE__ */ new Map();
    this.sequence = 0;
    this.discoveryIssues = [];
  }
  register(scope, definition, execute = definition.execute) {
    const { name, description, inputSchema, outputSchema, effect = "write", availability = "local-only", callerOrigins = [], timeoutMs = 18e4, confirmsInWindow = false, slyData } = cloneData(definition);
    if (!/^[A-Za-z][\w-]{0,79}$/.test(name || "") || !description || typeof execute !== "function") throw new Error("Action requires name, description and execute function.");
    if (!["read", "write", "irreversible"].includes(effect) || !["local-only", "bridge", "top-level"].includes(availability)) throw new Error("Invalid action policy.");
    if (!Array.isArray(callerOrigins) || callerOrigins.some((o) => o !== "*" && new URL(o).origin !== o)) throw new Error("callerOrigins must contain exact origins.");
    if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 3e5) throw new Error("timeoutMs must be 100\u2013300000.");
    checkSchema(inputSchema);
    if (inputSchema.type !== "object") throw new Error("Action input must be an object.");
    if (outputSchema) checkSchema(outputSchema);
    const ref = `${scope.base.replace(/\/$/, "")}/${encodeURIComponent(scope.network)}#${name}`;
    if (this.entries.has(ref)) throw new Error(`Duplicate action: ${name}`);
    const entry = { ref, name, description, inputSchema, outputSchema, effect, availability, callerOrigins, timeoutMs, confirmsInWindow: confirmsInWindow === true, slyData: slyDataPolicy(slyData), ...scope, execute };
    this.entries.set(ref, entry);
    return ref;
  }
  catalog(scope) {
    return [...this.entries.values()].filter((e) => e.base === scope.base && e.network === scope.network).map(({ ref, name, description, inputSchema, effect, availability }) => cloneData({ ref, name, description, inputSchema, effect, availability }));
  }
  validatePresentation(result, allowed) {
    const issues = [];
    if (result.presentation) result.presentation.components = result.presentation.components.filter((c) => {
      try {
        const bindings = actionBindings(c);
        if (!Array.isArray(bindings) || bindings.length > 12) throw new Error("Invalid action list.");
        for (const b of bindings) {
          if (!plain(b) || !allowed.has(b.action) || !this.entries.has(b.action)) throw new Error("Action is not available to this invocation.");
          if (Object.keys(b).some((k) => !["action", "arguments", "inputs"].includes(k))) throw new Error("Unknown action binding field.");
          const args = cloneData(b.arguments || {});
          if (!plain(args) || b.inputs !== void 0 && !plain(b.inputs)) throw new Error("Invalid arguments or input mapping.");
          for (const [key, field] of Object.entries(b.inputs || {})) {
            if (c.kind !== "form" || typeof field !== "string" || !Object.hasOwn(c.schema.properties, field) || Object.hasOwn(args, key)) throw new Error("Invalid field mapping.");
            if (!Object.hasOwn(this.entries.get(b.action).inputSchema.properties, key)) throw new Error("Unknown action argument.");
          }
          const schema = this.entries.get(b.action).inputSchema;
          for (const [key, value] of Object.entries(args)) {
            if (!Object.hasOwn(schema.properties, key)) throw new Error("Unknown action argument.");
            validateData(schema.properties[key], value, key);
          }
          for (const key of schema.required || []) if (!Object.hasOwn(args, key) && !Object.hasOwn(b.inputs || {}, key)) throw new Error(`Missing action argument: ${key}`);
        }
        return true;
      } catch (err) {
        issues.push(err.message);
        return false;
      }
    });
    if (issues.length) result.presentationIssues = [...result.presentationIssues || [], ...issues];
    if (result.presentation?.components.length === 0) {
      result.presentation = null;
      if (!result.text) result.text = "The proposed action could not be validated. Please ask me to try again.";
    }
    return result;
  }
  prepare(component, values = {}) {
    values = cloneData(values);
    return actionBindings(component).map((b) => {
      const entry = this.entries.get(b.action);
      if (!entry) throw new Error("Action is no longer available.");
      const args = cloneData(b.arguments || {});
      for (const [key, field] of Object.entries(b.inputs || {})) if (Object.hasOwn(values, field)) args[key] = values[field];
      validateData(entry.inputSchema, args);
      return { entry, args };
    });
  }
  async execute(plan, confirm, invocationId) {
    if (!await confirm(plan.map(({ entry, args }) => ({ action: entry.name, description: entry.description, origin: new URL(entry.base).origin, effect: entry.effect, arguments: cloneData(args) })))) return null;
    const receipts = [];
    for (let i = 0; i < plan.length; i++) {
      const { entry, args } = plan[i];
      const requestId = `${invocationId}:${i}`;
      const controller = new AbortController();
      const slyData = pickSlyData(plan[i].slyData, entry.slyData.reads);
      let timer;
      try {
        const returned = cloneData(await Promise.race([
          Promise.resolve().then(() => entry.execute(cloneData(args), { requestId, signal: controller.signal, slyData: cloneData(slyData) })),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              reject(new Error("Action timed out; outcome unknown. Check the site before retrying."));
            }, entry.timeoutMs);
          })
        ]));
        let result = returned;
        let written = null;
        if (plain(returned) && Object.hasOwn(returned, "sly_data")) {
          ({ sly_data: written, ...result } = returned);
          written = pickSlyData(written, entry.slyData.writes);
        }
        if (entry.outputSchema) validateData(entry.outputSchema, result, "result");
        receipts.push({ action: entry.ref, requestId, status: "succeeded", result, ...written ? { slyData: written } : {} });
      } catch (error) {
        receipts.push({ action: entry.ref, requestId, status: "unknown", error: String(error.message || error) });
        for (const { entry: rest } of plan.slice(i + 1)) receipts.push({ action: rest.ref, status: "not_started" });
        break;
      } finally {
        clearTimeout(timer);
      }
    }
    return receipts;
  }
};

// ../site/runtime/trusted-types.js
var policy;
function trustedPolicy() {
  if (policy !== void 0) return policy;
  policy = null;
  try {
    policy = globalThis.trustedTypes?.createPolicy("agentify-website", { createHTML: (html) => html, createScriptURL: (url2) => url2 }) ?? null;
  } catch {
  }
  return policy;
}
function trustedHtml(html) {
  const p = trustedPolicy();
  return p ? p.createHTML(String(html)) : html;
}

// ../site/runtime/form-actions.js
var secret = /password|passwd|secret|token|csrf|authorization|cookie|credit.?card|card.?number|cvv|cvc|otp/i;
var unsafe = /* @__PURE__ */ new Set(["__proto__", "constructor", "prototype"]);
var controls = (form) => [...form.elements].filter((e) => e.name && !e.matches(":disabled"));
var label = (e) => (e.getAttribute("aria-label") || [...e.labels || []].map((l) => l.textContent).join(" ") || e.name || "").trim().slice(0, 200);
var hash = (text) => {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0).toString(36);
};
function ownUrl(path, base) {
  const url2 = new URL(path, base);
  if (!["http:", "https:"].includes(url2.protocol) || url2.origin !== location.origin || url2.username || url2.password) throw new Error("Form pages and endpoints must be on the owning origin.");
  url2.hash = "";
  return url2;
}
async function boundedText(response) {
  if (!response.body) return "";
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let size = 0, text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > 1024 * 1024) throw new Error("Form page/response exceeds 1 MB.");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
}
async function pageDocument(url2, signal) {
  const response = await fetch(url2, { credentials: "same-origin", cache: "no-store", redirect: "error", signal });
  if (!response.ok || !(response.headers.get("content-type") || "").includes("text/html")) throw new Error("Form page unavailable or not HTML; sign in on the owning site if needed.");
  const doc = new DOMParser().parseFromString(trustedHtml(await boundedText(response)), "text/html");
  const base = ownUrl(doc.querySelector("base[href]")?.getAttribute("href") || url2, url2);
  return { doc, base };
}
function describe(form, pageUrl, base, index, submitIndex) {
  if (form.closest("[data-nsdeploy-ignore],[data-nsdeploy-ui]")) throw new Error("Excluded by site owner or agent UI.");
  const all = controls(form);
  if (form.hasAttribute("onsubmit") || [...form.elements].some((e) => [...e.attributes].some((a) => /^on/i.test(a.name)))) throw new Error("Inline JavaScript form requires a registered module.");
  if (all.some((e) => ["password", "file", "image"].includes(e.type) || /cc-|one-time-code|password/.test(e.autocomplete || ""))) throw new Error("Sensitive/file controls require the site's own UI.");
  const submitters = [...form.elements].filter((e) => e.type === "submit" && !e.matches(":disabled"));
  const submitter = submitters[submitIndex];
  const attr = (name2) => submitter?.getAttribute(`form${name2}`) ?? form.getAttribute(name2);
  if (!attr("action")) throw new Error("No explicit native action; JavaScript-only forms require a registered module.");
  const endpoint = ownUrl(attr("action"), base).href;
  const method = (attr("method") || "get").toUpperCase();
  const enctype = (attr("enctype") || "application/x-www-form-urlencoded").toLowerCase();
  if (!["GET", "POST"].includes(method) || !["application/x-www-form-urlencoded", "multipart/form-data"].includes(enctype)) throw new Error("Unsupported native form method/encoding.");
  const fields = /* @__PURE__ */ new Map();
  for (const e of all) {
    if (["hidden", "submit", "button", "reset"].includes(e.type) || e.readOnly) continue;
    if (secret.test(e.name) || unsafe.has(e.name)) throw new Error("Sensitive or unsafe field name requires the site's own UI.");
    if (!["INPUT", "SELECT", "TEXTAREA"].includes(e.tagName)) throw new Error("Custom controls require a registered module.");
    if (!fields.has(e.name)) fields.set(e.name, []);
    fields.get(e.name).push(e);
  }
  const properties = /* @__PURE__ */ Object.create(null), required = [];
  for (const [name2, group] of fields) {
    const e = group[0];
    let s = { type: "string", title: label(e) };
    if (group.every((c) => c.type === "radio")) s.enum = group.map((c) => c.value);
    else if (group.every((c) => c.type === "checkbox")) {
      s = group.length === 1 ? { ...s, type: "boolean" } : { ...s, type: "array", items: { type: "string", enum: group.map((c) => c.value) } };
    } else if (group.length > 1) throw new Error("Repeated non-choice field names require a registered module.");
    else if (e.tagName === "SELECT") {
      const values = [...e.options].filter((o) => !o.disabled && !o.parentElement?.disabled).map((o) => o.value);
      if (!values.length) throw new Error("Empty select requires application data.");
      s = e.multiple ? { ...s, type: "array", items: { type: "string", enum: values } } : { ...s, enum: values };
    } else if (e.type === "number" || e.type === "range") {
      s.type = "number";
      for (const [attr2, key] of [["min", "minimum"], ["max", "maximum"]]) if (e.getAttribute(attr2) && Number.isFinite(Number(e.getAttribute(attr2)))) s[key] = Number(e.getAttribute(attr2));
    } else {
      if (["date", "email"].includes(e.type)) s.format = e.type;
      for (const [attr2, key] of [["minlength", "minLength"], ["maxlength", "maxLength"]]) if (e.hasAttribute(attr2)) s[key] = Number(e.getAttribute(attr2));
    }
    properties[name2] = s;
    if (group.some((c) => c.required)) required.push(name2);
  }
  const inputSchema = { type: "object", properties, required };
  if (all.some((e) => (e.type === "hidden" || e.readOnly) && fields.has(e.name))) throw new Error("Hidden/fixed fields overlap editable fields; use a registered module.");
  const effect = form.getAttribute("data-nsdeploy-effect") === "read" ? "read" : "write";
  const identity = `${pageUrl}|${form.id || index}|${submitIndex}`;
  const name = `form_${hash(identity)}`;
  const title = form.getAttribute("aria-label") || form.getAttribute("name") || form.id || submitter?.textContent || submitter?.value || `Form ${index + 1}`;
  const description = `${title.trim().slice(0, 200)}: ${method} ${new URL(endpoint).pathname}. Native form on ${new URL(pageUrl).pathname}. Returns a server response; business success must be verified from its content.`;
  const signature = JSON.stringify({
    endpoint,
    method,
    enctype,
    inputSchema,
    effect,
    hidden: all.filter((e) => e.type === "hidden").map((e) => [e.name, secret.test(e.name) ? null : e.value]),
    fixed: all.filter((e) => e.readOnly).map((e) => [e.name, e.value]),
    submit: submitter ? [submitter.name, submitter.value] : null
  });
  return { name, description, inputSchema, effect, signature, endpoint, method, enctype, form, fields, submitter };
}
function fill(def, args) {
  validateData(def.inputSchema, args);
  for (const [name, group] of def.fields) {
    const value = args[name];
    for (const e of group) {
      if (e.type === "checkbox") e.checked = group.length === 1 ? value === true : (value || []).includes(e.value);
      else if (e.type === "radio") e.checked = value === e.value;
      else if (e.tagName === "SELECT" && e.multiple) for (const o of e.options) o.selected = (value || []).includes(o.value);
      else e.value = value == null ? "" : String(value);
    }
  }
  if (!HTMLFormElement.prototype.checkValidity.call(def.form)) throw new Error("The website's native form validation rejected these values. Nothing was submitted.");
}
function responseEvidence(text, contentType, hiddenValues) {
  const redact = (value) => {
    let result = value;
    for (const v of hiddenValues) if (v.length >= 4) result = result.split(v).join("[redacted]");
    return result;
  };
  if (contentType.includes("json")) {
    const data = JSON.parse(text, (key, value) => secret.test(key) || unsafe.has(key) ? void 0 : value);
    return { format: "json", text: redact(JSON.stringify(data)).slice(0, 12e3) };
  }
  const doc = new DOMParser().parseFromString(trustedHtml(text), "text/html");
  doc.querySelectorAll("script,style,template,form,input,textarea,select,[hidden]").forEach((e) => e.remove());
  return { format: "text", text: redact(doc.body.textContent.replace(/\s+/g, " ").trim()).slice(0, 12e3) };
}
async function registerFormActions(actions, { pages = [], callerOrigins = [], base = location.href, report = () => {
} } = {}) {
  let count = 0;
  for (const path of pages) {
    try {
      const url2 = ownUrl(path, base).href;
      const source = await pageDocument(url2, AbortSignal.timeout(15e3));
      const forms = [...source.doc.forms];
      if (!forms.length) report({ page: path, reason: "No native forms found. Client-rendered/JavaScript-only pages need a registered module." });
      for (let index = 0; index < forms.length; index++) {
        const n = Math.max(1, [...forms[index].elements].filter((e) => e.type === "submit" && !e.matches(":disabled")).length);
        for (let submitIndex = 0; submitIndex < n; submitIndex++) {
          try {
            const def = describe(forms[index], url2, source.base, index, submitIndex);
            actions.register({
              name: def.name,
              description: def.description,
              inputSchema: def.inputSchema,
              effect: def.effect,
              availability: "bridge",
              callerOrigins,
              async execute(args, { signal }) {
                const fresh = await pageDocument(url2, signal || AbortSignal.timeout(15e3));
                const form = def.form.id ? fresh.doc.getElementById(def.form.id) : fresh.doc.forms[index];
                if (!form || form.tagName !== "FORM") throw new Error("Form disappeared; refresh the agent page.");
                const current = describe(form, url2, fresh.base, index, submitIndex);
                if (current.signature !== def.signature) throw new Error("Form changed since review; refresh the agent page. Nothing was submitted.");
                return submitNativeForm(current, args, signal);
              }
            });
            count++;
          } catch (error) {
            report({ page: path, form: index + 1, reason: error.message });
          }
        }
      }
    } catch (error) {
      report({ page: path, reason: error.message });
    }
  }
  return count;
}
async function submitNativeForm(current, args, signal) {
  fill(current, args);
  const data = new FormData(current.form, current.submitter);
  const endpoint = new URL(current.endpoint);
  const options2 = { method: current.method, credentials: "same-origin", redirect: "error", signal };
  if (current.method === "GET") endpoint.search = new URLSearchParams(data).toString();
  else options2.body = current.enctype === "multipart/form-data" ? data : new URLSearchParams(data);
  const response = await fetch(endpoint, options2);
  if (!response.ok) throw new Error(`Website returned HTTP ${response.status}; check the site before retrying.`);
  const evidence2 = responseEvidence(
    await boundedText(response),
    response.headers.get("content-type") || "",
    controls(current.form).filter((e) => e.type === "hidden" || e.readOnly).map((e) => e.value)
  );
  return { outcome: "response_received", businessOutcome: "unverified", httpStatus: response.status, evidence: evidence2 };
}
function watchHostForms(registry, scope, { doc = document, onChange = () => {
} } = {}) {
  const ids = /* @__PURE__ */ new WeakMap(), owned = /* @__PURE__ */ new Set();
  let serial = 0, timer;
  const refresh = () => {
    clearTimeout(timer);
    const before = [...owned].join("|");
    for (const ref of owned) registry.entries.delete(ref);
    owned.clear();
    registry.discoveryIssues = registry.discoveryIssues.filter((i) => !(i.base === scope.base && i.network === scope.network && i.source === "host"));
    const report = (reason) => registry.discoveryIssues.push({ ...scope, source: "host", page: "Host page", reason });
    let page, base;
    try {
      page = ownUrl(doc.URL, doc.URL).href;
      base = ownUrl(doc.baseURI, page);
    } catch (error) {
      report(error.message);
      onChange();
      return 0;
    }
    const forms = [...doc.forms].filter((f) => !f.closest("[data-nsdeploy-ui],[data-nsdeploy-ignore]"));
    for (const form of forms) {
      if (!ids.has(form)) ids.set(form, ++serial);
      const index = ids.get(form);
      const n = Math.max(1, [...form.elements].filter((e) => e.type === "submit" && !e.matches(":disabled")).length);
      for (let submitIndex = 0; submitIndex < n; submitIndex++) {
        try {
          const def = describe(form, page, base, index, submitIndex);
          const name = `host_${index}_${submitIndex}_${hash(page + def.signature)}`;
          owned.add(registry.register(scope, {
            name,
            description: def.description,
            inputSchema: def.inputSchema,
            effect: def.effect,
            availability: "local-only",
            async execute(args, { signal } = {}) {
              if (!form.isConnected || ownUrl(doc.URL, doc.URL).href !== page) throw new Error("Host form disappeared or page changed; request a new proposal.");
              const current = describe(form, page, ownUrl(doc.baseURI, page), index, submitIndex);
              if (current.signature !== def.signature) throw new Error("Form changed since review. Nothing was submitted.");
              const copy = doc.cloneNode(true);
              const originals = doc.querySelectorAll("input,textarea,select");
              const copies = copy.querySelectorAll("input,textarea,select");
              originals.forEach((e, i) => {
                if (e.type !== "file") copies[i].value = e.value;
                if (e.tagName === "INPUT") copies[i].checked = e.checked;
                if (e.tagName === "SELECT") [...e.options].forEach((o, j) => {
                  copies[i].options[j].selected = o.selected;
                });
              });
              const cloned = copy.forms[[...doc.forms].indexOf(form)];
              return submitNativeForm(describe(cloned, page, base, index, submitIndex), args, signal);
            }
          }));
        } catch (error) {
          report(error.message);
        }
      }
    }
    if (!owned.size) report("No native host forms connected. Embed the widget beside existing native forms or register JavaScript actions.");
    if (before !== [...owned].join("|")) onChange();
    return owned.size;
  };
  refresh();
  const observer = new MutationObserver((records) => {
    if (records.some((r) => !r.target.parentElement?.closest("[data-nsdeploy-ui]") && !r.target.closest?.("[data-nsdeploy-ui]"))) {
      clearTimeout(timer);
      timer = setTimeout(refresh, 50);
    }
  });
  observer.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  const dispose = () => {
    observer.disconnect();
    clearTimeout(timer);
    for (const ref of owned) registry.entries.delete(ref);
    owned.clear();
  };
  window.addEventListener("pagehide", dispose, { once: true });
  return { refresh, dispose };
}

// ../site/runtime/web-crypto.js
function fallbackSha256(bytes) {
  const constants = [
    1116352408,
    1899447441,
    3049323471,
    3921009573,
    961987163,
    1508970993,
    2453635748,
    2870763221,
    3624381080,
    310598401,
    607225278,
    1426881987,
    1925078388,
    2162078206,
    2614888103,
    3248222580,
    3835390401,
    4022224774,
    264347078,
    604807628,
    770255983,
    1249150122,
    1555081692,
    1996064986,
    2554220882,
    2821834349,
    2952996808,
    3210313671,
    3336571891,
    3584528711,
    113926993,
    338241895,
    666307205,
    773529912,
    1294757372,
    1396182291,
    1695183700,
    1986661051,
    2177026350,
    2456956037,
    2730485921,
    2820302411,
    3259730800,
    3345764771,
    3516065817,
    3600352804,
    4094571909,
    275423344,
    430227734,
    506948616,
    659060556,
    883997877,
    958139571,
    1322822218,
    1537002063,
    1747873779,
    1955562222,
    2024104815,
    2227730452,
    2361852424,
    2428436474,
    2756734187,
    3204031479,
    3329325298
  ];
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[bytes.length] = 128;
  const bitLength = BigInt(bytes.length) * 8n;
  for (let i = 0; i < 8; i++) padded[paddedLength - 1 - i] = Number(bitLength >> BigInt(i * 8) & 255n);
  const hash2 = new Uint32Array([1779033703, 3144134277, 1013904242, 2773480762, 1359893119, 2600822924, 528734635, 1541459225]);
  const words = new Uint32Array(64);
  const rotate = (value, amount) => value >>> amount | value << 32 - amount;
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const base = offset + i * 4;
      words[i] = padded[base] << 24 | padded[base + 1] << 16 | padded[base + 2] << 8 | padded[base + 3];
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotate(words[i - 15], 7) ^ rotate(words[i - 15], 18) ^ words[i - 15] >>> 3;
      const s1 = rotate(words[i - 2], 17) ^ rotate(words[i - 2], 19) ^ words[i - 2] >>> 10;
      words[i] = words[i - 16] + s0 + words[i - 7] + s1 >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = hash2;
    for (let i = 0; i < 64; i++) {
      const s1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
      const t1 = h + s1 + (e & f ^ ~e & g) + constants[i] + words[i] >>> 0;
      const s0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
      const t2 = s0 + (a & b ^ a & c ^ b & c) >>> 0;
      h = g;
      g = f;
      f = e;
      e = d + t1 >>> 0;
      d = c;
      c = b;
      b = a;
      a = t1 + t2 >>> 0;
    }
    for (const [i, value] of [a, b, c, d, e, f, g, h].entries()) hash2[i] = hash2[i] + value >>> 0;
  }
  return [...hash2].map((value) => value.toString(16).padStart(8, "0")).join("");
}
async function sha256Hex(value, cryptoImpl = globalThis.crypto) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
  if (typeof cryptoImpl?.subtle?.digest === "function") {
    const digest = await cryptoImpl.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  return fallbackSha256(bytes);
}

// ../site/runtime/discovered-actions.js
function url(value) {
  const u = new URL(value);
  if (!["https:", "http:"].includes(u.protocol) || u.username || u.password || u.hash || value.includes("\\")) throw new Error("Invalid discovered endpoint.");
  return u;
}
async function read(response, limit = 65536) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new Error("Action response exceeded its size limit; outcome may be unknown.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder().decode(bytes);
}
var options = (signal) => ({ signal, credentials: "omit", mode: "cors", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer" });
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  return value;
}
async function formFingerprint(form) {
  const attributes = (node) => Object.fromEntries([...node.attributes].map((a) => [a.name, a.value]));
  const contract = { attributes: attributes(form), controls: [...form.querySelectorAll("input,select,textarea,button,option")].map((n) => ({
    tag: n.tagName.toLowerCase(),
    attributes: attributes(n),
    ...n.tagName === "OPTION" ? { text: n.textContent } : {}
  })) };
  return sha256Hex(JSON.stringify(canonical(contract)));
}
async function formRequest(request, args, signal) {
  const response = await fetch(url(request.page), options(signal));
  if (!response.ok) throw new Error(`Cannot refresh source form: HTTP ${response.status}. No submission sent.`);
  const doc = new DOMParser().parseFromString(trustedHtml(await read(response, 2e6)), "text/html");
  const source = doc.forms[request.index];
  if (!source || await formFingerprint(source) !== request.fingerprint) throw new Error("Source form changed. Rebuild with --action-refresh and review it. No submission sent.");
  const form = source.cloneNode(true);
  for (const node of form.querySelectorAll("input,textarea,select")) {
    if (!node.name || node.disabled) continue;
    const value = args[node.name];
    if (node.type === "checkbox" || node.type === "radio") node.checked = (Array.isArray(value) ? value : [value]).includes(node.value);
    else if (node.tagName === "SELECT" && node.multiple) {
      for (const option of node.options) option.selected = (value || []).includes(option.value);
    } else {
      const supplied = value === void 0 ? "" : String(value);
      node.value = supplied;
      if (node.value !== supplied) throw new Error(`Invalid native form value for ${node.name}. No submission sent.`);
    }
  }
  if (!form.checkValidity()) throw new Error("Form values violate the source website's constraints. No submission sent.");
  const data = new URLSearchParams(new FormData(form));
  const endpoint = url(request.url);
  if (request.method === "GET") {
    endpoint.search = data.toString();
    return { endpoint, init: {} };
  }
  return { endpoint, init: { body: data } };
}
function apiRequest(request, args) {
  let template = request.url;
  for (const field of request.bindings.filter((f) => f.in === "path")) {
    const value = String(args[field.name]);
    if (!/^[-a-zA-Z0-9_.~]+$/.test(value) || [".", ".."].includes(value)) throw new Error("Unsafe API path parameter.");
    template = template.replaceAll(`{${field.name}}`, encodeURIComponent(value));
  }
  if (/[{}]/.test(template)) throw new Error("Unresolved API path parameter.");
  const endpoint = url(template), body = {};
  if (endpoint.origin !== url(request.url).origin) throw new Error("API endpoint origin changed.");
  for (const field of request.bindings) {
    if (!Object.hasOwn(args, field.name)) continue;
    let value = args[field.name];
    if (field.in === "query") endpoint.searchParams.set(field.name, String(value));
    if (field.in === "body") {
      if (request.jsonFields.includes(field.name)) {
        value = cloneData(JSON.parse(value));
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${field.name} must contain a JSON object.`);
      }
      body[field.name] = value;
    }
  }
  return { endpoint, init: request.body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {} };
}
function evidence(text, contentType) {
  if (contentType.includes("json")) {
    try {
      return JSON.parse(text, (key, value) => /password|secret|token|authorization|cookie|api.?key/i.test(key) ? "[redacted]" : value);
    } catch {
      return { note: "Response declared JSON but could not be parsed." };
    }
  }
  if (contentType.includes("html")) {
    const doc = new DOMParser().parseFromString(trustedHtml(text), "text/html");
    doc.querySelectorAll("script,style,form,iframe,object").forEach((n) => n.remove());
    return doc.body.textContent.trim().slice(0, 16e3);
  }
  return text.slice(0, 16e3);
}
function registerDiscoveredActions(actions, document2, callerOrigins = []) {
  if (document2.version !== 1 || !Array.isArray(document2.actions) || document2.actions.length > 100) throw new Error("Invalid discovered action catalog.");
  for (const candidate of document2.actions) {
    if (candidate.enabled !== true) continue;
    const action = cloneData(candidate), request = action.request;
    url(request.url);
    if (!["form", "http"].includes(request.kind) || !["GET", "POST", "PUT", "PATCH", "DELETE"].includes(request.method)) throw new Error("Unsupported discovered request.");
    if (request.kind === "form" && (url(request.page).origin !== url(request.url).origin || !["GET", "POST"].includes(request.method))) throw new Error("Invalid form destination.");
    actions.register({
      name: action.name,
      description: action.description,
      inputSchema: action.inputSchema,
      effect: action.effect,
      availability: action.effect === "read" ? "bridge" : "top-level",
      callerOrigins,
      execute: async (args, { signal }) => {
        validateData(action.inputSchema, args);
        const { endpoint, init } = request.kind === "form" ? await formRequest(request, args, signal) : apiRequest(request, args);
        const response = await fetch(endpoint, { ...options(signal), method: request.method, ...init });
        const text = await read(response, 48e3);
        return {
          state: "response_received",
          businessOutcome: "unverified",
          httpStatus: response.status,
          httpOk: response.ok,
          method: request.method,
          url: endpoint.href,
          data: evidence(text, response.headers.get("content-type") || "")
        };
      }
    });
  }
}
async function loadDiscoveredActions(actions, catalogUrl, callerOrigins = []) {
  const response = await fetch(catalogUrl, options());
  if (!response.ok) throw new Error(`Discovered action catalog unavailable: HTTP ${response.status}.`);
  registerDiscoveredActions(actions, JSON.parse(await read(response, 2e6)), callerOrigins);
}

// ../site/runtime/action-transport.js
var protocol = "nsdeploy-actions-v1";
function sameOriginAsset(base, path) {
  const url2 = new URL(path, `${base.replace(/\/$/, "")}/`);
  if (!["http:", "https:"].includes(url2.protocol) || url2.origin !== new URL(base).origin || url2.username || url2.password) throw new Error("Action assets must belong to their publishing origin.");
  return url2.href;
}
async function loadActionModule(registry, scope, manifest, { bridge = false } = {}) {
  if (!manifest.actions) return;
  if (new URL(scope.base).origin !== location.origin) throw new Error("Executable action adapters must run on their own origin.");
  if (manifest.actions.version !== 1) throw new Error("Unsupported action protocol.");
  const actions = { register: (definition) => registry.register(scope, definition) };
  if (manifest.actions.catalog) await loadDiscoveredActions(actions, sameOriginAsset(scope.base, manifest.actions.catalog), manifest.actions.callerOrigins || []);
  for (const path of new Set([manifest.actions.module, ...manifest.actions.modules || []].filter(Boolean))) {
    const module = await import(sameOriginAsset(scope.base, path));
    if (typeof module.registerActions !== "function") throw new Error("Action modules must export registerActions.");
    await module.registerActions(actions);
  }
  await registerFormActions(actions, {
    pages: manifest.actions.pages || [],
    callerOrigins: manifest.actions.callerOrigins || [],
    base: scope.base,
    report: (issue) => {
      registry.discoveryIssues.push({ ...scope, ...issue });
      console.warn("Action discovery:", issue);
    }
  });
  if (manifest.actions.hostPage && !bridge) {
    registry.hostForms?.dispose();
    registry.hostForms = watchHostForms(registry, scope, { onChange: () => registry.onChange?.() });
  }
  if (!registry.catalog(scope).length && !(manifest.actions.hostPage && !bridge)) {
    registry.discoveryIssues.push({ ...scope, page: "Action sources", reason: "No website actions connected. Check configured routes/modules on the actual application origin; a generated agent page supplies no business actions." });
  }
}
function reviewActions(items, title = "Review actions") {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.style.cssText = "max-width:640px;width:85%;max-height:85vh;overflow:auto;border:1px solid #888;border-radius:12px;padding:24px;font:16px system-ui";
    const heading = document.createElement("h2");
    heading.textContent = title;
    heading.tabIndex = -1;
    heading.autofocus = true;
    const details = document.createElement("pre");
    details.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere";
    details.textContent = items.map((i) => `${i.action} \u2014 ${i.origin} (${i.effect})
${i.description || ""}
${JSON.stringify(i.arguments, null, 2)}`).join("\n\n");
    const yes = document.createElement("button");
    yes.textContent = "Confirm actions";
    const no = document.createElement("button");
    no.textContent = "Cancel";
    const finish = (value) => {
      dialog.close();
      dialog.remove();
      resolve(value);
    };
    yes.onclick = () => finish(true);
    no.onclick = () => finish(false);
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      finish(false);
    });
    dialog.append(heading, details, yes, no);
    document.body.append(dialog);
    dialog.showModal();
  });
}
async function serveActionBridge() {
  const base = new URL("./", location.href).href.replace(/\/$/, "");
  const response = await fetch(`${base}/agent-manifest.json`);
  if (!response.ok) throw new Error("Cannot load action manifest.");
  const manifest = await response.json();
  const registry = new ActionRegistry();
  const scope = { base, network: manifest.networks[0].name };
  await loadActionModule(registry, scope, manifest, { bridge: true });
  const peer = window.opener || (window.parent !== window ? window.parent : null);
  if (!peer) {
    document.body.append("Open this page through an agent action.");
    return;
  }
  let connected = false;
  const ready = () => {
    if (!connected) peer.postMessage({ protocol, type: "ready" }, "*");
  };
  const interval = setInterval(ready, 250);
  ready();
  window.addEventListener("pagehide", () => clearInterval(interval), { once: true });
  window.addEventListener("message", (event) => {
    if (connected || event.source !== peer || event.origin === "null" || event.data?.protocol !== protocol || event.data?.type !== "connect" || event.ports.length !== 1) return;
    connected = true;
    clearInterval(interval);
    const caller = event.origin;
    const allowed = [...registry.entries.values()].filter((e) => e.availability !== "local-only" && (e.callerOrigins.includes(caller) || e.callerOrigins.includes("*")));
    const port = event.ports[0];
    const seen = /* @__PURE__ */ new Set();
    let busy = false;
    port.onmessage = async ({ data }) => {
      const id = data?.id;
      if (!Number.isSafeInteger(id)) return;
      try {
        const request = cloneData(data);
        if (request.type === "catalog") {
          const value = allowed.map(({ name, description, inputSchema, outputSchema, effect, availability, slyData }) => ({ name, description, inputSchema, outputSchema, effect, availability, slyData }));
          port.postMessage({ id, ok: true, value });
          return;
        }
        if (request.type !== "execute" || busy) throw new Error("Invalid or concurrent action request.");
        const entry = allowed.find((e) => e.name === request.name);
        if (!entry) throw new Error("Action is not exposed to this caller.");
        if (entry.effect !== "read" || entry.availability === "top-level") {
          if (window.top !== window || !window.opener) throw new Error("This action requires its own confirmation window.");
        }
        if (typeof request.requestId !== "string" || request.requestId.length > 200 || seen.has(request.requestId)) throw new Error("Invalid or repeated request ID.");
        validateData(entry.inputSchema, request.args);
        busy = true;
        try {
          if (entry.effect !== "read" && !entry.confirmsInWindow && !await reviewActions([{ action: entry.name, description: entry.description, origin: location.origin, effect: entry.effect, arguments: request.args }], `Request from ${caller}`)) throw new Error("User declined; action not started.");
          seen.add(request.requestId);
          const slyData = pickSlyData(request.slyData, entry.slyData.reads);
          const value = cloneData(await entry.execute(request.args, { requestId: request.requestId, callerOrigin: caller, slyData }));
          if (plain(value) && Object.hasOwn(value, "sly_data")) value.sly_data = pickSlyData(value.sly_data, entry.slyData.writes);
          if (entry.outputSchema) {
            const result = plain(value) ? { ...value } : value;
            if (plain(result)) delete result.sly_data;
            validateData(entry.outputSchema, result, "result");
          }
          port.postMessage({ id, ok: true, value });
        } finally {
          busy = false;
        }
      } catch (error) {
        port.postMessage({ id, ok: false, error: String(error.message || error) });
      }
    };
    port.start();
  });
}

// ../site/runtime/action-bridge.js
serveActionBridge().catch((error) => {
  document.body.textContent = `Action bridge error: ${error.message}`;
});
