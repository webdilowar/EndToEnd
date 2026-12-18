export type MatchStatus = "disconnected" | "idle" | "searching" | "matched" | "partner_left";

export type MatchMode = "instant" | "interests_only";

export interface DecryptedPayload {
  kind: "text" | "svg";
  body: string;
  sentAt: number;
}

export interface EncryptedWirePacket {
  id: string;
  iv: string;
  ciphertext: string;
  sentAt: number;
}

export interface ChatMessage {
  id: string;
  sender: "me" | "stranger" | "system";
  kind: "text" | "svg" | "notice";
  body: string;
  sentAt: number;
  delivered?: boolean;
  wirePreview?: {
    iv: string;
    ciphertext: string;
  };
}

export interface PresenceStats {
  online: number;
  searching: number;
  activeChats: number;
}

export interface SvgLayerItem {
  index: number;
  id: string;
  label: string;
  visible: boolean;
  fillColor: string;
  strokeColor: string;
  elementCount: number;
}

export interface SvgTextItem {
  index: number;
  label: string;
  content: string;
}
