export type ProviderId = "lmstudio" | "ollama" | "openai" | "llamacpp";

export interface ModelConfig {
  id: string;
  label: string;
  provider: ProviderId;
  baseUrl: string;
  model: string;
  modelPath?: string;
  fourBit?: boolean;
  basaltPath?: string;
  apiKey: string;
  hasApiKey?: boolean;
  contextWindow: number;
  vision?: boolean;
  imageGenerationModel?: string;
  createdAt: number;
}

export interface HardwareInfo {
  suggestion: string;
  cpu: { model: string; logicalCores: number };
  memory: { totalBytes: number; availableBytes: number };
  gpus: Array<{
    name: string;
    vendor: string;
    totalMemoryBytes: number | null;
    availableMemoryBytes: number | null;
    source: string;
  }>;
  gpuDetection: string;
  checkedAt: string;
}

export interface SkillPreview {
  token: string;
  name: string;
  description: string;
  source: string;
  files: {path:string; bytes:number; sha256:string; text?:string}[];
}

export interface SkillInstall {
  token:string;
  enabled:boolean;
  project?:string;
  replaceId?:string;
}

export interface Skill {
  project?:string;
  fingerprints?:[string,string][];
  id: string;
  name: string;
  description: string;
  instructions: string;
  icon: string;
  enabled: boolean;
  builtin: boolean;
  createdAt?: number;
  source?: string;
}

export interface WebSettings {
  provider: "duckduckgo" | "bing" | "searxng" | "brave" | "tavily";
  searxngUrl: string;
  apiKey: string;
  hasApiKey?: boolean;
  maxResults: number;
}

export interface ToolsSettings {
  webSearch: boolean;
  fetchUrl: boolean;
  files: boolean;
  shell: boolean;
  workspace: string;
  shellTimeoutSec: number;
}

export type PermissionMode = "strict" | "smart" | "turbo";

export interface AgentSettings {
  maxSteps: number;
  temperature: number;
  historyMessages: number;
  thinking: boolean;
  permissionMode: PermissionMode;
}

export interface MemorySettings {
  enabled: boolean;
}

export interface MemoryItem {
  id: string;
  text: string;
  createdAt: number;
  updatedAt: number;
  source: "chat" | "manual";
  threadId: string | null;
}

export interface Settings {
  version: number;
  profile: { systemPrompt: string };
  ui: { showReasoning: boolean };
  web: WebSettings;
  tools: ToolsSettings;
  agent: AgentSettings;
  memory: MemorySettings;
  models: ModelConfig[];
  skills: Skill[];
}

declare global {
  interface Window {
    forgeDesktop?: {
      platform?: string;
      hello(action:'status'|'enable'|'disable'): Promise<{available:boolean;enabled:boolean;error?:boolean}>;
      transfer(kind: string,password: string,restore: boolean): Promise<string | undefined>;
      bootReady(): void;
      update(action: "state" | "check" | "install" | "cancel" | "setup" | "open"): Promise<UpdateState>;
      onUpdate(fn: (value: UpdateState) => void): () => void;
      startTerminal(id:string, cwd:string, cols:number, rows:number):Promise<void>;
      terminalInput(id:string, data:string|number|null, rows?:number):void;
      onTerminalOutput(callback:(id:string,text:string)=>void):()=>void;
      selectSkillFolder?(): Promise<{folder:string; files:{path:string; contentBase64:string}[]} | null>;
      selectDirectory(defaultPath?: string): Promise<string | null>;
      notifyBackground(payload: { title: string; body: string }): void;
      selectModelFile(pack?:"basalt"): Promise<string | null>;
      account(action: string, input?: Record<string, string>): Promise<import("./account").AccountReply>;
      readPreference(key: string): string | null;
      writePreference(key: string, value: string | null): void;
      closeThreadPreviews(id: string): Promise<void>;
      openPreview(id: string, url: string, threadId?: string): Promise<{ ok: boolean; output: string; title?: string }>;
      closePreview(id: string): Promise<void>;
      previewInfo(id: string): Promise<{url:string; title:string; back:boolean; forward:boolean} | null>;
      navigatePreview(id: string, direction: "back" | "forward"): Promise<void>;
      reloadPreview(id: string): Promise<{ ok: boolean; output: string; title?: string }>;
      previewFrame(id: string): Promise<string>;
      setPreviewBounds(id: string | null, bounds: { x: number; y: number; width: number; height: number } | null): Promise<boolean>;
      previewAction(id: string, url: string, request: { action: string; selector?: string; value?: string; direction?: string }): Promise<{ ok: boolean; output: string }>;
    };
  }
}

