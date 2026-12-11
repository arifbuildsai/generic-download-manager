/** GDM categories: file type -> category & subfolder (like IDM's categories). */
import path from "path";

export interface CategoryDef {
  name: string;
  folder: string;
  extensions: string[];
}

export const CATEGORIES: CategoryDef[] = [
  {
    name: "Compressed",
    folder: "Compressed",
    extensions: [".zip", ".rar", ".7z", ".gz", ".bz2", ".xz", ".tar", ".iso", ".cab"],
  },
  {
    name: "Documents",
    folder: "Documents",
    extensions: [".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".txt", ".epub", ".mobi"],
  },
  {
    name: "Executable",
    folder: "Programs",
    extensions: [".exe", ".msi", ".msix", ".apk", ".appx", ".bat", ".cmd", ".jar"],
  },
  {
    name: "Music",
    folder: "Music",
    extensions: [".mp3", ".flac", ".wav", ".aac", ".ogg", ".m4a", ".wma", ".opus"],
  },
  {
    name: "Video",
    folder: "Video",
    extensions: [".mp4", ".mkv", ".avi", ".mov", ".webm", ".flv", ".wmv", ".ts", ".m4v", ".mpg", ".mpeg"],
  },
  {
    name: "Images",
    folder: "Images",
    extensions: [".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".svg", ".ico", ".tiff"],
  },
];

export function categorize(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  const hit = CATEGORIES.find((c) => c.extensions.includes(ext));
  return hit ? hit.folder : "Other";
}
