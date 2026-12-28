// Adapted from codex-remote-bridge v0.1.101, MIT, Pavel Voronin and Igor Levochkin.
export const CODEX_DESKTOP_ADAPTER_GLOBAL = `__codexPhoneNativeV1_${process.env.CODEX_PHONE_NAMESPACE || process.pid}`;
export const CODEX_DESKTOP_ADAPTER_PROTOCOL = 1;

const NOTIFICATION_METHODS = [
  "error",
  "thread/name/updated",
  "thread/settings/updated",
  "thread/status/changed",
  "thread/tokenUsage/updated",
  "turn/started",
  "turn/completed",
  "turn/diff/updated",
  "turn/plan/updated",
  "item/started",
  "item/completed",
  "item/agentMessage/delta",
  "item/plan/delta",
  "item/reasoning/delta",
  "item/reasoning/summaryTextDelta",
  "item/commandExecution/outputDelta",
  "item/commandExecution/terminalInteraction",
  "item/fileChange/outputDelta",
  "item/fileChange/patchUpdated",
  "serverRequest/resolved",
] as const;

export function createRendererBootstrapSource(
  bindingName: string,
  namespace = CODEX_DESKTOP_ADAPTER_GLOBAL,
  lifecycle = { familyNamespace: namespace, generation: 0 },
): string {
  const globalNameJson = JSON.stringify(namespace);
  const bindingNameJson = JSON.stringify(bindingName);
  const notificationMethodsJson = JSON.stringify(NOTIFICATION_METHODS);

  return `(async () => {
    const protocol = ${CODEX_DESKTOP_ADAPTER_PROTOCOL};
    const globalName = ${globalNameJson};
    const bindingName = ${bindingNameJson};
    const notificationMethods = ${notificationMethodsJson};
    const lifecycle = ${JSON.stringify(lifecycle)};
    const familyKey = lifecycle.familyNamespace + '_lifecycle';
    const releaseManager = (key) => {
      const value = globalThis[key];
      if (value && value.__codexPhoneOwned && typeof value.dispose === 'function') value.dispose();
      delete globalThis[key];
    };
    const previousLifecycle = globalThis[familyKey];
    if ((lifecycle.generation > 0 && globalThis[globalName + '_cancelled']) || (previousLifecycle && previousLifecycle.generation > lifecycle.generation)) {
      releaseManager(globalName + '_manager');
      throw new Error('Native adapter lifecycle was cancelled.');
    }
    if (lifecycle.generation === 0) delete globalThis[globalName + '_cancelled'];
    if (previousLifecycle && previousLifecycle.namespace !== globalName) {
      const oldAdapter = globalThis[previousLifecycle.namespace];
      if (oldAdapter && typeof oldAdapter.dispose === 'function') oldAdapter.dispose();
      releaseManager(previousLifecycle.namespace + '_manager');
    }
    globalThis[familyKey] = { generation: lifecycle.generation, namespace: globalName };
    const manager = globalThis[globalName + '_manager'];
    if (!manager || manager.disposed || manager.getHostId() !== 'local') throw new Error('Compatible native Desktop manager required.');

    const previous = globalThis[globalName];
    if (previous && typeof previous.dispose === 'function') previous.dispose();

    let sequence = 0;
    let disposed = false;
    const disposers = [];
    const pendingServerRequests = new Map();
    const requestIds = new Map();
    const inputMethod = 'item/tool/requestUserInput';
    let nextId = Number.MAX_SAFE_INTEGER;
    let lastReceived = 0;
    const emit = (kind, payload) => {
      if (disposed) return;
      const binding = globalThis[bindingName];
      if (typeof binding !== 'function') return;
      try {
        binding(JSON.stringify({ protocol, kind, sequence: ++sequence, payload }));
      } catch {}
    };
    const addDisposer = (value) => {
      if (typeof value === 'function') disposers.push(value);
    };
    const readRequestId = (value) => {
      const id = value?.id ?? value?.requestId ?? value?.request_id;
      if (typeof id === 'string' && id.length) return id;
      return Number.isSafeInteger(id) && id >= 0 ? id : null;
    };
    const supportedMethods = new Set([
      'item/commandExecution/requestApproval',
      'item/fileChange/requestApproval',
      'item/permissions/requestApproval',
      inputMethod
    ]);
    const resolveRequest = (entry, mode) => {
      const { id, conversationId, method } = entry.pending;
      if (pendingServerRequests.get(id) !== entry) return;
      requestIds.delete(entry.key);
      pendingServerRequests.delete(id);
      emit('notification', {
        method: 'server/request/resolved',
        params: { id, conversationId, method, mode, resolvedAtIso: new Date().toISOString() }
      });
    };
    // The web protocol requires non-negative integers. Desktop request ids
    // can also be strings, or the same integer in two different threads.
    const capture = (conversationId, request) => {
      const rawId = readRequestId(request);
      const method = request?.method;
      if (rawId === null || !supportedMethods.has(method)) return;
      const params = request.params ?? { threadId: conversationId };
      if (params.threadId && params.threadId !== conversationId) return;
      const key = JSON.stringify([conversationId, rawId]);
      const previous = pendingServerRequests.get(requestIds.get(key));
      const fingerprint = JSON.stringify([method, params]);
      if (previous?.fingerprint === fingerprint) return;
      if (previous) resolveRequest(previous, 'desktop');
      let id = rawId;
      if (!Number.isSafeInteger(id) || pendingServerRequests.has(id)) {
        while (pendingServerRequests.has(nextId)) nextId--;
        id = nextId--;
      }
      lastReceived = Math.max(Date.now(), lastReceived + 1);
      const pending = { id, method, conversationId, params, receivedAtIso: new Date(lastReceived).toISOString() };
      requestIds.set(key, id);
      pendingServerRequests.set(id, { rawId, key, pending, fingerprint, responding: false });
      emit('notification', { method: 'server/request', params: pending });
    };
    const reconcile = (conversationId, state) => {
      if (typeof conversationId !== 'string' || !conversationId || !Array.isArray(state?.requests)) return;
      const requests = new Map();
      for (const request of state.requests) {
        const rawId = readRequestId(request);
        if (rawId === null) continue;
        // Two different entries sharing a raw id in one thread are ambiguous.
        requests.set(rawId, requests.has(rawId) ? null : request);
      }
      for (const entry of pendingServerRequests.values()) {
        if (entry.pending.conversationId !== conversationId) continue;
        const request = requests.get(entry.rawId);
        if (!supportedMethods.has(request?.method) ||
            (request.params?.threadId && request.params.threadId !== conversationId)) {
          resolveRequest(entry, 'desktop');
        }
      }
      for (const request of requests.values()) if (request) capture(conversationId, request);
    };
    const refresh = ({ conversationId }) => {
      let state;
      try { state = manager.getConversation(conversationId); } catch { return; }
      reconcile(conversationId, state);
    };
    addDisposer(manager.addApprovalRequestListener(refresh));
    if (typeof manager.addUserInputRequestListener === 'function')
      addDisposer(manager.addUserInputRequestListener(refresh));
    if (typeof manager.getRecentConversations === 'function') {
      let summaries = [];
      try { summaries = manager.getRecentConversations() ?? []; } catch {}
      for (const summary of summaries) refresh({ conversationId: summary?.id });
    }
    const isMissingRolloutError = (error) => {
      let current = error;
      for (let depth = 0; current && depth < 4; depth += 1) {
        const text = current instanceof Error ? current.message : String(current);
        if (text.toLowerCase().includes('no rollout found for thread id')) return true;
        current = current && typeof current === 'object' ? current.cause : null;
      }
      return false;
    };
    const verifyThread = (threadId, result) => {
      const thread = result?.thread;
      if (thread?.id !== undefined && thread.id !== threadId) throw new Error('thread_id_mismatch');
      return thread;
    };
    const threadMethodsWithTurns = new Set([
      'thread/read',
      'thread/resume',
      'thread/fork',
      'thread/rollback'
    ]);
    const trimThreadResult = (method, result) => {
      if (!threadMethodsWithTurns.has(method) || !result || typeof result !== 'object') return result;
      const thread = result.thread;
      const turns = thread && Array.isArray(thread.turns) ? thread.turns : null;
      if (!turns || turns.length <= 10) return result;
      const start = turns.length - 10;
      const previousStart = Number.isFinite(result.threadTurnStartIndex)
        ? Math.max(0, Math.floor(result.threadTurnStartIndex))
        : 0;
      return {
        ...result,
        threadTurnStartIndex: previousStart + start,
        thread: { ...thread, turns: turns.slice(start) }
      };
    };

    addDisposer(manager.addNotificationCallback(notificationMethods, (event) => {
      if (event && event.method === 'serverRequest/resolved') {
        const rawId = readRequestId(event.params);
        const thread = event.params?.threadId ?? event.params?.conversationId;
        const matches = [...pendingServerRequests.values()].filter(
          (entry) => entry.rawId === rawId && (!thread || entry.pending.conversationId === thread)
        );
        if (matches.length === 1) resolveRequest(matches[0], 'desktop');
      }
      emit('notification', event);
    }));
    addDisposer(manager.addTurnCompletedListener((event) => {
      emit('turnCompleted', event);
    }));
    addDisposer(manager.addStreamRoleStateCallback((threadId, state) => {
      emit('streamRole', { threadId, state });
    }));
    if (typeof manager.addConversationStateCallback === 'function') {
      addDisposer(manager.addConversationStateCallback((threadId, state) => {
        reconcile(threadId, state);
        emit('conversationState', {
          threadId,
          active: typeof manager.isConversationStreaming === 'function'
            ? manager.isConversationStreaming(threadId)
            : null,
          runtimeStatus: state && state.threadRuntimeStatus ? state.threadRuntimeStatus : null,
          updatedAt: state && typeof state.updatedAt === 'number' ? state.updatedAt : null
        });
      }));
    }

    const adapter = {
      protocol,
      manager,
      async startTurn(params) {
        if (!params || typeof params !== 'object') throw new Error('turn/start params are required.');
        const threadId = typeof params.threadId === 'string' ? params.threadId.trim() : '';
        if (!threadId) throw new Error('turn/start requires threadId.');
        // The renderer cache can outlive the local app-server process. Resume
        // unconditionally so turn/start always targets a live Desktop thread.
        try {
          const resumed = await manager.sendRequest('thread/resume', { threadId }, { priority: 'critical' });
          if (verifyThread(threadId, resumed)?.canAcceptDirectInput === false) throw new Error('thread_input_disabled');
        } catch (error) {
          if (!isMissingRolloutError(error)) throw error;
        }
        return manager.sendRequest('turn/start', { ...params, threadId }, { priority: 'critical' });
      },
      async interruptTurn(params) {
        if (!params || typeof params !== 'object') throw new Error('turn/interrupt params are required.');
        const threadId = typeof params.threadId === 'string' ? params.threadId.trim() : '';
        const turnId = typeof params.turnId === 'string' ? params.turnId.trim() : '';
        if (!threadId || !turnId) throw new Error('turn/interrupt requires threadId and turnId.');
        await manager.sendRequest('turn/interrupt', { threadId, turnId }, { priority: 'critical' });
      },
      async rpc(method, params) {
        if (typeof method !== 'string' || !/^[A-Za-z0-9._/-]{1,160}$/.test(method)) {
          throw new Error('Desktop RPC method is invalid.');
        }
        if (method === 'codex-web/local/server-requests/pending') {
          return Array.from(pendingServerRequests.values(), (entry) => entry.pending);
        }
        if (method === 'codex-web/local/server-requests/respond') {
          const id = readRequestId(params);
          const entry = pendingServerRequests.get(id);
          const pending = entry?.pending;
          if (!pending || entry.responding ||
              (params.threadId !== undefined && params.threadId !== pending.conversationId) ||
              (params.expectedMethod !== undefined && params.expectedMethod !== pending.method) ||
              (params.expectedReceivedAtIso !== undefined && params.expectedReceivedAtIso !== pending.receivedAtIso))
            throw new Error('request_stale');
          const electronBridge = globalThis.electronBridge;
          const nativeReply = typeof manager.replyToServerRequest === 'function';
          const legacyInput = pending.method === inputMethod && typeof manager.replyWithUserInputResponse === 'function';
          if (!nativeReply && !legacyInput && (pending.method === inputMethod || !electronBridge || typeof electronBridge.sendMessageFromView !== 'function')) {
            throw new Error('Codex Desktop response bridge is unavailable.');
          }
          const hasError = Boolean(params && typeof params === 'object' && params.error);
          const result = params && typeof params === 'object' ? params.result : null;
          let responseMessage = null;
          if (pending.method === 'item/commandExecution/requestApproval') {
            const decision = hasError ? 'decline' : (result && typeof result.decision === 'string' ? result.decision : '');
            if (!decision) throw new Error('Command approval response requires a decision.');
            responseMessage = {
              type: 'reply-with-command-execution-approval-decision',
              conversationId: pending.conversationId,
              requestId: entry.rawId,
              decision
            };
          } else if (pending.method === 'item/fileChange/requestApproval') {
            const decision = hasError ? 'decline' : (result && typeof result.decision === 'string' ? result.decision : '');
            if (!decision) throw new Error('File-change approval response requires a decision.');
            responseMessage = {
              type: 'reply-with-file-change-approval-decision',
              conversationId: pending.conversationId,
              requestId: entry.rawId,
              decision
            };
          } else if (pending.method === 'item/permissions/requestApproval') {
            const response = hasError ? { permissions: {}, scope: 'turn' } : result;
            if (!response || typeof response !== 'object') {
              throw new Error('Permission approval response is invalid.');
            }
            responseMessage = {
              type: 'reply-with-permissions-request-approval-response',
              conversationId: pending.conversationId,
              requestId: entry.rawId,
              response
            };
          } else if (pending.method === inputMethod) {
            const questions = pending.params.questions;
            const answers = result?.answers;
            if (hasError || !Array.isArray(questions) || !questions.length ||
                !answers || typeof answers !== 'object' || Array.isArray(answers) ||
                Object.keys(answers).length !== questions.length ||
                new Set(questions.map((q) => q.id)).size !== questions.length ||
                questions.some(({ id }) => {
                  const values = answers[id]?.answers;
                  return !Object.hasOwn(answers, id) || !Array.isArray(values) || values.length !== 1 ||
                    typeof values[0] !== 'string' || !values[0].trim();
                })) throw new Error('Desktop question response is invalid.');
            responseMessage = {
              conversationId: pending.conversationId,
              requestId: entry.rawId,
              response: { answers }
            };
          } else {
            throw new Error('Desktop server request method is not supported: ' + pending.method + '.');
          }
          entry.responding = true;
          try {
            if (nativeReply) await manager.replyToServerRequest({ ...pending, id: entry.rawId }, responseMessage);
            else if (legacyInput) await manager.replyWithUserInputResponse(pending.conversationId, entry.rawId, responseMessage.response);
            else await electronBridge.sendMessageFromView(responseMessage);
            resolveRequest(entry, 'web');
          } catch (error) {
            if (error?.message === 'request_stale') resolveRequest(entry, 'desktop');
            else refresh(pending);
            throw error;
          } finally {
            entry.responding = false;
          }
          return {};
        }
        let requestParams = params ?? null;
        if (method === 'thread/read' && params && params.codexPhoneFullHistory) {
          const { codexPhoneFullHistory, ...rest } = params;
          requestParams = rest;
        }
        const result = await manager.sendRequest(method, requestParams, { priority: 'critical' });
        if ((method === 'thread/read' || method === 'thread/resume') && params?.threadId !== undefined)
          verifyThread(params.threadId, result);
        if (method === 'thread/read' && params && params.includeTurns !== false && result && result.thread && typeof manager.getCompleteConversationTurns === 'function') {
          const turns = await manager.getCompleteConversationTurns(params.threadId);
          if (Array.isArray(turns)) result.thread.turns = turns;
        }
        return params && params.codexPhoneFullHistory ? result : trimThreadResult(method, result);
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        for (const dispose of disposers.splice(0)) {
          try { dispose(); } catch {}
        }
        if (manager.__codexPhoneOwned && typeof manager.dispose === 'function') manager.dispose();
        if (globalThis[globalName] === adapter) delete globalThis[globalName];
      }
    };
    globalThis[globalName] = adapter;
    return {
      protocol,
      hostId: manager.getHostId(),
      capabilities: ['rpc', 'turn/start', 'turn/interrupt', 'events', 'server-requests'],
      rendererUrl: globalThis.location && globalThis.location.href
        ? globalThis.location.href
        : 'app://-/index.html'
    };
  })()`;
}

