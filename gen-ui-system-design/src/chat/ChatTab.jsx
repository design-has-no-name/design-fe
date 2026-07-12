import { useEffect, useRef, useState } from "react";
import MiniFlow from "./MiniFlow.jsx";
import { api } from "../lib/api.js";
import { store } from "../lib/store.js";

const SUGGESTIONS = [
  "What does this repo do?",
  "Show me the biggest flow",
  "Which functions touch the database?",
];

// A full-screen chat about the project's repository. Every assistant reply can
// carry diagrams — mini canvases scoped to exactly what was asked — that can be
// promoted to a full canvas tab.
export default function ChatTab({ tab, project, onUpdateProject, onOpenDiagramAsTab }) {
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [aiWarning, setAiWarning] = useState("");
  const [repoDraft, setRepoDraft] = useState("");
  const scrollRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    store.listMessages(tab.id).then((rows) => {
      if (!cancelled) setMessages(rows);
    });
    return () => { cancelled = true; };
  }, [tab.id]);

  useEffect(() => {
    if (!project?.repo_path) {
      api.config().then((config) => {
        if (config?.defaultPath) setRepoDraft((current) => current || config.defaultPath);
      });
    }
  }, [project?.repo_path]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages.length, busy]);

  async function send(text) {
    const content = (text ?? draft).trim();
    if (!content || busy) return;
    if (!project?.repo_path) {
      setError("Point this project at a repository first.");
      return;
    }

    setDraft("");
    setError("");
    setBusy(true);

    const userMessage = await store.appendMessage({ tab_id: tab.id, role: "user", content });
    setMessages((current) => [...current, userMessage]);

    try {
      const history = [...messages, userMessage].map(({ role, content: messageContent }) => ({
        role,
        content: messageContent,
      }));
      const reply = await api.chat({ path: project.repo_path, messages: history });
      setAiWarning(reply.warning || "");
      const assistantMessage = await store.appendMessage({
        tab_id: tab.id,
        role: "assistant",
        content: reply.content,
        diagrams: reply.diagrams || [],
      });
      setMessages((current) => [...current, assistantMessage]);
    } catch (requestError) {
      const assistantMessage = await store.appendMessage({
        tab_id: tab.id,
        role: "assistant",
        content: `I couldn't answer that: ${requestError.message}`,
        diagrams: [],
      });
      setMessages((current) => [...current, assistantMessage]);
    } finally {
      setBusy(false);
    }
  }

  function handleComposerKeyDown(event) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  }

  if (!project?.repo_path) {
    return (
      <div className="chat-page">
        <div className="chat-setup">
          <h2>Point this project at a codebase</h2>
          <p className="hint">
            The chat answers questions about one local repository — with diagrams for the
            specific thing you asked. Set the project’s repository path to begin.
          </p>
          <div className="scan-row">
            <input
              value={repoDraft}
              onChange={(event) => setRepoDraft(event.target.value)}
              placeholder="/Users/apple/Desktop/my-app"
            />
            <button
              className="active"
              disabled={!repoDraft.trim()}
              onClick={() => onUpdateProject({ repo_path: repoDraft.trim() })}
            >
              Set repository
            </button>
          </div>
          {error && <p className="scan-error">{error}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className="chat-page">
      <div className="chat-thread" ref={scrollRef}>
        {messages.length === 0 && !busy && (
          <div className="chat-empty">
            <h2>Ask about {project.repo_path.split("/").filter(Boolean).at(-1)}</h2>
            <p className="hint">
              Answers come from a local index of the code — with flow diagrams scoped to
              exactly what you asked. Try:
            </p>
            <div className="chat-suggestions">
              {SUGGESTIONS.map((suggestion) => (
                <button key={suggestion} onClick={() => void send(suggestion)}>
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((message) => (
          <div key={message.id} className={`chat-message ${message.role}`}>
            <div className="chat-bubble">
              {message.content.split("\n").map((line, index) => (
                <p key={index}>{line}</p>
              ))}
            </div>

            {(message.diagrams || []).map((diagram, index) => (
              <div key={index} className="chat-diagram">
                <div className="chat-diagram-head">
                  <strong>{diagram.name || "Flow"}</strong>
                  <button onClick={() => onOpenDiagramAsTab(diagram)}>Open as canvas tab</button>
                </div>
                <MiniFlow document={diagram} />
                <p className="hint">
                  Double-click a ⊕ node to unfold it here, or open it as a canvas tab for the
                  full editor. Ask “what happens inside &lt;function&gt;” to go deeper.
                </p>
              </div>
            ))}
          </div>
        ))}

        {busy && (
          <div className="chat-message assistant">
            <div className="chat-bubble thinking">Reading the index…</div>
          </div>
        )}
      </div>

      <div className="chat-composer">
        {error && <p className="scan-error">{error}</p>}
        {aiWarning && <p className="chat-warning">⚠ {aiWarning}</p>}
        <div className="chat-composer-row">
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleComposerKeyDown}
            placeholder={`Ask about this codebase… e.g. "what happens inside checkout"`}
            rows={1}
          />
          <button className="active" onClick={() => void send()} disabled={busy || !draft.trim()}>
            Send
          </button>
        </div>
        <p className="hint chat-footnote">
          Enter to send · Shift+Enter for a new line · answers are grounded in the local index
        </p>
      </div>
    </div>
  );
}
