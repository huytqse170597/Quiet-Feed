// Read the live Relay store without rewriting Relay factories or payloads.
(function initializeQuietFeedRelayReader(global) {
  "use strict";

  if (global.___qfRelayReader) return;
  global.___qfRelayReader = true;

  const MAX_FIBERS = 30000;
  const SOURCE_RETRY_MS = 500;
  let recordSource = null;
  let sourceCheckedAt = -Infinity;

  function findRecordSource() {
    const roots = document.querySelectorAll('[id^="mount_"], #root');
    for (const root of roots) {
      const key = Object.keys(root).find((name) => name.startsWith("__reactContainer$"));
      if (!key) continue;
      // React swaps between the current and work-in-progress tree on commits.
      const container = root[key];
      const source = scanFiberTree(container?.stateNode?.current || container);
      if (source) return source;
    }
    return null;
  }

  function scanFiberTree(start) {
    if (!start) return null;
    const queue = [start];
    const seen = new Set();
    for (let index = 0; index < queue.length && seen.size < MAX_FIBERS; index++) {
      const fiber = queue[index];
      if (!fiber || seen.has(fiber)) continue;
      seen.add(fiber);

      const props = fiber.memoizedProps;
      if (props && typeof props === "object") {
        const environment = props.environment || props.value?.environment;
        if (environment && typeof environment.getStore === "function") {
          try {
            const store = environment.getStore();
            const source = typeof store?.getSource === "function" ? store.getSource() : null;
            if (source && typeof source.get === "function") return source;
          } catch {
            // Try the next component; some environments are partially torn down.
          }
        }
      }

      if (fiber.child) queue.push(fiber.child);
      if (fiber.sibling) queue.push(fiber.sibling);
    }
    return null;
  }

  function getSource(force) {
    const now = Date.now();
    if (!force && (recordSource || now - sourceCheckedAt < SOURCE_RETRY_MS)) return recordSource;
    sourceCheckedAt = now;
    recordSource = findRecordSource();
    return recordSource;
  }

  function getRecord(id, force) {
    if (id === null || id === undefined) return null;
    if (typeof id === "object") return id;
    const key = String(id);
    const source = getSource(force);
    if (!source) return null;
    try {
      const record = source.get(key);
      if (record) return record;
    } catch {
      // A disconnected store can throw during navigation.
      recordSource = null;
    }
    // A missing field or partial list is common. Bound re-discovery to one
    // scan per interval, even when hundreds of linked IDs are unavailable.
    if (force || Date.now() - sourceCheckedAt < SOURCE_RETRY_MS) return null;
    const refreshed = getSource(true);
    if (!refreshed || refreshed === source) return null;
    try { return refreshed.get(key) || null; } catch { return null; }
  }

  // Relay fields carrying arguments use keys such as
  // `video_delivery_response(video_delivery_request:{...})`.
  function fieldValue(record, name, args) {
    if (record === null || record === undefined) return undefined;
    if (!args || typeof args !== "object") return Object.hasOwn(record, name) ? record[name] : undefined;
    const argString = Object.keys(args).sort()
      .map((key) => `${key}:${JSON.stringify(args[key])}`)
      .join(",");
    const candidates = [`${name}(${argString})`, `${name}{${JSON.stringify(args)}}`];
    for (const candidate of candidates) {
      if (Object.hasOwn(record, candidate)) return record[candidate];
    }
    // Only fall back to the plain field after looking up the requested
    // variant. Otherwise a plain SD URL shadows playable_url(quality:"HD").
    if (Object.hasOwn(record, name)) return record[name];
    // Delivery requests vary as Facebook adds optional fields. An unrelated
    // story header or a URL with a different quality is not interchangeable.
    if (name !== "video_delivery_response") return undefined;
    const matches = Object.keys(record).filter(
      (key) => key.startsWith(`${name}(`) || key.startsWith(`${name}{`),
    );
    return matches.length === 1 ? record[matches[0]] : undefined;
  }

  // Hook payloads often contain fragment objects with only a few fields and an
  // __id. Fall back to the full store record when the fragment lacks a field.
  function readField(record, name, args) {
    const direct = fieldValue(record, name, args);
    if (direct !== undefined) return direct;
    const id = record && typeof record === "object" ? record.__id : null;
    if (!id) return undefined;
    const full = getRecord(id);
    return full && full !== record ? fieldValue(full, name, args) : undefined;
  }

  function dereference(value, plural) {
    if (plural) {
      if (value && Array.isArray(value.__refs)) return value.__refs.map((ref) => getRecord(ref));
      if (Array.isArray(value)) return value.map((item) => dereference(item, false));
      return [];
    }
    if (value && typeof value === "object" && typeof value.__ref === "string") {
      return getRecord(value.__ref);
    }
    return value;
  }

  function parseSegment(segment, variables) {
    let plural = false;
    let linked = false;
    if (segment.startsWith("^^")) {
      plural = true;
      linked = true;
      segment = segment.slice(2);
    } else if (segment.startsWith("^")) {
      linked = true;
      segment = segment.slice(1);
    }

    let name = segment;
    let args;
    const brace = segment.indexOf("{");
    if (brace !== -1 && segment.endsWith("}")) {
      const token = segment.slice(brace + 1, -1);
      name = segment.slice(0, brace);
      args = variables && typeof variables === "object" ? variables[token] : undefined;
    }
    return { name, args, linked, plural };
  }

  function read(id, path, variables) {
    if (typeof path !== "string") return undefined;
    let value = getRecord(id);
    if (value === null || value === undefined) return undefined;

    const parts = path.replace(/\[(\d+)]/g, ".$1").split(".").filter(Boolean);
    for (const part of parts) {
      if (value === null || value === undefined) return undefined;
      if (part === "*") return value;
      if (/^\d+$/.test(part)) {
        value = value[Number(part)];
        continue;
      }

      const { name, args, linked, plural } = parseSegment(part, variables);
      value = readField(value, name, args);
      if (linked) value = dereference(value, plural);
    }
    return value;
  }

  global.QuietFeedRelay = Object.freeze({ read, getRecord, getSource });
  // Older page scripts may initialize the legacy lookup after our reader.
  // Preserve the alias where possible without breaking locked properties.
  try {
    Object.defineProperty(global, "___sf", {
      configurable: true,
      enumerable: true,
      get: () => read,
      set: () => {},
    });
  } catch {
    // Page hooks can still access QuietFeedRelay.read.
  }
})(globalThis);
