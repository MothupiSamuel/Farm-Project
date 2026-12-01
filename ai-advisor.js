/*
 * FarmHub Soil Advisor
 *
 * Endpoints follow the AWS design in AgriHub_ZA_AI_Farm_Advisor_Architecture_and_Process.docx:
 *   POST /agent/chat      send a question (optional conversation ID and S3 image reference)
 *   POST /agent/upload    request a short-lived pre-signed S3 PUT URL
 *
 * Response shapes are read tolerantly. Assumed shapes, to confirm with the backend:
 *   upload -> { uploadUrl, objectKey }
 *   chat   -> { conversationId, message: { id, content, createdAt, referral? } }
 *
 * Security: the browser never holds AWS or OpenAI credentials. Photos go straight to S3 using the
 * pre-signed URL. AI output is written with textContent, never as HTML.
 */

const ADVISOR_CONFIG = {
  // Set to your API origin, e.g. "https://api.example.com". Leave empty for same-origin.
  baseUrl: "",
  endpoints: {
    suggestions: "/agent/suggestions",
    chat: "/agent/chat",
    upload: "/agent/upload"
  },
  headers: { Accept: "application/json" },
  // Return the Cognito access token (for example from Amplify Auth), or null.
  // Keep it in memory only. Do not store tokens in localStorage or in source code.
  getAccessToken: async () => null,
  allowedImageTypes: ["image/jpeg", "image/png", "image/webp"],
  maxImageBytes: 10 * 1024 * 1024,
  maxQuestionLength: 2000,
  requestTimeoutMs: 90000,
  uploadTimeoutMs: 120000,
  draftKey: "farmhub.soilAdvisor.draft"
};

