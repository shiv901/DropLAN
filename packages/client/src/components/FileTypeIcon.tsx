import type { JSX } from 'react';
import {
  FileArchive,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  Image,
  Music,
  Paperclip,
  type LucideIcon,
} from 'lucide-react';

interface IconSpec {
  Icon: LucideIcon;
  tone: string;
}

const EXT_MAP: Record<string, IconSpec> = {
  pdf: { Icon: FileText, tone: 'file-badge--doc' },
  doc: { Icon: FileText, tone: 'file-badge--doc' },
  docx: { Icon: FileText, tone: 'file-badge--doc' },
  txt: { Icon: FileText, tone: 'file-badge--doc' },
  md: { Icon: FileText, tone: 'file-badge--doc' },
  xls: { Icon: FileSpreadsheet, tone: 'file-badge--sheet' },
  xlsx: { Icon: FileSpreadsheet, tone: 'file-badge--sheet' },
  csv: { Icon: FileSpreadsheet, tone: 'file-badge--sheet' },
  ppt: { Icon: FileSpreadsheet, tone: 'file-badge--sheet' },
  pptx: { Icon: FileSpreadsheet, tone: 'file-badge--sheet' },
  jpg: { Icon: Image, tone: 'file-badge--image' },
  jpeg: { Icon: Image, tone: 'file-badge--image' },
  png: { Icon: Image, tone: 'file-badge--image' },
  gif: { Icon: Image, tone: 'file-badge--image' },
  webp: { Icon: Image, tone: 'file-badge--image' },
  heic: { Icon: Image, tone: 'file-badge--image' },
  svg: { Icon: Image, tone: 'file-badge--image' },
  mp4: { Icon: Film, tone: 'file-badge--video' },
  mov: { Icon: Film, tone: 'file-badge--video' },
  avi: { Icon: Film, tone: 'file-badge--video' },
  mkv: { Icon: Film, tone: 'file-badge--video' },
  mp3: { Icon: Music, tone: 'file-badge--audio' },
  m4a: { Icon: Music, tone: 'file-badge--audio' },
  wav: { Icon: Music, tone: 'file-badge--audio' },
  flac: { Icon: Music, tone: 'file-badge--audio' },
  zip: { Icon: FileArchive, tone: 'file-badge--archive' },
  rar: { Icon: FileArchive, tone: 'file-badge--archive' },
  '7z': { Icon: FileArchive, tone: 'file-badge--archive' },
  tar: { Icon: FileArchive, tone: 'file-badge--archive' },
  gz: { Icon: FileArchive, tone: 'file-badge--archive' },
  js: { Icon: FileCode2, tone: 'file-badge--code' },
  ts: { Icon: FileCode2, tone: 'file-badge--code' },
  json: { Icon: FileCode2, tone: 'file-badge--code' },
};

export function FileTypeIcon({ name, size = 18 }: { name: string; size?: number }): JSX.Element {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const spec = EXT_MAP[ext] ?? { Icon: Paperclip, tone: 'file-badge--default' };
  const { Icon, tone } = spec;
  return (
    <span className={`file-badge ${tone}`} aria-hidden="true">
      <Icon size={size} strokeWidth={1.9} />
    </span>
  );
}
