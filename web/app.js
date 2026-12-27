import {html, render, useEffect, useRef, useState} from "./maya/preact.js";
import {onCodeClick, streamingMarkdown} from "./maya/md.js";
import {extractDelta, readEventStream} from "./protocol.js";
import {counterRates, mergeRates, profileRates, requestRates} from "./rates.js";
import {deriveTelemetry, formatExactBytes, formatMemory, gpuVram, vramParts} from "./telemetry.js";

const $ = (id) => document.getElementById(id);
const STORAGE_KEY = "hix2-ui.v1";
const defaultState = () => ({
  chats: [],
  activeChat: null,
  model: "",
  endpoint: "http://127.0.0.1:8127/v1",
  apiKey: "",
});

function loadState() {
  try {
    return {...defaultState(), ...JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}")};
  } catch {
    return defaultState();
  }
}

function Message({message}) {
  const content = message.role === "user"
    ? html`<div class="message-content">${message.text}</div>`
    : html`<div class="message-content" dangerouslySetInnerHTML=${{__html: streamingMarkdown(message)}}></div>`;
  return html`
    <article class=${`message ${message.role === "assistant" ? "message-assistant" : ""} ${message.error ? "message-error" : ""} ${message.streaming ? "is-streaming" : ""}`}>
      <div class="message-role">${message.role === "user" ? "You" : "hix2"}</div>
      ${content}
    </article>`;
}

function ModelPicker({state, dispatch}) {
  return html`<label class="model-picker"><span class="sr-only">Model</span>
    <select id="model-select" aria-label="Model" value=${state.model} onChange=${(event) => dispatch({type: "model", value: event.currentTarget.value})}>
      ${state.models.length ? state.models.map((model) => html`<option value=${model}>${model}</option>`) : html`<option value="">Detecting models…</option>`}
    </select>
  </label>`;
}

function Chat({state, dispatch}) {
  const chat = state.chats.find((item) => item.id === state.activeChat);
  const messages = chat?.messages || [];
  const busy = messages.some((message) => message.streaming);
  useEffect(() => {
    const element = $("messages");
    element.scrollTop = element.scrollHeight;
  }, [chat?.messages.at(-1)?.text?.length, busy]);

  function send(event) {
    event.preventDefault();
    const input = $("prompt");
    const text = input.value.trim();
    if (!text || !state.model || busy) return;
    dispatch({type: "send", text});
    input.value = "";
    input.style.height = "auto";
  }

  function keydown(event) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      $("composer").requestSubmit();
    }
  }

  return html`<section class="chat-panel" aria-label="Conversation">
    <header class="chat-header">
      <div><p class="eyebrow">Active model</p><h1>${state.model || "Waiting for hix2"}</h1></div>
    </header>
    <div id="messages" class="messages" aria-live="polite">
      ${!messages.length ? html`
        <div class="welcome">
          <p class="eyebrow">Local inference</p>
          <h2>What should hix2 examine?</h2>
          <p>Start a conversation. Answers arrive here as hix2 generates them.</p>
          <div class="prompt-suggestions">
            ${["Explain how speculative decoding works in simple terms.", "Write a short Python function that reverses a string.", "Give me three questions to test this model."].map((prompt) => html`<button type="button" data-prompt=${prompt} onClick=${() => { $("prompt").value = prompt; $("prompt").focus(); }}>${prompt}</button>`)}
          </div>
        </div>` : messages.map((message, index) => html`<${Message} key=${index} message=${message}/>`) }
    </div>
    <form id="composer" class="composer" onSubmit=${send}>
      <label for="prompt" class="sr-only">Message</label>
      <textarea id="prompt" rows="1" placeholder="Message hix2…" required onKeyDown=${keydown}></textarea>
      <div class="composer-bottom">
        <span id="composer-hint">Enter to send · Shift+Enter for a new line</span>
        <button id="send-button" class="send-button" type="submit" aria-label="Send message" disabled=${!state.model || busy}>↑</button>
      </div>
    </form></section>`;
}