// Simple client-side prompt to escalate. This is a UI aid only. The backend must make its own safety decisions.
const URGENT_PATTERN = /\b(poison\w*|convuls\w*|bloat\w*|bleeding|not breathing|dying|pesticide|herbicide|chemical spill|snake ?bite|foot and mouth|anthrax|rabies)\b/i;
const URGENT_MESSAGE = "Your message may describe something urgent. If an animal is seriously ill, or a poison or chemical may be involved, contact a local veterinarian or poison information centre now. Do not wait for an advisor reply.";
const REFERRAL_MESSAGE = "The advisor recommends a qualified local professional for this situation. Please contact one before taking further action.";

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const $ = id => document.getElementById(id);

  const dom = {
    sidebar: $("sidebar"),
    mobileMenu: $("mobileMenu"),
    todayDate: $("todayDate"),
    newChat: $("newChatButton"),
    chatHeading: $("chatHeading"),
    chatMeta: $("chatMeta"),
    urgentCallout: $("urgentCallout"),
    urgentText: $("urgentText"),
    messageLog: $("messageLog"),
    attachButton: $("attachButton"),
    fileInput: $("fileInput"),
    attachmentChip: $("attachmentChip"),
    attachmentThumb: $("attachmentThumb"),
    attachmentName: $("attachmentName"),
    attachmentState: $("attachmentState"),
    removeAttachment: $("removeAttachment"),
    questionInput: $("questionInput"),
    sendButton: $("sendButton"),
    draftStatus: $("draftStatus"),
    charCount: $("charCount"),
    advisorStatus: $("advisorStatus"),
    toast: $("toast"),
    connectionTitle: $("connectionTitle"),
    connectionText: $("connectionText")
  };

  const state = {
    conversationId: null,    // returned by the chat API; sent with follow-up questions
    messages: [],
    attachment: null,        // { file, previewUrl } for a photo chosen but not yet sent
    busy: false,             // true while a question is being sent
    typing: false,           // true while waiting for the advisor's answer
    referral: false,         // the advisor recommended a local professional in this conversation
    urgentSent: false,       // a sent message matched the urgent pattern
    suggestions: [],         // prompts returned by the backend
    suggestionsStatus: "idle", // idle | loading | ready | empty | error
    suggestionsRequest: 0,   // guards against out-of-order responses
    draftTimer: null,
    toastTimer: null
  };

  /* ---------- Generic helpers ---------- */

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function icon(name) {
    const node = document.createElement("i");
    node.dataset.lucide = name;
    node.setAttribute("aria-hidden", "true");
    return node;
  }

  function refreshIcons() {
    if (window.lucide) window.lucide.createIcons();
  }

  function apiUrl(path) {
    return `${ADVISOR_CONFIG.baseUrl.replace(/\/$/, "")}${path}`;
  }

  function errorMessageFor(status) {
    if (status === 401 || status === 403) return "Your session has expired. Please sign in again.";
    if (status === 413) return "That photo is too large to send. Try a smaller one.";
    if (status === 429) return "You are sending questions quickly. Please wait a moment and try again.";
    if (status >= 500) return "The advisor is temporarily unavailable. Please try again shortly.";
    return "Something went wrong. Please try again.";
  }

  async function apiRequest(path, { method = "GET", body, timeout = ADVISOR_CONFIG.requestTimeoutMs } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const headers = { ...ADVISOR_CONFIG.headers };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    try {
      const token = await ADVISOR_CONFIG.getAccessToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      const response = await fetch(apiUrl(path), {
        method,
        headers,
        credentials: "include",
        signal: controller.signal,
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      if (!response.ok) throw new ApiError(response.status, errorMessageFor(response.status));
      if (response.status === 204) return null;
      return await response.json();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error.name === "AbortError") throw new Error("The request took too long. Check your connection and try again.");
      throw new Error("Could not reach the advisor. Check your connection and try again.");
    } finally {
      clearTimeout(timer);
    }
  }

  function normalizeMessage(raw) {
    return {
      id: raw.id ?? `m-${Math.random().toString(36).slice(2, 9)}`,
      role: raw.role === "assistant" ? "assistant" : "user",
      content: String(raw.content ?? raw.text ?? ""),
      createdAt: raw.createdAt ?? null,
      referral: Boolean(raw.referral),
      status: "sent"
    };
  }

  function normalizeReply(payload) {
    const message = payload?.message ?? payload?.reply ?? payload;
    const content = typeof message === "string" ? message : (message?.content ?? message?.text ?? "");
    if (!String(content).trim()) {
      throw new Error("The advisor returned an empty response. Please try asking again.");
    }
    return {
      id: message?.id ?? null,
      conversationId: payload?.conversationId ?? payload?.conversation?.id ?? null,
      content: String(content),
      referral: Boolean(message?.referral ?? payload?.referral),
      createdAt: message?.createdAt ?? new Date().toISOString()
    };
  }

  function formatTime(value) {
    if (!value) return "Just now";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(date);
  }

  function formatBytes(bytes) {
    return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  function showToast(message) {
    dom.toast.textContent = message;
    dom.toast.classList.add("show");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => dom.toast.classList.remove("show"), 3200);
  }

  function setStatus(message) {
    dom.advisorStatus.textContent = message;
  }

  /* ---------- Rendering: messages ---------- */

  function buildEmptyState() {
    const wrap = el("div", "log-empty");
    const badge = el("span", "round-icon green-icon");
    badge.setAttribute("aria-hidden", "true");
    badge.append(icon("sprout"));

    const list = el("div", "suggestions");
    dom.suggestionList = list;
    renderSuggestions();

    wrap.append(
      badge,
      el("h3", null, "How can I help on the farm today?"),
      el("p", null, "Describe what you are seeing or planning, or attach a clear photo of a soil, crop or livestock concern."),
      list
    );
    return wrap;
  }

  function buildMessage(message) {
    const isUser = message.role === "user";
    const article = el("article", `msg ${isUser ? "msg-user" : "msg-assistant"}`);

    const avatar = el("div", "msg-avatar");
    avatar.setAttribute("aria-hidden", "true");
    avatar.append(icon(isUser ? "user-round" : "sprout"));

    const body = el("div", "msg-body");
    const meta = el("div", "msg-meta");
    meta.append(el("strong", null, isUser ? "You" : "Soil Advisor"), el("time", null, formatTime(message.createdAt)));
    body.append(meta);

    const bubble = el("div", "msg-bubble");
    if (message.previewUrl) {
      const img = el("img", "msg-image");
      img.src = message.previewUrl;
      img.alt = "Farm photo attached to this question";
      bubble.append(img);
    } else if (message.hasAttachment) {
      bubble.append(el("small", "msg-attachment-note", "Photo attached"));
    }
    if (message.content) bubble.append(el("div", "msg-text", message.content));
    body.append(bubble);

    if (message.referral) {
      const tag = el("span", "msg-referral");
      tag.append(icon("stethoscope"), el("span", null, "Local professional recommended"));
      body.append(tag);
    }

    if (message.status === "sending") {
      const status = el("div", "msg-status");
      const text = el("span", null, message.statusText || "Sending…");
      text.dataset.statusFor = message.id;
      status.append(text);
      body.append(status);
    }

    if (message.status === "failed") {
      const status = el("div", "msg-status msg-status-error");
      status.append(el("span", null, message.error || "This message could not be sent."));
      const retry = el("button", "link-button", "Try again");
      retry.type = "button";
      retry.disabled = state.busy;
      retry.addEventListener("click", () => submitOutgoing(message));
      status.append(retry);
      body.append(status);
    }

    article.append(avatar, body);
    return article;
  }

  function buildTyping() {
    const article = el("article", "msg msg-assistant");
    const avatar = el("div", "msg-avatar");
    avatar.setAttribute("aria-hidden", "true");
    avatar.append(icon("sprout"));
    const bubble = el("div", "msg-bubble typing");
    bubble.append(el("span"), el("span"), el("span"), el("span", "sr-only", "Soil Advisor is preparing an answer"));
    article.append(avatar, bubble);
    return article;
  }

  function renderLog() {
    const log = dom.messageLog;
    log.replaceChildren();
    if (!state.messages.length && !state.typing) {
      log.append(buildEmptyState());
      if (state.suggestionsStatus === "idle") loadSuggestions();
    } else {
      state.messages.forEach(message => log.append(buildMessage(message)));
    }
    if (state.typing) log.append(buildTyping());
    refreshIcons();
    log.scrollTop = log.scrollHeight;
  }

  function setStatusText(message, text) {
    const node = dom.messageLog.querySelector(`[data-status-for="${CSS.escape(message.id)}"]`);
    if (node) node.textContent = text;
  }

  /* ---------- Suggested prompts (from the backend, never hard-coded) ---------- */

  function normalizeSuggestions(payload) {
    const list = Array.isArray(payload)
      ? payload
      : (payload?.suggestions ?? payload?.items ?? payload?.data ?? []);
    return (Array.isArray(list) ? list : [])
      .map(item => (typeof item === "string" ? item : (item?.text ?? item?.prompt ?? item?.label ?? "")))
      .map(text => String(text).trim())
      .filter(Boolean)
      .slice(0, 6);
  }

  function renderSuggestions() {
    const list = dom.suggestionList;
    if (!list) return;
    list.replaceChildren();

    if (state.suggestionsStatus === "ready") {
      state.suggestions.forEach(text => {
        const button = el("button", "suggestion", text);
        button.type = "button";
        button.addEventListener("click", () => {
          setQuestionText(text);
          dom.questionInput.focus();
        });
        list.append(button);
      });
      return;
    }

    const notes = {
      loading: "Loading suggestions…",
      error: "Suggestions are unavailable right now. You can still type your question."
    };
    if (notes[state.suggestionsStatus]) {
      list.append(el("p", "suggestions-note", notes[state.suggestionsStatus]));
    }
  }

  async function loadSuggestions() {
    const requestId = ++state.suggestionsRequest;
    state.suggestionsStatus = "loading";
    state.suggestions = [];
    renderSuggestions();
    try {
      const payload = await apiRequest(ADVISOR_CONFIG.endpoints.suggestions);
      if (requestId !== state.suggestionsRequest) return;
      state.suggestions = normalizeSuggestions(payload);
      state.suggestionsStatus = state.suggestions.length ? "ready" : "empty";
    } catch (error) {
      if (requestId !== state.suggestionsRequest) return;
      state.suggestionsStatus = "error";
      console.warn("Suggestions API:", error.message);
    }
    renderSuggestions();
  }

  /* ---------- Header and input state ---------- */

  function setChatHeader() {
    const active = state.conversationId !== null;
    dom.chatHeading.textContent = active ? "Current conversation" : "New conversation";
    dom.chatMeta.textContent = active
      ? "Follow-up questions keep the context of this conversation"
      : "Ask a question to start";
  }

  function refreshUrgency() {
    const draftUrgent = URGENT_PATTERN.test(dom.questionInput.value);
    dom.urgentCallout.hidden = !(draftUrgent || state.urgentSent || state.referral);
    dom.urgentText.textContent = state.referral ? REFERRAL_MESSAGE : URGENT_MESSAGE;
  }

  function updateCount() {
    dom.charCount.textContent = `${dom.questionInput.value.length} / ${ADVISOR_CONFIG.maxQuestionLength}`;
  }

  function autoResize() {
    dom.questionInput.style.height = "auto";
    dom.questionInput.style.height = `${Math.min(dom.questionInput.scrollHeight, 160)}px`;
  }

  function updateControls() {
    const hasContent = Boolean(dom.questionInput.value.trim() || state.attachment);
    dom.sendButton.disabled = state.busy || !navigator.onLine || !hasContent;
    dom.attachButton.disabled = state.busy;
    dom.newChat.disabled = state.busy;
  }

  function setQuestionText(text) {
    dom.questionInput.value = text;
    autoResize();
    updateCount();
    updateControls();
    refreshUrgency();
    saveDraftDebounced();
  }

  /* ---------- Drafts (text only, kept on this device until sent) ---------- */

  function saveDraftNow() {
    const value = dom.questionInput.value;
    try {
      if (value.trim()) localStorage.setItem(ADVISOR_CONFIG.draftKey, value);
      else localStorage.removeItem(ADVISOR_CONFIG.draftKey);
      dom.draftStatus.textContent = value.trim() ? "Draft saved on this device" : "";
    } catch (error) {
      dom.draftStatus.textContent = "";
    }
  }

  function saveDraftDebounced() {
    clearTimeout(state.draftTimer);
    state.draftTimer = setTimeout(saveDraftNow, 400);
  }

  function restoreDraft() {
    try {
      const saved = localStorage.getItem(ADVISOR_CONFIG.draftKey);
      if (saved) {
        dom.questionInput.value = saved;
        dom.draftStatus.textContent = "Draft restored from this device";
      }
    } catch (error) {
      // Storage may be blocked. Drafts are a convenience only.
    }
  }

  function clearDraft() {
    try {
      localStorage.removeItem(ADVISOR_CONFIG.draftKey);
    } catch (error) {
      // Ignore storage errors.
    }
    dom.draftStatus.textContent = "";
  }

  function syncDraftAfterSend() {
    // If the farmer started typing a new question while this one was sending, keep that text.
    if (dom.questionInput.value.trim()) saveDraftNow();
    else clearDraft();
  }

  /* ---------- Photo attachment ---------- */

  function renderAttachmentChip() {
    const attachment = state.attachment;
    dom.attachmentChip.hidden = !attachment;
    if (attachment) {
      dom.attachmentThumb.src = attachment.previewUrl;
      dom.attachmentName.textContent = attachment.file.name;
      dom.attachmentState.textContent = `${formatBytes(attachment.file.size)} · Ready to send`;
    } else {
      dom.attachmentThumb.removeAttribute("src");
    }
    updateControls();
  }

  // revokePreview is false after sending, because the sent message still displays the preview.
  function clearAttachment(revokePreview) {
    if (state.attachment && revokePreview) URL.revokeObjectURL(state.attachment.previewUrl);
    state.attachment = null;
    renderAttachmentChip();
  }

  function handleFileChosen(file) {
    if (!file) return;
    if (!ADVISOR_CONFIG.allowedImageTypes.includes(file.type)) {
      showToast("Please choose a JPEG, PNG or WebP photo.");
      return;
    }
    if (file.size > ADVISOR_CONFIG.maxImageBytes) {
      showToast(`Photos must be ${Math.round(ADVISOR_CONFIG.maxImageBytes / 1048576)} MB or smaller.`);
      return;
    }
    if (state.attachment) URL.revokeObjectURL(state.attachment.previewUrl);
    state.attachment = { file, previewUrl: URL.createObjectURL(file) };
    renderAttachmentChip();
  }

  // Step 1: ask the backend for a pre-signed URL. Step 2: PUT the file straight to S3.
  async function uploadPhoto(file, onProgress) {
    const init = await apiRequest(ADVISOR_CONFIG.endpoints.upload, {
      method: "POST",
      body: { fileName: file.name, mediaType: file.type, size: file.size }
    });
    const uploadUrl = init?.uploadUrl || init?.url;
    const objectKey = init?.objectKey || init?.key;
    if (!uploadUrl || !objectKey) throw new Error("The photo could not be prepared for upload. Please try again.");
    await putToStorage(uploadUrl, file, onProgress);
    return objectKey;
  }

  function putToStorage(url, file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", url, true);
      xhr.timeout = ADVISOR_CONFIG.uploadTimeoutMs;
      xhr.setRequestHeader("Content-Type", file.type);
      // No Authorization header here. The pre-signed URL carries its own signature.
      xhr.upload.onprogress = event => {
        if (event.lengthComputable) onProgress(event.loaded / event.total);
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else reject(new Error("The photo upload failed. Please try again."));
      };
      xhr.onerror = () => reject(new Error("The photo upload was interrupted. Check your connection and try again."));
      xhr.ontimeout = () => reject(new Error("The photo upload timed out. Try again on a stronger connection."));
      xhr.send(file);
    });
  }

  /* ---------- Sending questions ---------- */

  function sendQuestion() {
    if (state.busy) return;
    const text = dom.questionInput.value.trim();
    if (!text && !state.attachment) return;

    if (text.length > ADVISOR_CONFIG.maxQuestionLength) {
      showToast(`Please keep questions under ${ADVISOR_CONFIG.maxQuestionLength} characters.`);
      return;
    }
    if (!navigator.onLine) {
      showToast("You're offline. Your question is saved as a draft.");
      saveDraftNow();
      return;
    }

    if (URGENT_PATTERN.test(text)) state.urgentSent = true;

    const message = {
      id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: "user",
      content: text,
      createdAt: new Date().toISOString(),
      status: "sending",
      previewUrl: state.attachment?.previewUrl || null,
      hasAttachment: Boolean(state.attachment),
      payload: {
        text,
        file: state.attachment?.file || null,
        objectKey: null,
        conversationId: state.conversationId
      }
    };

    state.messages.push(message);
    state.attachment = null;      // the message now owns the preview, so do not revoke it
    renderAttachmentChip();
    dom.questionInput.value = "";
    autoResize();
    updateCount();
    refreshUrgency();
    submitOutgoing(message);
  }

  async function submitOutgoing(message) {
    if (state.busy) return;
    const { payload } = message;
    state.busy = true;
    state.typing = true;
    message.status = "sending";
    message.error = "";
    message.statusText = payload.file && !payload.objectKey ? "Uploading photo…" : "Getting advice…";
    updateControls();
    renderLog();

    try {
      if (payload.file && !payload.objectKey) {
        payload.objectKey = await uploadPhoto(payload.file, progress => {
          setStatusText(message, `Uploading photo… ${Math.round(progress * 100)}%`);
        });
      }
      setStatusText(message, "Getting advice…");

      const response = await apiRequest(ADVISOR_CONFIG.endpoints.chat, {
        method: "POST",
        body: {
          conversationId: payload.conversationId,
          message: payload.text,
          attachment: payload.objectKey
            ? { objectKey: payload.objectKey, fileName: payload.file.name, mediaType: payload.file.type, size: payload.file.size }
            : null
        }
      });

      const reply = normalizeReply(response);
      if (reply.conversationId !== null) state.conversationId = String(reply.conversationId);
      if (reply.referral) state.referral = true;

      message.status = "sent";
      state.messages.push({
        id: reply.id ?? `ai-${Date.now()}`,
        role: "assistant",
        content: reply.content,
        createdAt: reply.createdAt,
        referral: reply.referral,
        status: "sent"
      });

      setChatHeader();
      syncDraftAfterSend();
    } catch (error) {
      // The message stays visible with "Try again". The draft stays in storage until a send succeeds.
      message.status = "failed";
      message.error = error.message;
      console.warn("Chat API:", error.message);
    } finally {
      state.busy = false;
      state.typing = false;
      renderLog();
      updateControls();
      refreshUrgency();
    }
  }

  function newChat() {
    if (state.busy) return;
    state.conversationId = null;
    state.messages = [];
    state.referral = false;
    state.urgentSent = false;
    state.suggestionsStatus = "idle";
    clearAttachment(true);
    setChatHeader();
    renderLog();
    refreshUrgency();
    updateControls();
    dom.questionInput.focus();
  }

  /* ---------- Connection status ---------- */

  function updateConnection() {
    const online = navigator.onLine;
    dom.connectionTitle.textContent = online ? "Online" : "Offline Mode";
    dom.connectionText.textContent = online ? "Connection available" : "Limited features available";
    setStatus(online
      ? "Ask a question below. Your draft is saved on this device until you send it."
      : "You're offline. Your draft is kept on this device until you reconnect.");
    updateControls();
  }

  /* ---------- Event bindings ---------- */

  dom.mobileMenu.addEventListener("click", () => {
    const open = dom.sidebar.classList.toggle("open");
    dom.mobileMenu.setAttribute("aria-expanded", String(open));
  });

  dom.newChat.addEventListener("click", newChat);

  dom.questionInput.addEventListener("input", () => {
    autoResize();
    updateCount();
    updateControls();
    refreshUrgency();
    saveDraftDebounced();
  });
  dom.questionInput.addEventListener("keydown", event => {
    // Enter sends. Shift+Enter adds a new line. Ignore Enter while an IME is composing.
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      sendQuestion();
    }
  });
  dom.sendButton.addEventListener("click", sendQuestion);

  dom.attachButton.addEventListener("click", () => dom.fileInput.click());
  dom.fileInput.addEventListener("change", () => {
    handleFileChosen(dom.fileInput.files[0]);
    dom.fileInput.value = "";
  });
  dom.removeAttachment.addEventListener("click", () => clearAttachment(true));

  window.addEventListener("online", updateConnection);
  window.addEventListener("offline", updateConnection);

  /* ---------- Initial state ---------- */

  dom.todayDate.textContent = new Intl.DateTimeFormat(undefined, {
    weekday: "short", day: "numeric", month: "short", year: "numeric"
  }).format(new Date());

  restoreDraft();
  updateCount();
  autoResize();
  setChatHeader();
  renderLog();
  refreshUrgency();
  updateConnection();
  refreshIcons();
});
