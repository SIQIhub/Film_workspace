export type SkillSort = "popular" | "new" | "updated";
export type SkillScope = "public" | "mine" | "created" | "favorites";
export type SkillMediaType = "image" | "video";
export type SkillAgentMode = "auto" | "manual";

export type SkillShowcaseMedia = {
  type: SkillMediaType;
  showcaseUri: string;
  showcaseUrl: string;
};

export type Skill = {
  skillId: string;
  skillName: string;
  description: string;
  instruction?: string;
  versionId: string;
  version: string;
  contentHash: string;
  fileCount: number;
  totalBytes: number;
  sourceType: "builtin" | "markdown" | "zip" | "github" | string;
  sourceUrl: string;
  sourceRef: string;
  sourceSubdir: string;
  sourceCommit: string;
  syncStatus: "synced" | "failed" | "syncing" | string;
  syncError?: string;
  autoUpdate: boolean;
  lastCheckedAt?: string;
  lastSyncedAt?: string;
  status: number;
  markdownUrl: string;
  createdAt: string;
  updatedAt: string;
  source: number;
  tag: string;
  sortWeight: number;
  isPrivate: boolean;
  likeCount: number;
  isLike: boolean;
  ownerUid: string;
  effectiveUser: { name: string; avatarUrl: string; uid: string };
  originalSkillId: string | null;
  showcaseMedia: SkillShowcaseMedia[];
  addedCount: number;
  isTest: boolean;
  extraInfo: string;
  isAdded: boolean;
  isOwner: boolean;
  isBuiltin?: boolean;
  isOverridden?: boolean;
  faces?: string[];
  libraryCategoryId?: string;
  agentMode?: SkillAgentMode;
};

export type AddedSkillReference = Pick<
  Skill,
  | "skillId"
  | "skillName"
  | "description"
  | "versionId"
  | "version"
  | "tag"
  | "isLike"
  | "isAdded"
  | "isOwner"
  | "libraryCategoryId"
  | "agentMode"
>;

export type SkillRecommendationItem = {
  skillId: string;
  skillName: string;
  description: string;
  tag: string;
  reason: string;
  isAdded: boolean;
};

export type SkillRecommendationIndustry = {
  industryId: string;
  name: string;
  description: string;
  icon: string;
  skills: SkillRecommendationItem[];
  installedCount: number;
};

export type SkillRecommendationList = {
  industries: SkillRecommendationIndustry[];
  installedTotal: number;
};

export type SkillRecommendationInstallResult = {
  industryId: string;
  installed: string[];
  skipped: string[];
};

export type SkillCategory = { value: string; label: string; count?: number };

export type SkillLibraryCategory = {
  id: string;
  name: string;
  scope: "personal" | "platform";
  count: number;
};

export type SkillLibraryCategoryList = {
  categories: SkillLibraryCategory[];
  totalCount: number;
  uncategorizedCount: number;
};

export type SkillLibraryCategoryMutationInput = {
  name: string;
  scope?: "personal" | "platform";
};

export type SkillPreset = {
  presetId: string;
  name: string;
  scene: string;
  skillIds: string[];
  rationale: string;
  source: string;
  evidence: string;
  upgrade: string;
};

export type SkillList = {
  skills: Skill[];
  totalCount: number;
  hasMore: boolean;
  nextOffset: number;
  page: number;
  pageSize: number;
  categories: SkillCategory[];
};

export type ListSkillsInput = {
  platformRootId?: string;
  platformCategoryId?: string;
  platformUncategorized?: boolean;
  page?: number;
  pageSize?: number;
  scope?: SkillScope;
  sourceFilter?: "all" | "builtin" | "custom";
  sort?: SkillSort;
  search?: string;
  tag?: string;
  libraryCategoryId?: string;
  libraryUncategorized?: boolean;
};

export type SkillMutationInput = {
  skillName: string;
  description: string;
  instruction?: string;
  tag: string;
  isPrivate: boolean;
  markdownUrl: string;
  showcaseMedia: SkillShowcaseMedia[];
  extraInfo: string;
};

export type SkillInfoInput = Omit<SkillMutationInput, "instruction" | "isPrivate">;

export type SkillPackageFile = {
  path: string;
  kind: "markdown" | "code" | "text" | "image" | "video" | "audio" | "binary" | string;
  mimeType: string;
  size: number;
  sha256: string;
};

export type SkillPackageFileContent = {
  file: SkillPackageFile;
  content: string;
  binary: boolean;
  rawUrl?: string;
};

export type SkillFileSearchResult = { path: string; line: number; snippet: string };

export type InstallSkillUploadInput = {
  file: File;
  sourceType?: "markdown" | "zip";
  name?: string;
  description?: string;
  tag?: string;
  isPrivate?: boolean;
};

export type InstallGitHubSkillInput = {
  url: string;
  ref?: string;
  subdir?: string;
  tag?: string;
  isPrivate?: boolean;
  autoUpdate?: boolean;
};

export type SkillGitHubCandidate = {
  subdir: string;
  name: string;
};

export type SkillGitHubDiscovery = {
  sourceUrl: string;
  sourceRef: string;
  sourceCommit: string;
  skills: SkillGitHubCandidate[];
};

export type SkillFileOperationInput =
  | { op: "write"; path: string; content: string; binaryBase64?: string }
  | { op: "rename"; path: string; to: string }
  | { op: "delete"; path: string };

export type SaveSkillFilesInput = {
  baseVersionId: string;
  operations: SkillFileOperationInput[];
};

export type SaveSkillFilesResult = { skill: Skill; files: SkillPackageFile[]; changed: boolean };

export type SkillWorkbenchApi = {
  getSkill: (id: string) => Promise<{ skill: Skill }>;
  listFiles: (id: string) => Promise<{ files: SkillPackageFile[] }>;
  getFile: (id: string, path: string) => Promise<{ file: SkillPackageFileContent }>;
  saveFiles: (id: string, input: SaveSkillFilesInput) => Promise<SaveSkillFilesResult>;
  rawURL: (id: string, path: string) => string;
};

export const SKILL_VERSION_CONFLICT_REASON = "skill_version_conflict";

export class SkillApiError extends Error {
  readonly status: number;
  readonly reason?: string;
  readonly details?: Record<string, unknown>;

  constructor(message: string, options: { status?: number; reason?: string; details?: Record<string, unknown> } = {}) {
    super(message);
    this.name = "SkillApiError";
    this.status = options.status ?? 400;
    this.reason = options.reason;
    this.details = options.details;
  }
}

export type CurationCategory = { id: string; rootTag: string; name: string; sortOrder: number; enabled: boolean };
export type CurationRoot = { id: string; name: string; iconKey: string; sortOrder: number; enabled: boolean };
export type SkillCuration = {
  enabled: boolean;
  revision: number;
  categories: CurationCategory[];
  assignments: { skillId: string; categoryId: string }[];
  roots?: CurationRoot[];
  rootAssignments?: { skillId: string; rootId: string }[];
};
export type CurationChange =
  | { enabled: boolean }
  | { category: CurationCategory }
  | { root: CurationRoot }
  | { assignment: { skillId: string; categoryIds: string[]; rootId?: string } };
