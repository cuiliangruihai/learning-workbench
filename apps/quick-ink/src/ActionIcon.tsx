import {
  Check,
  ClipboardCopy,
  Copy,
  Download,
  Eraser,
  Eye,
  EyeOff,
  Grid,
  Highlighter,
  Image,
  Lock,
  Monitor,
  Redo2,
  ScanText,
  Sparkles,
  Trash2,
  Undo2,
} from 'lucide-react';
import type { QuickInkActionId } from './types';

export function renderQuickInkActionIcon(id: QuickInkActionId, size = 15) {
  switch (id) {
    case 'copy-image-hide':
      return <ClipboardCopy size={size} aria-hidden="true" />;
    case 'copy-image':
      return <Copy size={size} aria-hidden="true" />;
    case 'copy-image-clear-hide':
      return <Sparkles size={size} aria-hidden="true" />;
    case 'copy-image-transparent':
      return <Image size={size} aria-hidden="true" />;
    case 'ocr-copy':
    case 'ocr-copy-hide':
      return <ScanText size={size} aria-hidden="true" />;
    case 'save-png':
      return <Download size={size} aria-hidden="true" />;
    case 'pen-highlight':
      return <Highlighter size={Math.max(10, size - 4)} aria-hidden="true" />;
    case 'eraser':
      return <Eraser size={size} aria-hidden="true" />;
    case 'undo':
      return <Undo2 size={size} aria-hidden="true" />;
    case 'redo':
      return <Redo2 size={size} aria-hidden="true" />;
    case 'clear':
      return <Trash2 size={size} aria-hidden="true" />;
    case 'toggle-paper':
      return <Grid size={size} aria-hidden="true" />;
    case 'toggle-tablet-lock':
      return <Lock size={size} aria-hidden="true" />;
    case 'screen-annotate':
      return <Monitor size={size} aria-hidden="true" />;
    case 'toggle-screen-underlay':
      return <Eye size={size} aria-hidden="true" />;
    case 'hide':
      return <EyeOff size={size} aria-hidden="true" />;
    case 'pen-ink':
    case 'pen-blue':
    case 'pen-red':
      return null;
    default:
      return <Check size={size} aria-hidden="true" />;
  }
}
