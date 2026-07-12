import { createContext, useContext } from "react";

// Shared by the canvas and its node renderers. MiniFlow provides a read-only
// version (no-op setters) so the same node components render in chat messages.
export const CanvasContext = createContext(null);

export function useCanvas() {
  const context = useContext(CanvasContext);
  if (!context) throw new Error("useCanvas must be used inside a CanvasContext provider");
  return context;
}

export function readOnlyCanvasValue(document) {
  return {
    document,
    setDocument: () => {},
    connectMode: false,
    connectSourceId: "",
    setConnectMode: () => {},
    setConnectSourceId: () => {},
    readOnly: true,
  };
}
