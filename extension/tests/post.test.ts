import { describe, expect, it } from 'vitest';
import { itemDetail, itemKind, itemLabel, itemPick, pickSummary, postSelection, postTitle, taskKind } from '../src/post.js';
import type { MediaItem, VideoChoice } from '../src/protocol.js';
import { gif, photo, sound, video } from './fixtures.js';

const clip = (optionId: string, width?: number, height?: number): VideoChoice => ({ optionId, container: 'mp4', ...(width ? { width } : {}), ...(height ? { height } : {}), videoCodec: 'h264', hasAudio: false, sizeEstimated: false });
const nothing: MediaItem = { ...sound('item-9'), hasAudio: false };
const post = [photo('item-1'), video('item-2'), gif('item-3'), sound('item-4')];
const all = new Set(post.map(item => item.itemId));
describe('items of a post', () => {
  it('names each item by its kind and its place in the post', () => {
    expect(post.map(itemKind)).toEqual(['photo', 'video', 'gif', 'audio']);
    expect(post.map((item, index) => itemLabel(item, index + 1))).toEqual(['Foto 1', 'Vídeo 2', 'GIF 3', 'Som']);
    expect(itemKind({ ...sound('item-1'), hasAudio: false, audioUnknown: true })).toBe('audio');
    expect(itemKind(nothing)).toBe('video');
  });
  it('says what each item is saved as', () => {
    expect(post.map(itemDetail)).toEqual(['1080 × 1350', '1080p', 'MP4', 'MP3']);
    const { width: _, height: __, ...bare } = photo('item-1').videoChoices[0];
    expect(itemDetail({ ...photo('item-1'), videoChoices: [bare] })).toBe('Tamanho original');
    expect(itemDetail(nothing)).toBe('Indisponível');
  });
  it('picks photos whole, videos up to 1080p and GIFs as MP4', () => {
    expect(postSelection(post, all, 192)).toEqual([
      { itemId: 'item-1', mode: 'video', videoOptionId: 'item-1-jpg' },
      { itemId: 'item-2', mode: 'video', videoOptionId: 'item-2-1080' },
      { itemId: 'item-3', mode: 'video', videoOptionId: 'item-3-mp4' },
      { itemId: 'item-4', mode: 'mp3', bitrateKbps: 192 },
    ]);
  });
  // The 1080p limit is for videos: a 12 MP photo has no smaller choice to fall back to.
  it('takes a photo whatever its size', () => {
    expect(itemPick(photo('item-1', 4000, 3000))?.optionId).toBe('item-1-jpg');
  });
  it('takes the smallest video when all are above 1080p, and the first when none tells its size', () => {
    expect(itemPick({ ...video('item-1'), videoChoices: [clip('4k', 3840, 2160), clip('1440', 2560, 1440)] })?.optionId).toBe('1440');
    expect(itemPick({ ...video('item-1'), videoChoices: [clip('a'), clip('b')] })?.optionId).toBe('a');
  });
  it('takes the .gif only when the post offers nothing else', () => {
    expect(itemPick({ ...gif('item-1'), videoChoices: gif('item-1').videoChoices.filter(choice => choice.container === 'gif') })?.optionId).toBe('item-1-gif');
  });
  it('sends only what is ticked, in post order, and never an item with nothing to download', () => {
    expect(postSelection(post, new Set(['item-4', 'item-1', 'gone']), 320).map(item => item.itemId)).toEqual(['item-1', 'item-4']);
    expect(postSelection([nothing], new Set(['item-9']), 192)).toEqual([]);
  });
  it('sums up how the ticked items are saved', () => {
    const of = (...items: MediaItem[]) => pickSummary(items.map((item, index) => ({ ...item, itemId: 'item-' + index })), new Set(items.map((_, index) => 'item-' + index)));
    expect(of(photo('a'), photo('b'), video('c'), video('d'), gif('e'), sound('f'))).toBe('Fotos no tamanho original, vídeos em MP4 até 1080p, GIF em MP4 e som em MP3.');
    expect(of(photo('a'), video('b'))).toBe('Foto no tamanho original e vídeo em MP4 até 1080p.');
    expect(of(gif('a'), gif('b'))).toBe('GIFs em MP4.');
    expect(of({ ...video('a'), videoChoices: [clip('4k', 3840, 2160)] })).toBe('Vídeo em MP4.');
    expect(pickSummary(post, new Set())).toBe('');
  });
  it('drops the item number from a post title, but not from a title that has its own', () => {
    expect(postTitle(['Viagem #1', 'Viagem #2'])).toBe('Viagem');
    expect(postTitle(['Viagem #1', 'Som original'])).toBe('Viagem #1');
    expect(postTitle(['Dia #1'])).toBe('Dia #1');
    expect(postTitle([])).toBe('');
  });
  it('reads the kind of a queued download from its container, and an unknown one from its format', () => {
    expect((['jpg', 'png', 'gif', 'webp', undefined] as const).map(container => taskKind({ mode: 'video', container }))).toEqual(['photo', 'photo', 'gif', 'video', 'video']);
    expect(taskKind({ mode: 'mp3' })).toBe('audio');
  });
});
