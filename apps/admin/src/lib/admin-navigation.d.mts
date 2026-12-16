export type AdminSection = "media-library" | "site-settings" | "integrations" | "integration-tarifnik" | "integration-dadata" | "integration-telegram" | "integration-metrika" | "overview" | "publication" | "preview" | "templates" | "block-passports" | "pages" | "tariffs" | "tariffs-import" | "cities" | "cities-import" | "leads" | "redirects" | "variables" | "seo-templates" | "seo-sitemap" | "seo-robots" | "audit" | "trash" | "news" | "news-categories" | "pages-news" | "pages-not-found"
export type AdminNavigationIcon = "news" | "home" | "publication" | "preview" | "tariffs" | "cities" | "catalog" | "import" | "leads" | "redirects" | "variables" | "seo" | "sitemap" | "robots" | "audit" | "trash"

export interface AdminNavigationItem {
  id: AdminSection | "tariffs" | "cities" | "seo"
  label: string
  href: string
  icon: AdminNavigationIcon
  children?: AdminNavigationItem[]
}

export interface SidebarShortcutEvent {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
  targetTag?: string
  contentEditable?: boolean
}

export const ADMIN_SIDEBAR_STORAGE_KEY: "admin:sidebar-expanded"
export const ADMIN_GROUPS_STORAGE_KEY: "admin:navigation-groups"
export const adminNavigation: AdminNavigationItem[]
export function activeNavigationGroup(items: AdminNavigationItem[], active: AdminSection): string | null
export function isNavigationItemActive(item: AdminNavigationItem, active: AdminSection): boolean
export function shouldToggleSidebar(event: SidebarShortcutEvent): boolean
export function readStoredSidebarExpanded(value: string | null): boolean | null
export function readStoredGroups(value: string | null, allowedGroups: string[]): string[]
