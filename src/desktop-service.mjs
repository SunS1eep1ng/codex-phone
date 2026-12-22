// Adapter for the Desktop-owned manager service. Only already-loaded application
// modules are considered; this never constructs a manager or another harness.
export async function discoverServiceModules(client) {
  const urls = new Set();
  const entries = new Set();
  const receive = (event) => {
    if (event.method !== "Debugger.scriptParsed") return;
    const url = event.params?.url || "";
    if (/^app:\/\/-\/assets\/app-shared-[a-z0-9_-]+\.js$/i.test(url))
      urls.add(url);
    else if (/^app:\/\/-\/assets\/\d{1,10}\.[a-f0-9]{8,64}\.js$/i.test(url))
      entries.add(url);
  };
  const remove = client.onEvent
    ? client.onEvent(receive)
    : (client.on("event", receive), () => client.off("event", receive));
  try {
    await client.call("Debugger.enable");
    return [...urls].slice(0, 8).concat([...entries].slice(-64).reverse());
  } finally {
    remove();
    await client.call("Debugger.disable").catch(() => {});
  }
}

// This function is also serialized into the renderer. Keep all browser-side
// helpers inside it and make the module loader injectable for isolated tests.
export async function installServiceManager(
  { moduleUrls, managerKey, timeoutMs = 8000, familyNamespace, generation = 0 },
  loadModule = (url) => import(url),
) {
  let service;
  for (const url of moduleUrls) {
    // Newer Desktop builds publish the existing service registry through
    // an ES module entry's webpack cache. Only consider already parsed,
    // top-level module scripts. Never call the loader or execute factories.
    if (/^app:\/\/-\/assets\/\d{1,10}\.[a-f0-9]{8,64}\.js$/i.test(url)) {
      const loaded = Array.from(globalThis.document?.scripts || []).some(
        (script) => script.type === "module" && script.src === url,
      );
      if (!loaded) continue;
      const runtime = (await loadModule(url)).__webpack_require__;
      if (typeof runtime !== "function" || !runtime.c) continue;
      for (const entry of Object.values(runtime.c)) {
        const value = entry?.exports;
        if (!value || !Object.hasOwn(value, "appServices")) continue;
        const registry = value.appServices?.appServerManagers;
        if (
          typeof registry?.dup !== "function" ||
          typeof registry.subscribe !== "function"
        )
          continue;
        service = registry.dup();
        break;
      }
      if (service) break;
      continue;
    }
    if (!/^app:\/\/-\/assets\/app-shared-[a-z0-9_-]+\.js$/i.test(url)) continue;
    const module = await loadModule(url);
    for (const value of Object.values(module)) {
      if (!value || typeof value !== "object") continue;
      const candidate = value.appServerManagers;
      if (candidate && typeof candidate.dup === "function") {
        service = candidate.dup();
        break;
      }
    }
    if (service) break;
  }
  if (!service) return { kind: "unavailable" };

  const subscriptions = new Set();
  const conversations = new Map();
  const asyncQuestions = new Map();
  const inputMethod = "item/tool/requestUserInput";
  const notifications = new Set();
  const approvalListeners = new Set();
  const stateListeners = new Set();
  const waiting = new Set();
  let remote,
    disposed = false,
    failure,
    readyTimer,
    recentTimer;
  const release = (value) => {
    try {
      value?.[Symbol.dispose]?.();
    } catch {}
  };
  const check = () => {
    if (disposed)
      throw Error(
        "Compatible native Desktop manager required: " +
          (failure || "service closed"),
      );
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(readyTimer);
    clearTimeout(recentTimer);
    for (const reject of waiting)
      reject(Error("Desktop manager service closed"));
    waiting.clear();
    for (const slot of [...subscriptions]) slot.stop();
    release(remote);
    release(service);
    conversations.clear();
    asyncQuestions.clear();
    notifications.clear();
    approvalListeners.clear();
    stateListeners.clear();
  };
  const broken = (error) => {
    failure = error?.message || "Desktop manager service disconnected";
    dispose();
  };
  const track = (promise, optional = false) => {
    const slot = {
      active: true,
      promise,
      lease: null,
      stop() {
        if (!slot.active) return;
        slot.active = false;
        subscriptions.delete(slot);
        release(slot.lease);
        release(promise);
      },
    };
    subscriptions.add(slot);
    const onBroken = optional ? () => slot.stop() : broken;
    promise.onRpcBroken?.(onBroken);
    const ready = Promise.resolve(promise).then(
      (lease) => {
        if (!slot.active || disposed) release(lease);
        else {
          slot.lease = lease;
          lease.onRpcBroken?.(onBroken);
        }
      },
      (error) => {
        if (slot.active) onBroken(error);
        throw error;
      },
    );
    // Some callers only need the disposer, but rejection must still be observed.
    ready.catch(() => {});
    return { stop: () => slot.stop(), ready };
  };
  const subscribe = (request, optional = false) => {
    check();
    const listener = request.listener;
    return track(
      remote.subscribe({
        ...request,
        key: { hostId: "local", ...request.key },
        listener: (...args) => {
          if (!disposed) listener(...args);
        },
      }),
      optional,
    );
  };
  const getConversation = (id) => {
    const row = conversations.get(id);
    if (!row) return null;
    const extra = asyncQuestions.get(id)?.request;
    if (!extra) return row;
    return { ...row, requests: [...(row.requests ?? []), extra] };
  };
  const publish = (id) => {
    const value = getConversation(id) ?? { requests: [] };
    for (const listener of stateListeners) listener(id, value);
  };
  // A desktop reply can land between the compact list update and getTurn.
  // Ignore pending/failed steering messages until Desktop accepts them.
  const alreadyAnswered = (item, ids) => {
    const accepted =
      item?.type === "steeringUserMessage" &&
      (item.status === "accepted" || item.steerAcknowledged === true);
    const content =
      item?.type === "userMessage"
        ? item.content
        : accepted
          ? item.input
          : null;
    if (!Array.isArray(content)) return false;
    const text = content
      .filter((e) => e?.type === "text")
      .map((e) => e.text)
      .join("\n")
      .trim();
    const start = "<send_user_message_question_reply>",
      end = "</send_user_message_question_reply>";
    if (!text.startsWith(start) || !text.endsWith(end)) return false;
    try {
      const data = JSON.parse(text.slice(start.length, -end.length));
      return [data].flat().some((reply) => ids.has(reply?.questionItemId));
    } catch {
      return false;
    }
  };
  // Only Desktop's current unanswered index is authoritative. A turn can
  // contain old questions, answers already accepted as steering, or both.
  const readAsyncRequest = (id, state, turn) => {
    if (
      turn?.turnId !== state.turnId ||
      !["inProgress", "completed"].includes(turn.status) ||
      !Array.isArray(turn.items)
    )
      return null;
    const questions = [];
    const ids = new Set(state.questionIds);
    for (const item of turn.items) {
      if (alreadyAnswered(item, ids)) return null;
      if (item?.type !== "agentMessage" || !Array.isArray(item.questions))
        continue;
      for (const [index, question] of item.questions.entries()) {
        const key = JSON.stringify([
          "request_user_input_async",
          item.id,
          index,
        ]);
        if (!ids.has(key) || state.sent.has(key)) continue;
        const text = question?.question ?? question?.title;
        if (typeof text !== "string" || !text.trim()) return null;
        const options = Array.isArray(question.options)
          ? question.options.map((option) =>
              typeof option === "string"
                ? { label: option, description: "" }
                : option,
            )
          : [];
        questions.push({
          id: key,
          question: text,
          header: question.header ?? "",
          isOther: question.isOther ?? true,
          isSecret: question.isSecret === true,
          options,
        });
      }
    }
    if (
      !questions.length ||
      questions.length !== [...ids].filter((key) => !state.sent.has(key)).length
    )
      return null;
    return {
      id: "async:" + state.turnId,
      method: inputMethod,
      params: { threadId: id, turnId: state.turnId, async: true, questions },
    };
  };
  const hydrate = async (id, state) => {
    state.loading = true;
    try {
      const turn = await remote.getTurn(id, state.entityKey);
      if (disposed || asyncQuestions.get(id) !== state) return;
      state.request = readAsyncRequest(id, state, turn);
      if (state.request) publish(id);
    } catch {
      // Leave the rest of the native connection usable. The next snapshot
      // will retry the read, never a submission.
    } finally {
      state.loading = false;
    }
  };
  const store = (id, value) => {
    if (disposed || !id || !value) return;
    conversations.set(id, value);
    if (Object.hasOwn(value, "unansweredAsyncQuestions")) {
      const current = asyncQuestions.get(id);
      const index = value.unansweredAsyncQuestions;
      if (
        !index?.entityKey ||
        !index.turnId ||
        !["inProgress", "completed"].includes(index.status) ||
        !Array.isArray(index.questionIds) ||
        !index.questionIds.length
      ) {
        asyncQuestions.delete(id);
      } else if (
        current?.turnId !== index.turnId ||
        current.entityKey !== index.entityKey ||
        JSON.stringify(current.questionIds) !==
          JSON.stringify(index.questionIds)
      ) {
        const state = {
          ...index,
          sent: current?.turnId === index.turnId ? current.sent : new Set(),
        };
        asyncQuestions.set(id, state);
        void hydrate(id, state);
      } else if (
        !current.loading &&
        !current.request &&
        index.questionIds.some((key) => !current.sent.has(key))
      ) {
        void hydrate(id, current);
      }
    }
    publish(id);
  };
  const notify = (event) => {
    for (const entry of notifications)
      if (entry.methods.includes(event.method)) entry.listener(event);
  };

  try {
    const ready = new Promise((resolve, reject) => {
      waiting.add(reject);
      readyTimer = setTimeout(
        () => reject(Error("Desktop manager service timed out")),
        timeoutMs,
      );
      const subscription = track(
        service.subscribe("local", (state) => {
          if (disposed) return;
          if (state.status !== "ready") {
            if (remote)
              broken(Error("Desktop manager service is " + state.status));
            return;
          }
          if (remote) {
            broken(Error("Desktop manager service was replaced"));
            return;
          }
          remote = state.manager.dup();
          remote.onRpcBroken?.(broken);
          resolve();
        }),
      );
      subscription.ready.catch(reject);
    });
    await ready;
    waiting.clear();
    clearTimeout(readyTimer);
    check();

    // Desktop publishes its loaded conversations and pending requests here.
    // This compact snapshot also seeds approvals that predate our connection.
    const initial = new Promise((resolve, reject) => {
      waiting.add(reject);
      recentTimer = setTimeout(
        () => reject(Error("Desktop recent conversation snapshot timed out")),
        timeoutMs,
      );
      const subscription = subscribe({
        type: "host",
        field: "recentThreads",
        listener: (snapshot) => {
          // Legacy arrays replace the full list. Newer desktops can send
          // changed rows only, with ids supplied when membership/order changes.
          const full = Array.isArray(snapshot);
          const entries = full ? snapshot : snapshot?.rows;
          if (!Array.isArray(entries) || disposed) return;
          const ids = full ? [] : snapshot.ids;
          if (
            ids != null &&
            (!Array.isArray(ids) || ids.some((id) => typeof id !== "string"))
          )
            return;
          for (const value of entries) {
            const id = value?.summary?.conversationId;
            if (typeof id !== "string") continue;
            if (full) ids.push(id);
            store(id, { ...value, id });
          }
          if (ids) {
            const removed = new Set(conversations.keys());
            for (const id of ids) removed.delete(id);
            const ordered = ids.map((id) => [id, conversations.get(id)]);
            conversations.clear();
            for (const [id, value] of ordered)
              if (value) conversations.set(id, value);
            for (const id of removed) {
              asyncQuestions.delete(id);
              publish(id);
            }
          }
          resolve();
        },
      });
      subscription.ready.catch(reject);
    });
    await initial;
    waiting.clear();
    clearTimeout(recentTimer);
    check();

    // Drop outstanding full reads if a resolution overtakes their response.
    // This also covers a resolution arriving before the first snapshot.
    const incoming = new Set();
    const cancelReads = (params) => {
      const id = params?.conversationId ?? params?.threadId;
      for (const read of incoming)
        if (!id || read.conversationId === id) incoming.delete(read);
    };
    const readIncoming = async (event) => {
      const id = event.conversationId;
      const before = conversations.get(id);
      incoming.add(event);
      try {
        const value = await remote.getConversation(id);
        if (
          disposed ||
          !incoming.has(event) ||
          before !== conversations.get(id)
        )
          return;
        if (Array.isArray(value?.requests))
          store(id, { ...before, id, requests: value.requests });
        if (
          event.kind &&
          value?.requests?.some((r) => r.id === event.requestId)
        )
          for (const listener of approvalListeners) listener(event);
      } catch (error) {
        if (event.kind && incoming.has(event)) broken(error);
      } finally {
        incoming.delete(event);
      }
    };
    const approvals = subscribe({
      type: "event",
      event: "approval-request",
      listener: readIncoming,
    });
    // Some older managers publish only recentThreads snapshots.
    try {
      subscribe(
        {
          type: "event",
          event: "user-input-request",
          listener: readIncoming,
        },
        true,
      );
    } catch {}
    const resolved = subscribe({
      type: "event",
      event: "approval-resolved",
      listener: (event) => {
        cancelReads(event);
        const id = event.requestId ?? event.id;
        const matches = [...conversations].filter(
          ([key, value]) =>
            (!event.conversationId || event.conversationId === key) &&
            value.requests?.some((request) => request.id === id),
        );
        if (matches.length !== 1) return;
        const [conversationId, value] = matches[0];
        conversations.set(conversationId, {
          ...value,
          requests: value.requests.filter((request) => request.id !== id),
        });
        notify({
          method: "serverRequest/resolved",
          params: { requestId: id, conversationId },
        });
      },
    });
    await Promise.all([approvals.ready, resolved.ready]);
    check();

    const sameRequest = (a, b) =>
      a?.id === b.id &&
      a.method === b.method &&
      JSON.stringify(a.params) === JSON.stringify(b.params);
    const replyAsync = async (pending, response) => {
      const id = pending.conversationId;
      const state = asyncQuestions.get(id);
      if (!sameRequest(state?.request, pending)) throw Error("request_stale");
      const [turn, latest] = await Promise.all([
        remote.getTurn(id, state.entityKey),
        remote.getLatestTurnId(id),
      ]);
      check();
      if (
        asyncQuestions.get(id) !== state ||
        latest !== state.turnId ||
        !sameRequest(readAsyncRequest(id, state, turn), pending)
      ) {
        if (asyncQuestions.get(id) === state) {
          asyncQuestions.delete(id);
          publish(id);
        }
        throw Error("request_stale");
      }
      const replies = pending.params.questions.map(({ id: key, question }) => ({
        questionItemId: key,
        question,
        answer: response.answers[key].answers[0],
      }));
      const json = JSON.stringify(replies).replace(
        /[<>&]/g,
        (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
      );
      // One native follow-up for the entire form. The Desktop coordinator
      // decides whether to steer a running turn or continue a completed one.
      await remote.sendFollowUpMessage(id, {
        prompt:
          "<send_user_message_question_reply>\n" +
          json +
          "\n</send_user_message_question_reply>",
        turnTrigger: "send_user_message_async_question",
        serializeDelivery: true,
      });
      for (const reply of replies) state.sent.add(reply.questionItemId);
      const current = asyncQuestions.get(id);
      if (current?.sent === state.sent) {
        current.request = null;
        if (current !== state && !current.loading) void hydrate(id, current);
      }
    };
    const reply = async (pending, message) => {
      check();
      const id = pending.id,
        threadId = pending.conversationId;
      if (
        !(Number.isSafeInteger(id) || typeof id === "string") ||
        !threadId ||
        message.requestId !== id ||
        message.conversationId !== threadId
      )
        throw Error("Desktop request identity mismatch");
      if (pending.method === inputMethod && pending.params?.async === true)
        return replyAsync(pending, message.response);
      if (pending.method === inputMethod) {
        const current = await remote.getConversation(threadId);
        check();
        if (
          !current?.requests?.some((entry) => sameRequest(entry, pending)) ||
          !conversations
            .get(threadId)
            ?.requests?.some((entry) => sameRequest(entry, pending))
        ) {
          throw Error("request_stale");
        }
      }
      const methods = {
        [inputMethod]: ["replyWithUserInputResponse", message.response],
        "item/commandExecution/requestApproval": [
          "replyWithCommandExecutionApprovalDecision",
          message.decision,
        ],
        "item/fileChange/requestApproval": [
          "replyWithFileChangeApprovalDecision",
          message.decision,
        ],
        "item/permissions/requestApproval": [
          "replyWithPermissionsRequestApprovalResponse",
          message.response,
        ],
      };
      const entry = methods[pending.method];
      if (!entry || entry[1] == null)
        throw Error("Unsupported Desktop approval response");
      await remote[entry[0]](threadId, id, entry[1]);
      const value = conversations.get(threadId);
      if (value && Array.isArray(value.requests))
        conversations.set(threadId, {
          ...value,
          requests: value.requests.filter(
            (request) => !sameRequest(request, pending),
          ),
        });
    };
    const facade = {
      __codexPhoneOwned: true,
      get disposed() {
        return disposed;
      },
      getHostId: () => "local",
      getConversation,
      getRecentConversations: () =>
        [...conversations.keys()].map((id) => ({ id })),
      isConversationStreaming: (id) =>
        conversations.get(id)?.isResponseInProgress ?? false,
      async sendRequest(method, params, options) {
        check();
        return remote.sendRequest(method, params, options);
      },
      addApprovalRequestListener(listener) {
        approvalListeners.add(listener);
        return () => approvalListeners.delete(listener);
      },
      addNotificationCallback(methods, listener) {
        const entry = { methods, listener };
        notifications.add(entry);
        const subscription = subscribe({
          type: "notification",
          methods,
          listener(event) {
            if (event?.method === "serverRequest/resolved")
              cancelReads(event.params);
            listener(event);
          },
        });
        return () => {
          notifications.delete(entry);
          subscription.stop();
        };
      },
      addTurnCompletedListener(listener) {
        return subscribe({
          type: "event",
          event: "turn-completed",
          listener: (value) => listener(value.event ?? value),
        }).stop;
      },
      addStreamRoleStateCallback(listener) {
        return subscribe({
          type: "event",
          event: "stream-role-changed",
          listener: (event) =>
            listener(event.conversationId, { role: event.role }),
        }).stop;
      },
      addConversationStateCallback(listener) {
        stateListeners.add(listener);
        return () => stateListeners.delete(listener);
      },
      replyToServerRequest: reply,
      // Used by the legacy companion integration; look up a known request rather
      // than accepting a caller-provided method or thread identity.
      async respondToRequest(params) {
        const matches = [];
        for (const [conversationId, value] of conversations)
          for (const request of value.requests || [])
            if (request.id === params.id)
              matches.push({ ...request, conversationId });
        if (matches.length !== 1)
          throw Error("No unique pending Desktop approval found");
        const pending = matches[0];
        const decision = params.error ? "decline" : params.result?.decision;
        const response = params.error
          ? { permissions: {}, scope: "turn" }
          : params.result;
        if (
          pending.method !== "item/permissions/requestApproval" &&
          (typeof decision !== "string" || !decision)
        )
          throw Error("Desktop approval decision required");
        await reply(pending, {
          requestId: pending.id,
          conversationId: pending.conversationId,
          decision,
          response,
        });
        return {};
      },
      dispose,
    };
    const old = globalThis[managerKey];
    const namespace = managerKey.endsWith("_manager")
      ? managerKey.slice(0, -8)
      : managerKey;
    if (
      generation > 0 &&
      (globalThis[namespace + "_cancelled"] ||
        globalThis[familyNamespace + "_lifecycle"]?.generation > generation)
    )
      throw Error("Native adapter lifecycle was cancelled");
    if (old?.__codexPhoneOwned) old.dispose();
    globalThis[managerKey] = facade;
    return { kind: "desktop-service-rpc", hostId: "local" };
  } catch (error) {
    dispose();
    throw error;
  }
}

export const createServiceManagerSource = (options) =>
  `(${installServiceManager.toString()})(${JSON.stringify(options)})`;
