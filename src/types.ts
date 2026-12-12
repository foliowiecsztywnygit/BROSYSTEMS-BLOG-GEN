export interface ClientConfig {
  clientId: string;
  clientName: string;
  clientType: string;
  location: string;
  attractionsList: string[];
  keywords: string[];
  githubRepo: string;
  destinationFolder: string;
  cronSchedule: string;
  deployWebhookUrl?: string;
  // Optional SEO overrides for fine-grained positioning
  audience?: string;
  toneNotes?: string;
  blogBasePath?: string;
}

export type SearchIntent =
  | 'informational'
  | 'commercial'
  | 'comparison'
  | 'local_guide'
  | 'troubleshooting';

export type ArticleFormatId =
  | 'guide'
  | 'comparison'
  | 'checklist'
  | 'calculator'
  | 'mistakes'
  | 'faq'
  | 'playbook'
  | 'audit'
  | 'local_itinerary';

export type OpeningHookId =
  | 'direct_number'
  | 'reader_question'
  | 'myth_bust'
  | 'operational_scene'
  | 'contrast'
  | 'quick_verdict';

export interface PublishedPostSummary {
  slug: string;
  title: string;
  date?: string;
  updatedAt?: string;
  category?: string;
  description?: string;
  sha?: string;
  fileName?: string;
}

export interface TopicCluster {
  id: string;
  pillarId: string;
  pillarName: string;
  category: string;
  topicPrompt: string;
  seedKeywords: string[];
  intent: SearchIntent;
  recommendedFormats: ArticleFormatId[];
  seasonMonths?: number[]; // 0-indexed months when this topic is especially timely
}

export interface ArticleFormatSpec {
  id: ArticleFormatId;
  name: string;
  instruction: string;
  titleGuidance: string;
}

export interface OpeningHookSpec {
  id: OpeningHookId;
  name: string;
  instruction: string;
}

export interface TopicSelection {
  cluster: TopicCluster;
  format: ArticleFormatSpec;
  openingHook: OpeningHookSpec;
  focusKeyword: string;
  selectionReason: string;
}

export interface InternalLinkTarget {
  slug: string;
  title: string;
  anchorSuggestion: string;
  urlPath: string;
}

export interface SeoBrief {
  pillarId: string;
  pillarName: string;
  clusterId: string;
  category: string;
  workingTitle: string;
  primaryKeyword: string;
  secondaryKeywords: string[];
  longTailQuestions: string[];
  searchIntent: SearchIntent;
  formatId: ArticleFormatId;
  formatName: string;
  openingHookId: OpeningHookId;
  targetAudience: string;
  uniqueAngle: string;
  h2Outline: string[];
  concreteDetailsToInclude: string[];
  internalLinks: InternalLinkTarget[];
  targetWordCount: number;
  differentiationNote: string;
}

export interface QualityReport {
  score: number; // 0-100
  passed: boolean;
  hardFailures: string[];
  warnings: string[];
  wordCount: number;
  h2Count: number;
  maxTitleSimilarity: number;
  mostSimilarTitle?: string;
}

export interface GenerateResult {
  title: string;
  description: string;
  date: string;
  slug: string;
  markdown_content: string;
  // Extended frontmatter fields (B2B + enriched B2C)
  metaTitle?: string;
  metaDescription?: string;
  category?: string;
  readTime?: string;
  updatedAt?: string;
  excerpt?: string;
  relatedSlugs?: string[];
  ctaTitle?: string;
  ctaDescription?: string;
  ctaLabel?: string;
  ctaHref?: string;
  // Internal telemetry (not written to YAML frontmatter)
  seoMeta?: {
    pillarId: string;
    clusterId: string;
    primaryKeyword: string;
    searchIntent: SearchIntent;
    formatId: ArticleFormatId;
    openingHookId: OpeningHookId;
    qualityScore: number;
    autocompleteUsed: boolean;
    internalLinksCount: number;
  };
}

export interface HistoryEntry {
  title: string;
  date: string;
  slug?: string;
  pillarId?: string;
  clusterId?: string;
  primaryKeyword?: string;
  formatId?: ArticleFormatId;
  searchIntent?: SearchIntent;
  openingHookId?: OpeningHookId;
}

export interface ClientHistory {
  [clientId: string]: HistoryEntry[];
}

export interface ClientRuntimeStatus {
  clientId: string;
  cronSchedule: string;
  lastRunAt?: string;
  lastSuccessAt?: string;
  lastPublishedSlug?: string;
  lastPublishedTitle?: string;
  lastQualityScore?: number;
  lastWebhookStatus?: string;
  lastError?: string;
  consecutiveFailures: number;
}
