export const ADMIN_SIDEBAR_STORAGE_KEY = "admin:sidebar-expanded"
export const ADMIN_GROUPS_STORAGE_KEY = "admin:navigation-groups"

export const adminNavigation = [
  { id: "overview", label: "Обзор", href: "/", icon: "home" },
  { id: "publication", label: "Публикация сайта", href: "/publication", icon: "publication" },
  { id: "preview", label: "Предпросмотр", href: "/preview", icon: "preview" },
  { id: "media-library", label: "Медиабиблиотека", href: "/media-library", icon: "catalog" },
  { id: "news", label: "Новости", href: "/news", icon: "news", children: [
    { id: "news", label: "Все новости", href: "/news", icon: "news" },
    { id: "news-categories", label: "Категории", href: "/news/categories", icon: "catalog" },
  ] },
  { id: "pages", label: "Страницы", href: "/templates", icon: "catalog", children: [
    { id: "templates", label: "Шаблоны страниц", href: "/templates", icon: "catalog" },
    { id: "pages-news", label: "Страница новостей", href: "/pages/news", icon: "news" },
    { id: "pages-not-found", label: "Страница 404", href: "/pages/not-found", icon: "catalog" },
    { id: "block-passports", label: "Паспорта блоков", href: "/templates/passports", icon: "catalog" },
  ] },
  {
    id: "tariffs",
    label: "Тарифы",
    href: "/tariffs",
    icon: "tariffs",
    children: [
      { id: "tariffs", label: "Каталог", href: "/tariffs", icon: "catalog" },
      { id: "tariffs-import", label: "Импорт", href: "/tariffs/import", icon: "import" },
    ],
  },
  {
    id: "cities",
    label: "Города",
    href: "/cities",
    icon: "cities",
    children: [
      { id: "cities", label: "Каталог", href: "/cities", icon: "catalog" },
      { id: "cities-import", label: "Импорт", href: "/cities/import", icon: "import" },
    ],
  },
  { id: "leads", label: "Заявки", href: "/leads", icon: "leads" },
  { id: "redirects", label: "Редиректы", href: "/redirects", icon: "redirects" },
  { id: "variables", label: "Переменные", href: "/variables", icon: "variables" },
  { id: "integrations", label: "Интеграции", href: "/integrations", icon: "variables", children: [
    { id: "integrations", label: "Обзор", href: "/integrations", icon: "variables" },
    { id: "integration-tarifnik", label: "Тарифник", href: "/integrations/tarifnik", icon: "variables" },
    { id: "integration-dadata", label: "DaData", href: "/integrations/dadata", icon: "variables" },
    { id: "integration-telegram", label: "Telegram", href: "/integrations/telegram", icon: "variables" },
    { id: "integration-metrika", label: "Яндекс Метрика", href: "/integrations/metrika", icon: "variables" },
  ] },
  {
    id: "seo",
    label: "SEO",
    href: "/seo/sitemap",
    icon: "seo",
    children: [
      { id: "seo-templates", label: "Шаблоны", href: "/seo/templates", icon: "seo" },
      { id: "seo-sitemap", label: "Sitemap", href: "/seo/sitemap", icon: "sitemap" },
      { id: "seo-robots", label: "Robots.txt", href: "/seo/robots", icon: "robots" },
    ],
  },
  { id: "audit", label: "История изменений", href: "/audit", icon: "audit" },
  { id: "site-settings", label: "Настройки сайта", href: "/settings", icon: "variables" },
  { id: "trash", label: "Корзина", href: "/trash", icon: "trash" },
]

export function activeNavigationGroup(items, active) {
  return items.find((item) => item.children?.some((child) => child.id === active))?.id ?? null
}

export function isNavigationItemActive(item, active) {
  return item.id === active || Boolean(item.children?.some((child) => child.id === active))
}

export function shouldToggleSidebar(event) {
  const targetTag = typeof event.targetTag === "string" ? event.targetTag.toUpperCase() : ""
  const editableTarget = event.contentEditable === true || ["INPUT", "TEXTAREA", "SELECT"].includes(targetTag)
  return !editableTarget
    && !event.altKey
    && !event.shiftKey
    && (event.ctrlKey || event.metaKey)
    && String(event.key).toLocaleLowerCase("en-US") === "b"
}

export function readStoredSidebarExpanded(value) {
  if (value === "true") return true
  if (value === "false") return false
  return null
}

export function readStoredGroups(value, allowedGroups) {
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    if (!Array.isArray(parsed)) return []
    const allowed = new Set(allowedGroups)
    return [...new Set(parsed.filter((item) => typeof item === "string" && allowed.has(item)))]
  } catch {
    return []
  }
}
