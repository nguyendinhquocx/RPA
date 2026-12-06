export type Sender = 'You' | 'AI' | 'Action' | 'Error'

// A vision image the agent just created, attached to the log line that
// announces it. Shown inline in the chat: the file name alone says nothing
// about WHAT was cropped, so a wrong crop stays invisible until the macro
// misbehaves. Raw pixel size travels along so the view can scale tiny icon
// crops up to something a human can actually judge.
export interface ConversationImage {
  dataUrl: string
  width: number
  height: number
}

// A user-attached file or image (composer picker / drag-drop / paste / MCP
// image_data). One ordered attachment list per message — `seq` fixes the
// position while async processing (decode/resize/read) completes out of
// order; `status` gates sending (pending attachments block the send button).
export interface ConversationAttachment {
  id: string
  seq: number
  kind: 'image' | 'file'
  name: string
  size?: number
  status: 'pending' | 'ready' | 'error'
  dataUrl?: string
  width?: number
  height?: number
  // text file contents — kept on the item so canonical v3 uiItems can rebuild
  // a text-only context after a provider switch
  content?: string
  errorKey?: string
}

export interface ConversationItem {
  sender: Sender
  message: string
  image?: ConversationImage
  attachments?: ConversationAttachment[]
  // the send() runSeq of the turn that produced this item — the persist layer
  // uses it to EXCLUDE in-flight turn items from snapshots (a message the
  // model may not remember yet must never survive a panel close)
  runSeq?: number
  // service-history turn id persisted alongside the UI item; independent of
  // runSeq, which is only the current component's stale-promise guard
  historyTurnId?: number
}

export class AiConversation {
  private static instance: AiConversation
  private _conversation: ConversationItem[] = []

  // Private constructor to prevent instantiation
  private constructor() {}

  /**
   * Get the single instance of the AiConversation class.
   */
  static getInstance(): AiConversation {
    if (!AiConversation.instance) {
      AiConversation.instance = new AiConversation()
    }
    return AiConversation.instance
  }

  /**
   * Add a message to the conversation.
   * @param sender - The name of the sender.
   * @param message - The content of the message.
   */
  addMessage(sender: Sender, message: string, image?: ConversationImage): void {
    this._conversation.push({
      sender,
      message,
      image
    })
  }

  get conversation(): ConversationItem[] {
    return [...this._conversation]
  }

  /**
   * Clear the conversation history.
   */
  clearHistory(): void {
    this._conversation = []
  }
}

// Example usage:
// const chat = AiConversation.getInstance();
// chat.addMessage("Alice", "Hi, Bob!");
// chat.addMessage("Bob", "Hello, Alice!");
// const consversation = chat.conversation;