export function createRendererCommandSource(
  command: "rpc" | "startTurn" | "interruptTurn",
  params: Record<string, unknown>,
  namespace = CODEX_DESKTOP_ADAPTER_GLOBAL,
): string {
  return `(async () => {
    const adapter = globalThis[${JSON.stringify(namespace)}];
    if (!adapter || adapter.protocol !== ${CODEX_DESKTOP_ADAPTER_PROTOCOL}) {
      throw new Error('Codex Desktop CDP adapter is not installed.');
    }
    ${
      command === "rpc"
        ? `return adapter.rpc(${JSON.stringify(params.method)}, JSON.parse(${JSON.stringify(JSON.stringify(params.params ?? null))}));`
        : `return adapter[${JSON.stringify(command)}](${JSON.stringify(params)});`
    }
  })()`;
}

export function createRendererDisposeSource(
  namespace = CODEX_DESKTOP_ADAPTER_GLOBAL,
  lifecycle = { familyNamespace: namespace, generation: 0 },
): string {
  return `(() => {
    const namespace = ${JSON.stringify(namespace)};
    const lifecycle = ${JSON.stringify(lifecycle)};
    const familyKey = lifecycle.familyNamespace + '_lifecycle';
    const previous = globalThis[familyKey];
    if (!previous || previous.generation <= lifecycle.generation) globalThis[familyKey] = { generation: lifecycle.generation, namespace };
    globalThis[namespace + '_cancelled'] = true;
    const adapter = globalThis[namespace];
    if (adapter && typeof adapter.dispose === 'function') adapter.dispose();
    const manager = globalThis[namespace + '_manager'];
    if (manager && manager.__codexPhoneOwned && typeof manager.dispose === 'function') manager.dispose();
    delete globalThis[namespace + '_manager'];
    return true;
  })()`;
}
