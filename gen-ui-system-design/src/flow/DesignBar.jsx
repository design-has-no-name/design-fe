import { useState } from "react";
import { api } from "../lib/api.js";

const EXAMPLES = [
  "Design a checkout flow with Stripe and a payments table",
  "Add a retry with exponential backoff around the payment call",
  "Split this into a worker queue",
];

// The design agent's prompt bar: floats over the canvas and edits the document
// in place. Unlike the chat (which explains existing code), this one CREATES and
// MODIFIES the diagram — so every apply is a single undo step.
export default function DesignBar({ document: activeDocument, onApply, repoPath, branch }) {
  const [open, setOpen] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const [ground, setGround] = useState(Boolean(repoPath));
  // The document as it was before the last apply — rendered as an Undo button.
  const [undoDocument, setUndoDocument] = useState(null);

  async function submit(text) {
    const value = (text ?? instruction).trim();
    if (!value || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await api.design({
        instruction: value,
        document: activeDocument,
        path: repoPath,
        branch,
        ground: ground && Boolean(repoPath),
      });
      setUndoDocument(activeDocument);
      onApply(response.document);
      setResult(response);
      setInstruction("");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  function undo() {
    if (!undoDocument) return;
    onApply(undoDocument);
    setUndoDocument(null);
    setResult(null);
  }

  if (!open) {
    return (
      <button className="design-fab" onClick={() => setOpen(true)} title="Design with AI">
        ✎ Design with AI
      </button>
    );
  }

  return (
    <div className="design-bar">
      <div className="design-bar-head">
        <strong>Design agent</strong>
        <span className="hint">Creates and edits this diagram — not limited to existing code.</span>
        <button className="design-close" onClick={() => setOpen(false)} title="Hide">
          ✕
        </button>
      </div>

      {result && (
        <div className="design-result">
          <span>{result.summary}</span>
          <div className="design-result-meta">
            {result.applied?.length > 0 && <small>{result.applied.length} change(s) applied</small>}
            {result.rejected?.length > 0 && (
              <small className="design-rejected" title={result.rejected.join("\n")}>
                {result.rejected.length} rejected
              </small>
            )}
            {undoDocument && <button onClick={undo}>Undo</button>}
          </div>
        </div>
      )}

      {error && <p className="scan-error">{error}</p>}

      {!instruction && !result && (
        <div className="design-examples">
          {EXAMPLES.map((example) => (
            <button key={example} onClick={() => void submit(example)} disabled={busy}>
              {example}
            </button>
          ))}
        </div>
      )}

      <div className="design-input-row">
        <textarea
          rows={1}
          value={instruction}
          disabled={busy}
          onChange={(event) => setInstruction(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void submit();
            }
          }}
          placeholder="Describe what to design or change — e.g. “add a Redis cache in front of the orders lookup”"
        />
        <button className="active" onClick={() => void submit()} disabled={busy || !instruction.trim()}>
          {busy ? "Designing…" : "Apply"}
        </button>
      </div>

      {repoPath && (
        <label className="design-ground">
          <input type="checkbox" checked={ground} onChange={(event) => setGround(event.target.checked)} />
          Use names from the scanned codebase
        </label>
      )}
    </div>
  );
}
