import type { Analysis, HandshakeResult, JobSnapshot, MediaItem, Operation, ProtocolError, Response, ResultByOperation, VideoChoice } from '../src/protocol.js';

export const choices: VideoChoice[] = [
  { optionId: 'webm1080', container: 'webm', height: 1080, width: 1920, videoCodec: 'vp9', audioCodec: 'opus', hasAudio: true, sizeEstimated: false },
  { optionId: 'mp4720', container: 'mp4', height: 720, width: 1280, videoCodec: 'h264', audioCodec: 'aac', hasAudio: true, sizeEstimated: false },
  { optionId: 'mp41080', container: 'mp4', height: 1080, width: 1920, videoCodec: 'h264', audioCodec: 'aac', hasAudio: true, sizeEstimated: false },
];
export const handshake: HandshakeResult = {
  hostVersion: '0.1.0', engineVersion: 'fixture',
  dependencies: [{ name: 'ffmpeg', version: 'fixture', available: true }],
  capabilities: { video: true, mp3: true, networkAccess: true },
  defaultDestination: { destinationId: 'destination-a', label: 'Downloads/Dwnl' },
};
export function analysis(videoChoices = choices, hasAudio = true): Analysis {
  if (!hasAudio) videoChoices = videoChoices.map(({ audioCodec: _, ...choice }) => ({ ...choice, hasAudio: false }));
  return { analysisId: 'analysis-a', hostSessionId: 'session-a', sourceUrl: 'https://www.youtube.com/watch?v=public', expiresAt: '2099-01-01T00:00:00Z', omittedMetadata: false,
    items: [{ itemId: 'item-a', title: 'Um vídeo público', durationSeconds: 123, hasAudio, videoChoices, omittedMetadata: false }] };
}
// Items of a post, as the app describes them.
const item = (itemId: string, videoChoices: VideoChoice[], hasAudio = false): MediaItem => ({ itemId, title: 'Post público #' + itemId.replace(/\D/g, ''), hasAudio, videoChoices, omittedMetadata: false });
export const thumbnail = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
export const photo = (itemId: string, width = 1080, height = 1350, container: 'jpg' | 'png' = 'jpg'): MediaItem => item(itemId, [{ optionId: itemId + '-' + container, container, width, height, videoCodec: container === 'jpg' ? 'mjpeg' : 'png', hasAudio: false, sizeEstimated: false }]);
export const video = (itemId: string): MediaItem => item(itemId, [[1920, 1080], [1280, 720]].map(([width, height]) => ({ optionId: itemId + '-' + height, container: 'mp4', width, height, videoCodec: 'h264', audioCodec: 'aac', hasAudio: true, sizeEstimated: false })), true);
// X states no size for the clip of a GIF.
export const gif = (itemId: string): MediaItem => item(itemId, (['mp4', 'gif'] as const).map(container => ({ optionId: itemId + '-' + container, container, videoCodec: container === 'mp4' ? 'h264' : 'unknown', hasAudio: false, sizeEstimated: false })));
export const sound = (itemId: string): MediaItem => item(itemId, [], true);
export const post = (...items: MediaItem[]): Analysis => ({ ...analysis(), sourceUrl: 'https://www.instagram.com/p/public/', items });
export function response<O extends Operation>(operation: O, result: ResultByOperation[O], requestId = `req-${operation}`, hostSessionId = 'session-a'): Response {
  return { protocolVersion: 1, kind: 'response', requestId, hostSessionId, operation, result } as Response;
}
export function job(overrides: Partial<JobSnapshot> = {}): JobSnapshot {
  return { hostSessionId: 'session-a', jobId: 'job-a', startRequestId: 'req-start', sequence: 1, state: 'downloading', ...overrides };
}
export function startFailure(code: ProtocolError['code'], requestId: string): Response {
  return { protocolVersion: 1, kind: 'response', hostSessionId: 'session-a', operation: 'start', requestId, error: { code, message: code, retryable: true } };
}
