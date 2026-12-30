import {
  Archive, Braces, CodeXml, Database, File, FileAudio, FileImage, FileText,
  FileVideo, Presentation, Sheet, Terminal, X, type LucideIcon,
} from "lucide-react";
import type { Attachment } from "../types";
import { cn, formatBytes } from "../utils";

const formats: [string, LucideIcon, string][] = [
  ["pdf", FileText, "#ff8178"],
  ["doc docx odt rtf", FileText, "#7caeff"],
  ["xls xlsx ods csv tsv", Sheet, "#60d6a0"],
  ["ppt pptx odp", Presentation, "#ff996e"],
  ["zip rar 7z tar gz bz2 xz tgz", Archive, "#edbd65"],
  ["jpg jpeg png gif webp avif bmp ico heic svg", FileImage, "#c49afb"],
  ["mp3 wav m4a ogg aac flac", FileAudio, "#ed91c2"],
  ["mp4 mov mkv webm avi m4v", FileVideo, "#ad99ff"],
  ["json jsonl yaml yml toml xml ini env", Braces, "#eac36c"],
  ["db sqlite sqlite3 sql gguf", Database, "#7fd3ce"],
  ["sh bash zsh cmd bat ps1", Terminal, "#9ed680"],
  ["js jsx mjs cjs", CodeXml, "#f5d468"],
  ["ts tsx py go rs java kt cpp c h hpp cs rb swift php lua vue svelte", CodeXml, "#74baff"],
  ["html htm css scss sass less", CodeXml, "#ff9f75"],
  ["txt md markdown log", FileText, "#adc0d6"],
];

export function AttachmentCard({ file, onRemove }: {
  file: Attachment;
  onRemove?: (id: string) => void;
}) {
  const ext = file.name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() || "";
  const type = file.mimeType?.split("/")[0];
  const format = formats.find(([types]) => types.split(" ").includes(ext));
  const Icon = format?.[1] ?? (type === "image" ? FileImage : type === "text" ? FileText : File);
  const href = file.id && /^file_[0-9a-f]{16}$/.test(file.id) ? `/api/uploads/${file.id}`
    : file.dataUrl?.startsWith("data:") ? file.dataUrl : undefined;
  const className = cn("attachment-card", onRemove && "composer-attachment");
  const content = (
    <>
      <span className="attachment-card-icon" style={{ color: format?.[2] }} aria-hidden="true">
        {type === "image" && file.size <= 25 * 1024 ** 2 && href ? <img src={href} alt="" draggable={false} loading="lazy" /> : <Icon />}
        {ext && ext.length <= 5 && <span>{ext.toUpperCase()}</span>}
      </span>
      <span className="attachment-card-text">
        <span className="attachment-card-name" dir="auto">{file.name}</span>
        <span className="attachment-card-size">{formatBytes(file.size)}</span>
      </span>
    </>
  );
  if (!onRemove && href) {
    return <a className={className} href={href} download={file.name} title={`Сохранить ${file.name}`}>{content}</a>;
  }
  return (
    <div className={className} title={file.name}>
      {content}
      {onRemove && file.id && (
        <button type="button" className="composer-attachment-remove" title="Убрать вложение"
          aria-label={`Убрать ${file.name}`} onClick={() => onRemove(file.id!)}>
          <X size={14} />
        </button>
      )}
    </div>
  );
}