function Telemetry({telemetry, model}) {
  const values = deriveTelemetry(telemetry, model);
  useEffect(() => {
    for (const [key, value] of Object.entries(values)) {
      const id = key === "monitor-note"
        ? key
        : `metric-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`).replaceAll("_", "-")}`;
      const element = $(id);
      if (element) element.textContent = value;
    }
    const monitorState = $("monitor-state");
    monitorState.textContent = telemetry.online ? "Live" : "Waiting";
    monitorState.classList.toggle("is-live", telemetry.online);
  }, [telemetry, model]);
  return null;
}

function VramGraph({metrics}) {
  const gpus = gpuVram(metrics || {});
  return html`<div class="vram-graph" role="group" aria-label="GPU VRAM allocation">
    <div class="vram-heading"><span>VRAM allocation</span><small>used / total</small></div>
    ${gpus.length ? gpus.map((gpu) => {
      const memory = formatMemory(gpu.used, gpu.total);
      const parts = vramParts(metrics, gpu.id, gpu.used);
      const knownParts = parts.filter((part) => part.bytes !== null);
      return html`<div class="vram-row" key=${gpu.id}>
        <div class="vram-row-header"><span>GPU ${gpu.id}</span><strong>${memory}</strong></div>
        <div class="vram-exact">${formatExactBytes(gpu.used)} used · ${formatExactBytes(gpu.total)} total</div>
        <div class="vram-track" role="img" aria-label=${`GPU ${gpu.id} VRAM: ${memory}`}>
          ${knownParts.length ? knownParts.map((part) => html`<div class="vram-fill vram-${part.key}" style=${`width: ${(part.bytes / Math.max(gpu.total, 1)) * 100}%`}></div>`) : html`<div class="vram-fill" style=${`width: ${gpu.percent ?? 0}%`}></div>`}
        </div>
        <div class="vram-parts">${parts.map((part) => html`<div class="vram-part vram-${part.key}"><span>${part.label}</span><strong>${part.bytes === null ? "Unavailable" : formatExactBytes(part.bytes)}</strong></div>`)}</div>
      </div>`;
    }) : html`<p class="vram-empty">VRAM not exported</p>`}
  </div>`;
}

function EnginePanel({engine, busy, onLoad, onUnload}) {
  const statusLabels = {stopped: "Stopped", starting: "Starting", running: "Running", stopping: "Stopping", error: "Error"};
  return html`<section class="engine-panel" aria-labelledby="engine-heading">
    <div class="engine-heading-row">
      <div><p class="eyebrow">Process control</p><h2 id="engine-heading">Engine</h2></div>
      <span id="engine-status" class=${`engine-status status-${engine.status}`}>${statusLabels[engine.status] || engine.status}</span>
    </div>
    <p id="engine-model" class="engine-model">${engine.model || "No managed model started"}</p>
    <div class="engine-actions">
      ${engine.models.map((model) => html`<button id=${`engine-load-${model.id}`} class="button engine-load" type="button" disabled=${busy || engine.status === "starting" || engine.status === "stopping"} onClick=${() => onLoad(model.id)}>${engine.active === model.id && ["starting", "running"].includes(engine.status) ? "Active" : "Start"} ${model.name}</button>`)}
      <button id="engine-unload" class="button button-quiet" type="button" disabled=${busy || engine.status === "stopped"} onClick=${onUnload}>Stop engine</button>
    </div>
    ${!engine.models.length ? html`<p class="engine-empty">No model JSON configurations were found. Start the UI with --model-config FILE.json or --model-directory DIRECTORY.</p>` : null}
    ${engine.errors.map((item) => html`<p class="engine-error">${item.file}: ${item.error}</p>`)}
    <p id="engine-error" class="engine-error" role="status">${engine.error || ""}</p>
  </section>`;
}

function InferenceMonitor({telemetry}) {
  return html`<aside class="telemetry-panel" aria-label="Inference monitor">
    <div class="panel-heading"><div><p class="eyebrow">Live monitor</p><h2>Inference</h2></div><span id="monitor-state" class="monitor-state">Waiting</span></div>
    <div class="telemetry-grid">
      ${[
        ["active", "Active", "requests running"],
        ["waiting", "Waiting", "requests queued"],
        ["decode", "Decode", "tok/s or steps/s"],
        ["prefill", "Prefill", "tok/s"],
        ["vram", "VRAM total", "all GPUs"],
        ["kv", "KV cache", "used / total blocks"],
        ["experts", "Experts in VRAM", "not exported"],
        ["weights", "Weights", "placement"],
        ["moe", "MoE in VRAM", "offload"],
        ["temperature", "GPU temperature", "hottest sensor"],
      ].map(([key, label, detail]) => html`<div class="metric"><span>${label}</span><strong id=${`metric-${key}`}>—</strong><small id=${`metric-${key}-detail`}>${detail}</small></div>`)}
    </div>
    <${VramGraph} metrics=${telemetry.metrics}/>
    <div class="telemetry-details">
      ${[
        ["tp", "Tensor parallel"], ["steps", "Decode steps"], ["completed", "Completed"],
        ["tokens-step", "Tok / step"], ["gtt", "GTT memory"], ["power", "GPU power"],
        ["kv-vram", "KV in VRAM"], ["moe-ram", "MoE in RAM"], ["moe-disk", "KV on disk"],
      ].map(([key, label]) => html`<div><span>${label}</span><strong id=${`metric-${key}`}>—</strong></div>`)}
    </div>
    <div class="monitor-note"><span class="local-indicator"></span><p id="monitor-note">Metrics update when hix2 is available.</p></div>
    <${Telemetry} telemetry=${telemetry} model=${telemetry.model}/>
  </aside>`;
}

function History({state, dispatch}) {
  return html`
    <aside class="history-panel" aria-label="Chat history">
      <div class="panel-heading"><span>Conversations</span><button id="new-chat" class="icon-button" type="button" title="New conversation" aria-label="New conversation" onClick=${() => dispatch({type: "new"})}>+</button></div>
      <div id="history-list" class="history-list">
        ${state.chats.length ? state.chats.map((chat) => html`<button class=${`history-item ${chat.id === state.activeChat ? "is-active" : ""}`} type="button" title=${chat.title} onClick=${() => dispatch({type: "select", id: chat.id})}>${chat.title}</button>`) : html`<p class="empty-note">Your conversations will appear here.</p>`}
      </div>
      <div class="history-footer"><span class="local-indicator"></span>Saved in this browser</div>
    </aside>`;
}

function App() {
  const [state, setState] = useState(loadState());
  const [activeTab, setActiveTab] = useState("inference");
  const [telemetry, setTelemetry] = useState({metrics: {}, profile: null, rates: {}, online: false});
  const [engine, setEngine] = useState({managed: false, status: "stopped", models: [], errors: [], error: ""});
  const [engineBusy, setEngineBusy] = useState(false);
  const previousMetricsRef = useRef(null);
  const previousMetricsAtRef = useRef(null);
  const requestRatesRef = useRef(null);
  const abortRef = useRef(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  if (!state.models) state.models = [];

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    $("hix2-url").value = state.endpoint;
    $("api-key").value = state.apiKey;
  }, [state]);

  useEffect(() => {
    let active = true;
    previousMetricsRef.current = null;
    previousMetricsAtRef.current = null;
    async function refresh() {
      const now = performance.now() / 1000;
      try {
        const [modelResponse, metricResponse, profileResponse] = await Promise.all([
          fetch("/api/models"), fetch("/api/metrics"), fetch("/api/profile"),
        ]);
        if (!active) return;
        const online = modelResponse.ok && metricResponse.ok;
        $("connection-label").textContent = modelResponse.ok ? "Connected to hix2" : "hix2 unavailable";
        $("status-dot").className = `status-dot ${modelResponse.ok ? "is-online" : "is-offline"}`;
        let model = null;
        if (modelResponse.ok) {
          const data = await modelResponse.json();
          const metadata = (data.data || []).filter((item) => item?.id);
          const models = metadata.map((item) => item.id);
          model = metadata.find((item) => item.id === state.model) || metadata[0] || null;
          setState((previous) => ({
            ...previous,
            models,
            model: models.includes(previous.model) ? previous.model : models[0] || "",
          }));
        } else {
          setState((previous) => ({...previous, models: [], model: ""}));
        }
        const metrics = metricResponse.ok ? await metricResponse.json() : {};
        const profileData = profileResponse.ok ? await profileResponse.json() : null;
        const previous = previousMetricsRef.current;
        const previousAt = previousMetricsAtRef.current;
        const counter = previous && previousAt !== null
          ? counterRates(previous, metrics, previousAt, now)
          : {decode_tok_s: null, prefill_tok_s: null, decode_window_s: null, prefill_window_s: null, decode_source: null, prefill_source: null};
        const profile = profileRates(profileData);
        const request = requestRatesRef.current;
        const rates = mergeRates(mergeRates(counter, profile), request);
        previousMetricsRef.current = metrics;
        previousMetricsAtRef.current = now;
        setTelemetry({metrics, profile: profileData, rates, online, model});
      } catch {
        if (active) setTelemetry((previous) => ({...previous, online: false}));
      }
    }
    refresh();
    const timer = setInterval(refresh, 2000);
    return () => { active = false; clearInterval(timer); };
  }, [state.endpoint, state.apiKey, state.model]);

  useEffect(() => {
    let active = true;
    async function refreshEngine() {
      try {
        const response = await fetch("/api/engine", {cache: "no-store"});
        if (!response.ok || !active) return;
        const data = await response.json();
        if (active) setEngine({managed: data.managed !== false, ...data});
      } catch { /* Keep the last known engine state during a temporary failure. */ }
    }
    refreshEngine();
    const timer = setInterval(refreshEngine, 1000);
    return () => { active = false; clearInterval(timer); };
  }, []);

  useEffect(() => () => abortRef.current?.abort(), []);

  async function engineAction(action, modelId = "") {
    if (engineBusy) return;
    setEngineBusy(true);
    try {
      const response = await fetch(`/api/engine/${action}`, {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify(action === "load" ? {modelId} : {}),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Engine request failed with HTTP ${response.status}.`);
      setEngine({managed: true, ...data});
    } catch (error) {
      setEngine((previous) => ({...previous, error: error.message}));
    } finally {
      setEngineBusy(false);
    }
  }

  function dispatch(action) {
    if (action.type === "model") {
      setState((previous) => ({...previous, model: action.value}));
      return;
    }
    if (action.type === "new") {
      abortRef.current?.abort();
      setState((previous) => {
        const chat = {id: crypto.randomUUID(), title: "New conversation", messages: []};
        return {...previous, chats: [chat, ...previous.chats], activeChat: chat.id};
      });
      return;
    }
    if (action.type === "select") {
      abortRef.current?.abort();
      setState((previous) => ({...previous, activeChat: action.id}));
      return;
    }
    if (action.type === "send") {
      const previous = stateRef.current;
      let chat = previous.chats.find((item) => item.id === previous.activeChat);
      if (!chat) {
        chat = {id: crypto.randomUUID(), title: "New conversation", messages: []};
      }
      const userMessage = {id: crypto.randomUUID(), role: "user", text: action.text};
      const assistantMessage = {id: crypto.randomUUID(), role: "assistant", text: "", streaming: true, usage: null};
      const messages = [...chat.messages, userMessage, assistantMessage];
      const updatedChat = {...chat, title: chat.messages.length ? chat.title : action.text.slice(0, 34), messages};
      const chats = [updatedChat, ...previous.chats.filter((item) => item.id !== chat.id)];
      setState({...previous, chats, activeChat: chat.id});
      void runCompletion(updatedChat, assistantMessage);
    }
  }

  async function runCompletion(chat, assistantMessage) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const current = stateRef.current;
    const startedAt = performance.now() / 1000;
    const history = chat.messages.slice(0, -1).map(({role, text}) => ({role, content: text}));
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({
          model: current.model,
          messages: history,
          stream: true,
          max_tokens: 512,
          stream_options: {include_usage: true},
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        let message = `hix2 returned HTTP ${response.status}.`;
        try {
          const body = await response.json();
          message = body.error || body.detail?.message || message;
        } catch { /* Keep the HTTP status when the response is not JSON. */ }
        throw new Error(message);
      }
      let usage = null;
      let firstTokenAt = null;
      await readEventStream(response, (chunk) => {
        const delta = extractDelta(chunk);
        if (firstTokenAt === null && delta.text) firstTokenAt = performance.now() / 1000;
        if (delta.usage) usage = delta.usage;
        setState((previous) => ({
          ...previous,
          chats: previous.chats.map((item) => item.id === chat.id ? {
            ...item,
            messages: item.messages.map((message) => message.id === assistantMessage.id ? {
              ...message,
              text: message.text + (delta.text || ""),
              streaming: !delta.finish && !delta.error,
              error: delta.error,
              usage: delta.usage || message.usage,
            } : message),
          } : item),
        }));
      });
      requestRatesRef.current = requestRates(
        usage, startedAt, firstTokenAt, performance.now() / 1000,
      );
      setState((previous) => ({
        ...previous,
        chats: previous.chats.map((item) => item.id === chat.id ? {
          ...item,
          messages: item.messages.map((message) => message.id === assistantMessage.id ? {
            ...message,
            streaming: false,
          } : message),
        } : item),
      }));
    } catch (error) {
      if (error.name === "AbortError") {
        setState((previous) => ({
          ...previous,
          chats: previous.chats.map((item) => item.id === chat.id ? {
            ...item,
            messages: item.messages.map((message) => message.id === assistantMessage.id ? {...message, streaming: false} : message),
          } : item),
        }));
        return;
      }
      setState((previous) => ({
        ...previous,
        chats: previous.chats.map((item) => item.id === chat.id ? {
          ...item,
          messages: item.messages.map((message) => message.id === assistantMessage.id ? {...message, text: message.text || error.message, streaming: false, error: true} : message),
        } : item),
      }));
    }
  }

  function tabKeydown(event) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const tabs = ["inference", "chat"];
    const currentIndex = Math.max(0, tabs.indexOf(event.target.id.replace("-tab", "")));
    const next = event.key === "Home" ? tabs[0]
      : event.key === "End" ? tabs.at(-1)
      : tabs[(currentIndex + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    setActiveTab(next);
    $(`${next}-tab`).focus();
  }

  async function settings(event) {
    event.preventDefault();
    const endpoint = $("hix2-url").value;
    const apiKey = $("api-key").value;
    try {
      const response = await fetch("/api/config", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({endpoint, apiKey}),
      });
      if (!response.ok) throw new Error((await response.json()).error);
      setState((previous) => ({...previous, endpoint, apiKey}));
      $("settings-dialog").close();
    } catch (error) {
      $("settings-note").textContent = error.message;
    }
  }

  return html`<div class="app-shell">
    <header class="topbar">
      <div class="brand"><span class="brand-mark" aria-hidden="true">H</span><div><strong>hix2</strong><span>inference console</span></div></div>
      <div class="connection"><span id="status-dot" class="status-dot"></span><span id="connection-label">Connecting to hix2</span></div>
      <${ModelPicker} state=${state} dispatch=${dispatch}/>
      <button id="settings-button" class="button button-quiet" type="button" onClick=${() => $("settings-dialog").showModal()}>Connection</button>
    </header>
    <nav class="tab-bar" role="tablist" aria-label="Interface" onKeyDown=${tabKeydown}>
      <button id="inference-tab" class=${`tab-button ${activeTab === "inference" ? "is-active" : ""}`} type="button" role="tab" aria-selected=${activeTab === "inference"} aria-controls="inference-panel" tabIndex=${activeTab === "inference" ? 0 : -1} onClick=${() => setActiveTab("inference")}>Inference</button>
      <button id="chat-tab" class=${`tab-button ${activeTab === "chat" ? "is-active" : ""}`} type="button" role="tab" aria-selected=${activeTab === "chat"} aria-controls="chat-panel" tabIndex=${activeTab === "chat" ? 0 : -1} onClick=${() => setActiveTab("chat")}>Chat</button>
    </nav>
    <main class="workspace">
      <section id="inference-panel" class="tab-panel inference-panel" role="tabpanel" aria-labelledby="inference-tab" hidden=${activeTab !== "inference"}>
        <${EnginePanel}
          engine=${engine}
          busy=${engineBusy}
          onLoad=${(modelId) => engineAction("load", modelId)}
          onUnload=${() => engineAction("unload")}
        />
        <${InferenceMonitor} telemetry=${telemetry}/>
      </section>
      <div id="chat-panel" class="tab-panel chat-workspace" role="tabpanel" aria-labelledby="chat-tab" hidden=${activeTab !== "chat"}>
        <${History} state=${state} dispatch=${dispatch}/>
        <${Chat} state=${state} dispatch=${dispatch}/>
      </div>
    </main>
    <dialog id="settings-dialog" class="settings-dialog">
      <form id="settings-form" onSubmit=${settings}>
        <div class="settings-heading"><div><p class="eyebrow">Backend</p><h2>Connection</h2></div><button id="close-settings" class="icon-button" type="button" aria-label="Close settings" onClick=${() => $("settings-dialog").close()}>×</button></div>
        <p class="settings-copy">The UI server relays requests to hix2. Apply a new address to reconnect without restarting the server.</p>
        <label for="hix2-url">hix2 API address</label><input id="hix2-url" name="hix2-url" type="url" required/>
        <label for="api-key">API key <span>optional</span></label><input id="api-key" name="api-key" type="password" autocomplete="off" placeholder="Not required by default"/>
        <div class="settings-actions"><button id="apply-settings" class="button" type="submit">Apply and reconnect</button></div>
        <p id="settings-note" class="settings-note">Settings are saved in this browser.</p>
      </form>
    </dialog>
  </div>`;
}

render(html`<${App}/>`, $("app"));
setTimeout(() => $("messages")?.addEventListener("click", onCodeClick), 0);
