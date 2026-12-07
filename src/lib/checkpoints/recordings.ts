export const checkpointRecordingSeconds = 300;

export function checkpointRecordingUrl(id: string, item: string, recording: string) {
  return `/api/checkpoints/${encodeURIComponent(id)}/recordings/${encodeURIComponent(item)}?v=${encodeURIComponent(recording)}`;
}
