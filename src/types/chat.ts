export type DeviceKind = 'android' | 'desktop' | 'tablet';

export interface LanPeer {
  id: string;
  name: string;
  deviceKind: DeviceKind;
  ip: string;
  port?: number;
  connectedAt: number;
  isOnline: boolean;
  lastSeen: number;
}

export type MessageKind = 'text' | 'audio' | 'file';

export interface ChatMessage {
  id: string;
  peerId: string;
  senderId: string;
  senderName: string;
  kind: MessageKind;
  text?: string;
  audioDataUrl?: string;
  audioDurationSec?: number;
  fileName?: string;
  fileSize?: number;
  fileMime?: string;
  fileDataUrl?: string;
  timestamp: number;
  status: 'sending' | 'delivered' | 'failed';
  fromSelf: boolean;
}

export type CallAction =
  | 'ring'
  | 'accept'
  | 'reject'
  | 'end'
  | 'offer'
  | 'answer'
  | 'ice';

export interface CallSignalPayload {
  callId: string;
  fromId: string;
  fromName: string;
  toId: string;
  action: CallAction;
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

export interface NetworkInfo {
  hostname: string;
  port: number;
  addresses: string[];
  mode: 'android-native' | 'lan-server';
}
