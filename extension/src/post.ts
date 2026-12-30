import { bestDesktopVideo, videoResolution, type BatchItem, type DesktopTask } from './desktop-client.js';
import type { MediaItem, MP3Bitrate, VideoChoice } from './protocol.js';
import { isPhoto, photoSize, shortQualityName } from './quality.js';

// The rules for a post's items, the same as the app window's (host/cmd/dwnl-app/frontend/model.mjs).
export type ItemKind = 'photo' | 'gif' | 'video' | 'audio';
export function itemKind(item: MediaItem): ItemKind {
  const containers = item.videoChoices.map(choice => choice.container);
  if (!containers.length) return item.hasAudio || item.audioUnknown ? 'audio' : 'video';
  if (containers.every(isPhoto)) return 'photo';
  return containers.includes('gif') ? 'gif' : 'video';
}
export function taskKind(task: Pick<DesktopTask, 'mode' | 'container'>): ItemKind {
  return task.mode === 'mp3' ? 'audio' : isPhoto(task.container) ? 'photo' : task.container === 'gif' ? 'gif' : 'video';
}
export function itemLabel(item: MediaItem, position: number): string {
  const kind = itemKind(item);
  return kind === 'audio' ? 'Som' : { photo: 'Foto ', gif: 'GIF ', video: 'Vídeo ' }[kind] + position;
}
// The choice an item opens with: a photo has only its own size, a GIF is offered
// as MP4 first, and a video above 1080p is left for the person to choose.
export function defaultChoice(item: MediaItem): VideoChoice | undefined {
  if (itemKind(item) === 'photo') return item.videoChoices[0];
  const clips = item.videoChoices.filter(choice => choice.container !== 'gif');
  // X states no size for the clip of a GIF, so there is nothing to choose by.
  return clips.length ? bestDesktopVideo(clips) ?? (itemKind(item) === 'gif' ? clips[0] : undefined) : item.videoChoices[0];
}
// The choice an item is sent with when nobody opened its options: above 1080p, the smallest.
export function itemPick(item: MediaItem): VideoChoice | undefined {
  const clips = item.videoChoices.filter(choice => choice.container !== 'gif');
  return defaultChoice(item) ?? clips.filter(videoResolution).sort((a, b) => videoResolution(a)! - videoResolution(b)!)[0] ?? clips[0];
}
export function itemDetail(item: MediaItem): string {
  const kind = itemKind(item), choice = itemPick(item);
  if (kind === 'audio') return 'MP3';
  if (!choice) return 'Indisponível';
  return kind === 'photo' ? photoSize(choice) : kind === 'gif' && !videoResolution(choice) ? 'MP4' : shortQualityName(choice);
}
// The items of an enqueueItems request, in post order. An item with neither a
// file nor sound has nothing to send.
export function postSelection(items: readonly MediaItem[], ticked: ReadonlySet<string>, bitrateKbps: MP3Bitrate): BatchItem[] {
  return items.filter(item => ticked.has(item.itemId)).flatMap((item): BatchItem[] => {
    if (itemKind(item) === 'audio') return [{ itemId: item.itemId, mode: 'mp3', bitrateKbps }];
    const choice = itemPick(item);
    return choice ? [{ itemId: item.itemId, mode: 'video', videoOptionId: choice.optionId }] : [];
  });
}
// One line in place of the options when several items go together.
export function pickSummary(items: readonly MediaItem[], ticked: ReadonlySet<string>): string {
  const picked = items.filter(item => ticked.has(item.itemId)), of = (kind: ItemKind) => picked.filter(item => itemKind(item) === kind);
  // Above 1080p only when the post offers nothing smaller.
  const above = of('video').some(item => { const choice = itemPick(item); return !!choice && (videoResolution(choice) ?? 0) > 1080; });
  const parts = ([['photo', 'foto no tamanho original', 'fotos no tamanho original'], ['video', 'vídeo em MP4', 'vídeos em MP4', above ? '' : ' até 1080p'], ['gif', 'GIF em MP4', 'GIFs em MP4'], ['audio', 'som em MP3', 'sons em MP3']] as const).flatMap(([kind, one, many, limit = '']) => {
    const count = of(kind).length;
    return count ? [(count === 1 ? one : many) + limit] : [];
  });
  const text = new Intl.ListFormat('pt-BR').format(parts);
  return text && text[0].toUpperCase() + text.slice(1) + '.';
}
// The app numbers repeated titles of one post ("Viagem #3"); the post itself goes without the number.
export function postTitle(titles: readonly string[]): string {
  const [first = '', ...others] = titles, base = (title: string) => title.replace(/ #\d+$/, '');
  return others.some(title => base(title) === base(first)) ? base(first) : first;
}
