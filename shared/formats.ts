export const documentFormats = ["pdf", "ppt", "pptx", "doc", "docx", "txt", "md", "markdown"] as const;
export type DocumentFormat = typeof documentFormats[number];
export type ConversionEngine = "pdf" | "powerpoint" | "word" | "libreoffice" | "browser";
export const documentAccept = documentFormats.map(x => `.${x}`).join(",");
export const documentFormatLabel = "PDF、PPT、Word、TXT 或 Markdown";
export const presentationFormat = (format?: string) => format === "ppt" || format === "pptx";
export const textFormat = (format?: string) => ["txt", "md", "markdown"].includes(format || "");
export function supportedDocument(name: string) { return documentFormats.includes(name.toLowerCase().split(".").at(-1) as DocumentFormat); }
export function stripDocumentExtension(name: string) { return name.replace(new RegExp(`\\.(${documentFormats.join("|")})$`, "i"), ""); }
export function pageNumberLabel(format?: string) { return presentationFormat(format) ? "幻灯片页码" : format && format !== "pdf" ? "文档阅读页码" : "PDF 物理页码"; }
