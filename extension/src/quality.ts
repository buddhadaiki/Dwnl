import type { VideoChoice } from './protocol.js';

// Same names as the desktop app (and the engine's namedSize): people know
// resolutions from TVs and phones; codecs and containers stay internal, since
// every video is saved as MP4. A 1920×800 crop is 1080p, like a 1080×1920 Short.
export function qualityName(choice: VideoChoice): string {
  const sides = [choice.width, choice.height].filter((n): n is number => n !== undefined && n > 0);
  if (!sides.length) return 'Qualidade padrão';
  const size = sides.length === 2 ? Math.max(Math.min(...sides), Math.max(...sides) * 9 / 16) : sides[0];
  if (size >= 2160) return '4K';
  if (size >= 1440) return '1440p';
  if (size >= 1080) return '1080p Full HD';
  if (size >= 720) return '720p HD';
  return `${Math.round(size)}p`;
}

// Tiles have room for the resolution only: "1080p", as the app's own chips.
export function shortQualityName(choice: VideoChoice): string { return qualityName(choice).replace(/ (Full )?HD$/, ''); }

export const isPhoto = (container?: string): boolean => container === 'jpg' || container === 'png';
export function photoSize(choice: VideoChoice): string {
  return choice.width && choice.height ? `${choice.width} × ${choice.height}` : 'Tamanho original';
}
// A photo goes by its size and file type, a .gif by its file, a video by its resolution.
export function choiceName(choice: VideoChoice): string {
  if (choice.container === 'gif') return 'GIF (arquivo .gif)';
  return isPhoto(choice.container) ? `${photoSize(choice)} · ${choice.container.toUpperCase()}` : qualityName(choice);
}

// Same units as the desktop app's bytes(): binary steps, one decimal under 10.
export function sizeName(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let amount = bytes / 1024, unit = 0;
  while (amount >= 1024 && unit < units.length - 1) { amount /= 1024; unit++; }
  return `${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: amount < 10 ? 1 : 0 }).format(amount)} ${units[unit]}`;
}
