import {
  BarChart3,
  BookOpen,
  Boxes,
  Brain,
  Code2,
  Copy,
  Cpu,
  FileText,
  FolderOpen,
  FolderPlus,
  Globe,
  Image,
  Move,
  PenLine,
  Rocket,
  Search,
  Server,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
  Zap,
  type LucideIcon,
} from "lucide-react";

export function skillIcon(icon: string): LucideIcon {
  switch (icon) {
    case "globe":
      return Globe;
    case "code":
      return Code2;
    case "pen":
      return PenLine;
    case "chart":
      return BarChart3;
    case "book":
      return BookOpen;
    case "wrench":
      return Wrench;
    case "bolt":
      return Zap;
    default:
      return Sparkles;
  }
}

export function toolIcon(tool: string): LucideIcon {
  switch (tool) {
    case "web_search":
    case "open_preview":
    case "browser_action":
      return Globe;
    case "image_search":
      return Search;
    case "generate_image":
      return Image;
    case "fetch_url":
      return FileText;
    case "list_files":
      return FolderOpen;
    case "read_attachment":
    case "read_file":
      return FileText;
    case "write_file":
      return PenLine;
    case "edit_file":
      return PenLine;
    case "create_directory":
      return FolderPlus;
    case "delete_path":
      return Trash2;
    case "move_path":
      return Move;
    case "copy_path":
      return Copy;
    case "search_files":
      return Search;
    case "run_command":
      return Terminal;
    case "launch_app":
      return Rocket;
    case "remember":
      return Brain;
    default:
      return Wrench;
  }
}

export function providerIcon(provider: string): LucideIcon {
  if (provider === "ollama") return Boxes;
  if (provider === "llamacpp") return Cpu;
  return Server;
}
