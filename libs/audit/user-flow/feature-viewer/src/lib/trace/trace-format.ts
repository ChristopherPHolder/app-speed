import type { ResourceType, WorkType } from './trace-report';

export const RESOURCE_LABEL: Record<ResourceType, string> = {
  html: 'HTML',
  script: 'Scripts',
  style: 'CSS',
  image: 'Images',
  font: 'Fonts',
  other: 'Other',
};

export const RESOURCE_COLOR: Record<ResourceType, string> = {
  html: 'var(--ui-resource-html)',
  script: 'var(--ui-resource-script)',
  style: 'var(--ui-resource-style)',
  image: 'var(--ui-resource-image)',
  font: 'var(--ui-resource-font)',
  other: 'var(--ui-resource-other)',
};

export const WORK_LABEL: Record<WorkType, string> = {
  scripting: 'Scripting',
  rendering: 'Rendering',
  painting: 'Painting',
  loading: 'Loading',
  system: 'System',
};

export const WORK_COLOR: Record<WorkType, string> = {
  scripting: RESOURCE_COLOR.script,
  rendering: RESOURCE_COLOR.style,
  painting: RESOURCE_COLOR.image,
  loading: RESOURCE_COLOR.html,
  system: RESOURCE_COLOR.other,
};

export const formatDuration = (ms: number): string => {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  if (ms >= 100) return `${Math.round(ms)} ms`;
  return `${ms.toFixed(ms >= 10 ? 1 : 2)} ms`;
};

export const formatTime = (ms: number): string => `${(ms / 1000).toFixed(2)} s`;

export const formatBytes = (bytes: number): string => {
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} kB`;
  return `${bytes} B`;
};

/** The file name of a URL, or its host when the path has none. */
export const fileName = (url: string): string => {
  const { pathname, hostname } = new URL(url);
  const name = pathname.split('/').filter(Boolean).at(-1);
  return name ? decode(name) : hostname;
};

export const hostName = (url: string): string => new URL(url).hostname;

const decode = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** A label that starts further to the right would not fit on the axis. */
const LAST_TICK = 92;

/** Round times between two points of the axis, about `count` of them, and their position in percent. */
export const axisTicks = (from: number, to: number, count: number): { left: number; label: string }[] => {
  const roughStep = (to - from) / count;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const step =
    [1, 2, 5, 10].map((factor) => factor * magnitude).find((candidate) => candidate >= roughStep) ?? roughStep;
  const digits = (unit: number) => Math.max(0, -Math.floor(Math.log10(unit) + 1e-9));
  return Array.from({ length: Math.floor(to / step + 1e-9) - Math.ceil(from / step - 1e-9) + 1 }, (_, index) => {
    const at = (Math.ceil(from / step - 1e-9) + index) * step;
    const label =
      at === 0
        ? '0 s'
        : step >= 100
          ? `${(at / 1000).toFixed(digits(step / 1000))} s`
          : `${at.toFixed(digits(step))} ms`;
    return { left: ((at - from) / (to - from)) * 100, label };
  }).filter(({ left }) => left <= LAST_TICK);
};
