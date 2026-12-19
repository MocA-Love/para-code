// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

export { generateIdentity, createInitiator, respondHandshake, randomToken, SecureChannel, deriveNotifyKey, sealNotify, openNotify, nobleAesGcm, setAesGcmBackend, getAesGcmBackend } from './crypto.js';
export type { AesGcmBackend, Identity, InitiatorHandshake, ResponderHandshake } from './crypto.js';
export { encodePairingUri, decodePairingUri, deriveSasCode, INSECURE_RELAY_URL_ERROR, PAIRING_URI_SCHEME } from './pairing.js';
export type { PairingPayload } from './pairing.js';
export { Channels, encodeFrame, decodeFrame } from './frames.js';
export type { ChannelId, Frame } from './frames.js';
export { FrameMux } from './mux.js';
export type { FrameChunkTiming, FrameHandler, FrameMuxOptions } from './mux.js';
export { toBase64, toBase64Url, fromBase64Url, concatBytes, bytesEqual } from './util.js';
export { decodeUtf8 } from './utf8.js';
export { BROWSER_JPEG_BINARY_ENCODING, decodeBinaryBrowserJpegFrame, isBinaryBrowserJpegFrame } from './browserFrame.js';
export type { BrowserJpegFrame } from './browserFrame.js';
export { FS_BINARY_RESPONSE_ENCODING, decodeBinaryFsResponse, isBinaryFsResponse } from './fileResponse.js';
export type { BinaryFsResponse, BinaryFsResponseType } from './fileResponse.js';
export { FS_ABSOLUTE_PATH_CAPABILITY, FS_ABSOLUTE_PATH_KIND, parseFsAbsolutePathResponse } from './fsAbsolutePath.js';
export type { FsAbsolutePathResponse } from './fsAbsolutePath.js';
export { FS_BINARY_UPLOAD_ENCODING, decodeBinaryFsUpload, encodeBinaryFsUpload, isBinaryFsUpload } from './fileUpload.js';
export type { BinaryFsUpload, BinaryFsUploadMetadata } from './fileUpload.js';
export { TERMINAL_BINARY_DATA_ENCODING, decodeBinaryTerminalData, encodeBinaryTerminalData, isBinaryTerminalData } from './terminalData.js';
export type { BinaryTerminalData, BinaryTerminalDataMetadata } from './terminalData.js';
export { JSON_GZIP_RESPONSE_ENCODING, decodeGzipJsonResponse, isGzipJsonResponse } from './gzipJson.js';
export { RELAY_DATA_VERSION, MOBILE_ID_LENGTH, PARADIS_RELAY_KEEPALIVE_PING, PARADIS_RELAY_KEEPALIVE_PONG, PARADIS_RELAY_CLOSE_CODE, PARADIS_PUSH_ID_PATTERN, packPcData, unpackPcData, mobileIdToString, mobileIdFromString, encodeRelayControl, decodeRelayControl } from './relay.js';
export type { RelayControlMessage } from './relay.js';
export { encodeNotify, decodeNotify, encodeNotifyDismiss, encodeNotifyDismissed, decodeNotifyControl, encodeNotifyVisibility, encodeNotifyVisibilityAck, decodeNotifyVisibility, encodeNotifyDismissSync, decodeNotifyDismissLog } from './notify.js';
export type { NotifyCategory, NotifyKind, NotifyPayload, NotifyControlMessage, NotifyDismissLog, NotifyVisibilityMessage, NotifyVisibilityState } from './notify.js';
export { PARADIS_REX_TERMINAL_CAPABILITY, PARADIS_REX_AGENT_WINDOW_ID, PARADIS_REX_MESSAGE_PREFIX, PARADIS_REX_PANE_KEY_PREFIX, PARADIS_REX_LOCAL_HOST_ID, PARADIS_REX_DATA_ENCODING, PARADIS_REX_MAX_UNACKED_CHARS, PARADIS_REX_INPUT_MAX_CHARS, PARADIS_REX_FIT_CAPABILITY, PARADIS_REX_FIT_MIN_COLS, PARADIS_REX_FIT_MAX_COLS, PARADIS_REX_FIT_MIN_ROWS, PARADIS_REX_FIT_MAX_ROWS, paradisRexPaneKey, paradisParseRexPaneKey, paradisIsRexPaneKey, paradisIsRexMessageType, paradisParseRexClientMessage, paradisParseRexServerMessage } from './rex.js';
export type { ParadisRexStatus, ParadisRexAccess, ParadisRexPaneState, ParadisRexPaneWaitKind, ParadisRexAgentKind, ParadisRexAgentChatUnavailable, IParadisRexPaneChat, IParadisRexPaneAgent, IParadisRexPane, IParadisRexWindow, IParadisRexSession, IParadisRexHost, IParadisRexListMessage, IParadisRexOpenedMessage, ParadisRexClosedReason, IParadisRexClosedMessage, ParadisRexInputErrorCode, IParadisRexInputResultMessage, ParadisRexServerMessage, IParadisRexWatchMessage, IParadisRexOpenMessage, IParadisRexAckMessage, IParadisRexCloseMessage, ParadisRexKeyName, IParadisRexKey, IParadisRexInputMessage, ParadisRexClientMessage, ParadisRexFitHolder, ParadisRexFitReason, IParadisRexFitStateMessage, IParadisRexFitMessage, IParadisRexUnfitMessage } from './rex.js';
