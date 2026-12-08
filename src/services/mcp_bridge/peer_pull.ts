// Worker-pull seam (SPEC-2026-12-07 T3): lets the sidebar agent tool
// send_to_session reach the MCP bridge client WITHOUT importing it — a plain
// module-level registry, so tools.ts stays free of a circular dependency
// (the bridge client imports MacroAgentTools from tools.ts).
//
// The handler is registered by McpBridgeClient at construction and forwards
// the text over its panel WebSocket to the bridge process, which owns the
// rpa_peer_targets.json config and writes the inq_ mailbox envelope.

export interface SendToSessionResult {
  ok: boolean
  delivered?: boolean
  threadHint?: string
  error?: string
}

type SendToSessionHandler = (text: string, target?: string) => Promise<SendToSessionResult>

let handler: SendToSessionHandler | null = null

export const registerSendToSessionHandler = (h: SendToSessionHandler | null): void => {
  handler = h
}

export const requestSendToSession = (text: string, target?: string): Promise<SendToSessionResult> => {
  if (!handler) {
    return Promise.resolve({
      ok: false,
      error: 'the MCP bridge client is not running — enable the MCP bridge in Settings > AI (the peer mailbox writer lives in the bridge process)'
    })
  }
  return handler(text, target)
}