export interface ThreadSummary {
  interrupted?: boolean;
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  modelId: string | null;
  messageCount: number;
  preview: string;
}

export interface Usage {
  prompt: number;
  completion: number;
  total: number;
}

export interface BasePart {
  id: string;
  startedAt: number;
  finishedAt?: number;
}

export interface ReasoningPart extends BasePart {
  type: "reasoning";
  text: string;
}

export interface TextPart extends BasePart {
  type: "text";
  text: string;
}

export interface ToolPart extends BasePart {
  type: "tool";
  tool: string;
  label: string;
  title: string;
  callId?: string | null;
  input: Record<string, unknown>;
  status: "preparing" | "waiting" | "running" | "done" | "error" | "denied";
  output: string;
  progress?: {
    file?: string;
    added?: number;
    removed?: number;
    preview?: string;
    previewTruncated?: boolean;
  };
  data?: {
    results?: SearchResult[];
    cached?: boolean;
    provider?: string;
    url?: string;
    title?: string;
    path?: string;
    bytes?: number;
    mode?: string;
    added?: number;
    removed?: number;
    lines?: number;
    replacements?: number;
    from?: string;
    to?: string;
    kind?: string;
    denied?: boolean;
    matches?: Array<{ path: string; line: number; text: string }>;
    files?: number;
    exitCode?: number | null;
    timedOut?: boolean;
    memoryId?: string;
    text?: string;
    duplicate?: boolean;
    target?: string;
    pid?: number | null;
    previewUrl?: string;
    previewId?: string;
    imageUrl?: string;
    imageId?: string;
  };
}

export type Part = ReasoningPart | TextPart | ToolPart;

export interface UploadProgress {
  name: string;
  size: number;
  loaded: number;
  cancel: () => void;
}

export interface Attachment {
  id?: string | null;
  name: string;
  mimeType: string;
  size: number;
  url?: string;
  text?: string;
  dataUrl?: string;
}

export interface ChatMessage {
  incomplete?: boolean;
  id: string;
  parentId: string | null;
  role: "user" | "assistant";
  content: string;
  attachments?: Attachment[];
  createdAt: number;
  status: "done" | "streaming" | "error" | "aborted";
  modelId?: string;
  parts?: Part[];
  usage?: Usage | null;
  error?: string | null;
  notice?: string | null;
  finishedAt?: number;
}

export interface Thread {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  modelId: string | null;
  workspace?: string | null;
  activeLeafId: string | null;
  permissions?: { allowTools?: string[] };
  messages: Record<string, ChatMessage>;
}

export interface PermissionRequest {
  id: string;
  tool: string;
  label: string;
  title: string;
  input: Record<string, unknown>;
}

export type PermissionDecision = "allow_once" | "allow_always" | "deny";

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  defaultBaseUrl: string;
}

export interface Bootstrap {
  version: string;
  settings: Settings;
  threads: ThreadSummary[];
  runningThreadIds: string[];
  workspace: string;
  providers: ProviderInfo[];
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  image?: string;
  imageUrl?: string;
  thumbnailUrl?: string;
  localUrl?: string;
  credit?: string;
  pageUrl?: string;
}

export interface DiscoveredModel {
  id: string;
  label: string;
  meta?: string;
}

export interface ModelPullProgress {
  status?: string;
  completed?: number;
  total?: number;
  error?: string;
  filePath?: string;
  sha256?: string;
}

export interface SearchResponse {
  provider: string;
  query: string;
  results: SearchResult[];
}

export type StreamEvent =
  | {
      type: "start";
      data: { thread: Thread; userMessageId: string; assistantMessageId: string };
    }
  | { type: "status"; data: { label: string } }
  | { type: "part"; data: { messageId: string; index: number; part: Part } }
  | { type: "delta"; data: { messageId: string; index: number; delta: string } }
  | { type: "usage"; data: { usage: Usage } }
  | { type: "permission"; data: { request: PermissionRequest } }
  | { type: "browser_action"; data: { id: string; action: { action: string; selector?: string; value?: string; direction?: string } } }
  | { type: "message"; data: { message: ChatMessage } }
  | { type: "done"; data: { thread: Thread } }
  | { type: "error"; data: { message: string } };

export interface UpdateState {
  phase: "disabled" | "idle" | "checking" | "current" | "available" | "notice" | "full" | "downloading" | "ready" | "error" | "rollback" | "limited" | "unavailable" | "saved";
  preview?: boolean;
  tagOnly?: boolean;
  retryAt?: number;
  version?: string;
  notes?: string;
  percent?: number;
}
