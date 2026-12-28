// The packaged macOS app reads project status from the local service.
// Configuration writes stay on the same origin as the Node service.
export const serviceOrigin = location.protocol === "tauri:" ? "http://127.0.0.1:5188" : "";
