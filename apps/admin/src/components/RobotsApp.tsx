import { useLayoutEffect, useMemo, useRef, useState, type UIEvent } from "react"
import { CircleAlert, CircleCheck, CloudUpload, Copy, FileText, Globe, Info, LockKeyhole, Pencil, Save, TriangleAlert } from "lucide-react"
import { cn } from "cn"
import { lineRange, splitRobotsPaste } from "../lib/robots-editor.mjs"
import { AdminShell } from "./AdminShell"
import { useNewsSite } from "./NewsAdminContext"
import { type Diagnostic, type Mode, useRobotsEditor } from "./useRobotsEditor"
import { Alert, AlertDescription, AlertTitle } from "./ui/alert"
import { Badge } from "./ui/badge"
import { Button } from "./ui/button"
import { Card, CardContent, CardFooter, CardHeader } from "./ui/card"
import { FieldLabel } from "./ui/field"
import { Skeleton } from "./ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsPanels, TabsTrigger } from "./ui/tabs"

const tabs: Record<Mode, string> = { published: "Опубликовано", editor: "Редактор", preview: "Предпросмотр" }
const modes = Object.keys(tabs) as Mode[]
type Editor = ReturnType<typeof useRobotsEditor>

export function RobotsApp({ apiUrl }: { apiUrl: string }) {
  const { user, siteId, error, retry } = useNewsSite(apiUrl)
  if (error) return <LoadError error={error} retry={retry} />
  if (!user || !siteId) return <Loading />
  return <AdminShell apiUrl={apiUrl} user={user} active="seo-robots">
    <RobotsWorkspace key={siteId} apiUrl={apiUrl} siteId={siteId} />
  </AdminShell>
}

function Loading() {
  return <div role="status" className="p-6"><span className="sr-only">Загружаем robots.txt</span><Skeleton className="h-72 w-full" /></div>
}

function LoadError({ error, retry }: { error: string; retry: () => void }) {
  return <Alert variant="destructive" className="m-6 w-auto"><CircleAlert />
    <AlertTitle>Не удалось загрузить robots.txt</AlertTitle>
    <AlertDescription>{error}</AlertDescription>
    <Button className="col-start-2 mt-2 min-h-11 w-fit" variant="outline" onClick={retry}>Повторить</Button>
  </Alert>
}

function RobotsWorkspace({ apiUrl, siteId }: { apiUrl: string; siteId: string }) {
  const editor = useRobotsEditor(apiUrl, siteId)
  const { data, mode, setMode, operation, pending, locked, dirty, error, conflict, notice, preview, checkError, run } = editor
  const input = useRef<HTMLTextAreaElement>(null)
  const caret = useRef({ start: 0, end: 0, top: 0, left: 0 })
  const focusLine = useRef<number | null>(null)
  const [copied, setCopied] = useState("")
  const [limit, setLimit] = useState(10)
  const editing = mode === "editor"
  const live = mode === "published"

  function restorePosition() {
    const field = input.current
    if (!field) return
    const line = focusLine.current
    if (line !== null) {
      field.focus()
      if (line) {
        field.setSelectionRange(...lineRange(field.value, line))
        field.scrollTop = Math.max(0, (line - 1) * 27 - 54)
        field.scrollLeft = 0
      }
      focusLine.current = null
      if (line) return
    }
    const { start, end, top, left } = caret.current
    field.setSelectionRange(start, end)
    field.scrollTop = top
    field.scrollLeft = left
  }
  useLayoutEffect(() => { if (editing) restorePosition() }, [editing])

  function navigate(to: Mode, line: number | null = null) {
    const field = input.current
    if (field) caret.current = { start: field.selectionStart, end: field.selectionEnd, top: field.scrollTop, left: field.scrollLeft }
    focusLine.current = line
    setCopied("")
    setMode(to)
    if (editing && to === mode) restorePosition()
  }

  if (!data) return error ? <LoadError error={error} retry={() => void run("refresh")} /> : <Loading />
  const hasDraft = data.draft.revision > 0 && data.preview.digest !== data.published?.digest
  const file = live ? data.published?.file : preview?.file
  const issues = [...(preview?.errors ?? []), ...(preview?.warnings ?? [])]
  const title = live ? "Файл на сайте" : preview?.errors.length ? "Текст с ошибками" : "Итоговый файл"
  const headline = live ? (dirty ? "В редакторе есть несохранённые правки." : hasDraft ? "Есть неопубликованный черновик." : "Неопубликованных правок нет.") : actionHint(editor)

  async function copyFile() {
    if (!file) return
    try {
      await navigator.clipboard.writeText(file)
      setCopied("Текст скопирован.")
    } catch { setCopied("Не удалось скопировать. Выделите текст и скопируйте вручную.") }
  }

  return <div className="mx-auto w-full max-w-7xl px-3 py-5 min-[376px]:px-4 sm:p-6 lg:p-8">
    <div className="mb-4 flex flex-wrap items-start justify-between gap-2 sm:mb-6">
      <h1 className="font-heading text-2xl font-semibold">Robots.txt</h1>
      {data.testMode && <Badge className="mt-1 h-7 rounded-lg" variant="secondary"><LockKeyhole />Тестовый стенд</Badge>}
      <a className="flex w-fit basis-full items-center gap-1.5 break-all text-[13px] text-muted-foreground underline-offset-4 hover:underline sm:text-sm"
        target="_blank" rel="noopener noreferrer" href={data.origin + "/robots.txt"}>
        <Globe className="size-4 shrink-0" />{data.origin.replace(/^https?:\/\//, "")}/robots.txt
      </a>
    </div>
    <Tabs value={mode} onValueChange={value => navigate(value as Mode)}>
      <TabsList aria-label="Режим работы" className="flex h-auto w-full justify-between gap-0 sm:w-fit sm:gap-1">
        {modes.map(key => <TabsTrigger key={key} value={key}
          className="relative min-h-11 flex-1 px-0.5 text-xs tracking-tight min-[376px]:text-[13px] sm:min-h-8 sm:px-3 sm:text-sm">
          {tabs[key]}
          {key === "editor" && (dirty || hasDraft) && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-warning">
            <span className="sr-only">{dirty ? "Есть несохранённые правки" : "Есть черновик"}</span>
          </span>}
        </TabsTrigger>)}
      </TabsList>
      <TabsPanels>
        {modes.map(key => <TabsContent value={key} key={key}>{key === mode && <Card className="[--card-spacing:0.875rem] sm:[--card-spacing:1.25rem]">
          <CardHeader className="flex min-h-9 flex-row items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-heading text-base font-semibold">{editing ? <FieldLabel className="text-base font-semibold" htmlFor="robots-text">Правила обхода</FieldLabel> : title}</h2>
              <span role="status"><StateBadge editor={editor} hasDraft={hasDraft} /></span>
            </div>
            {!editing && file && <Button variant="outline" className="min-h-11" aria-label="Скопировать файл" onClick={copyFile}>
              <Copy /><span className="hidden sm:inline">Скопировать</span>
            </Button>}
          </CardHeader>
          <CardContent className="flex min-w-0 flex-col gap-3">
            {editing ? <div className="overflow-hidden rounded-lg border bg-background focus-within:ring-2 focus-within:ring-ring/60">
              <CodeArea editor={editor} fieldRef={input} />
              <div id="robots-map" className="flex flex-col-reverse gap-1 border-t bg-muted/50 px-3 py-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:pl-16">
                <code className="break-all text-[13px] sm:text-sm">Sitemap: {data.origin}/sitemap.xml</code>
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><LockKeyhole className="size-4" />Добавляется автоматически</span>
              </div>
            </div> : file !== undefined ? <CodeArea editor={editor} file={file} /> :
              !live && !checkError && <p role="status">Готовим предпросмотр…</p>}

            <div className="flex flex-col gap-2 empty:hidden" aria-live="polite">
              {pending && <Alert role="status"><Info /><AlertTitle>Проверяем публикацию</AlertTitle>
                <AlertDescription>Проверяем файл на сайте. Повторно отправлять черновик не нужно.</AlertDescription>
                {!data.problem && !error && <Button className="col-start-2 min-h-11 w-fit" variant="outline" disabled={!!operation} onClick={() => void run("refresh")}>Проверить ещё раз</Button>}
              </Alert>}
              {conflict && <Alert><TriangleAlert /><AlertTitle>На сервере появилась другая версия</AlertTitle>
                <AlertDescription>Ваш ввод остался в редакторе. Скопируйте его перед загрузкой новой версии.</AlertDescription>
                <Button className="col-start-2 min-h-11 w-fit" disabled={locked} variant="outline" onClick={() => {
                  if (!dirty || window.confirm("Заменить введённый текст последним сохранённым черновиком?")) void run("refresh")
                }}>Загрузить черновик</Button>
              </Alert>}
              {(error || data.problem || (!data.published && !pending)) && !conflict && <Alert variant="destructive"><CircleAlert />
                <AlertTitle>{error || data.problem || "Не удалось получить файл с сайта. Публикация недоступна."}</AlertTitle>
                {dirty && <AlertDescription>Введённый текст остался в редакторе.</AlertDescription>}
                <Button variant="outline" className="col-start-2 mt-1 min-h-11 w-fit" disabled={!!operation} onClick={() => void run("refresh")}>Обновить данные</Button>
              </Alert>}
              {!live && checkError && <Alert variant="destructive"><CircleAlert /><AlertTitle>Не удалось проверить текст</AlertTitle>
                <AlertDescription>{checkError}</AlertDescription>
                <Button className="col-start-2 min-h-11 w-fit" variant="outline" onClick={editor.retryCheck}>Повторить проверку</Button>
              </Alert>}
              {!live && issues.slice(0, limit).map((issue, i) => <Issue key={i} item={issue} warning={i >= (preview?.errors.length ?? 0)}
                onJump={() => navigate("editor", issue.line)} />)}
              {!live && issues.length > limit && <Button variant="outline" className="min-h-11" onClick={() => setLimit(limit + 20)}>Показать ещё · Осталось {issues.length - limit}</Button>}
              {live && data.testMode && <Note text="Тестовый сайт защищён паролем. Публикация robots.txt не снимает защиту и запрет индексации." />}
              {mode === "preview" && dirty && <Note text="Показаны и несохранённые правки. На сайте остаётся прежний файл." />}
              {!!notice && <Note text={notice} />}
              {!!copied && <Note text={copied} />}
            </div>
          </CardContent>
          <CardFooter className="flex flex-wrap justify-between gap-3 bg-card">
            <p id="robots-hint" className="basis-full text-[13px] text-muted-foreground sm:min-w-48 sm:flex-1" role="status">{headline}</p>
            <div className="flex w-full flex-col gap-2 min-[376px]:flex-row sm:w-auto">
              {live ? <Button className="min-h-11 flex-1" onClick={() => navigate("editor", 0)}>
                <Pencil />{dirty ? "Продолжить правку" : hasDraft ? "Открыть черновик" : "Редактировать"}
              </Button> : <>
                <Button className="min-h-11 flex-1 px-1 text-[13px] sm:px-3 sm:text-sm" variant={dirty ? "default" : "outline"}
                  disabled={!editor.canSave} onClick={() => void run("save")}>
                  <Save className="hidden sm:block" />{operation === "save" ? "Сохраняем…" : "Сохранить черновик"}
                </Button>
                <Button className="min-h-11 flex-1 px-1 text-[13px] sm:px-3 sm:text-sm" variant={dirty ? "outline" : "default"}
                  disabled={!editor.canPublish} onClick={() => void run("publish")}>
                  <CloudUpload className="hidden sm:block" />{operation === "publish" ? "Публикуем…" : "Опубликовать"}
                </Button>
              </>}
            </div>
          </CardFooter>
        </Card>}</TabsContent>)}
      </TabsPanels>
    </Tabs>
  </div>
}

function actionHint({ data, operation, pending, preview, conflict, tooLarge, dirty, checkError }: Editor) {
  if (pending) return "Дождитесь проверки файла на сайте."
  if (operation === "publish") return "Публикуем robots.txt…"
  if (operation === "save") return "Сохраняем черновик…"
  if (conflict) return "Сначала загрузите свежий черновик."
  if (tooLarge) return "Уменьшите файл до 500 000 байт с учётом Sitemap."
  if (preview?.errors.length) return dirty ? "С ошибками можно сохранить только черновик." : "Для публикации исправьте ошибки и сохраните черновик ещё раз."
  if (!data?.published) return "Публикация недоступна до проверки файла."
  if (checkError) return "Проверка не завершена. Можно сохранить черновик."
  if (dirty) return "Для публикации сначала сохраните черновик."
  if (preview?.digest === data.published.digest) return "Текст совпадает с файлом на сайте."
  return preview?.warnings.length ? "Можно опубликовать с предупреждением. Обновится только robots.txt." : "Обновится только robots.txt. Страницы останутся без изменений."
}

function StateBadge({ editor, hasDraft }: { editor: Editor; hasDraft: boolean }) {
  if (editor.pending) return <Badge variant="info">Проверяем публикацию</Badge>
  if (editor.mode === "published") return editor.data?.published
    ? <Badge variant="success"><CircleCheck />Проверено</Badge>
    : <Badge variant="destructive"><CircleAlert />Файл недоступен</Badge>
  if (editor.conflict) return <Badge variant="destructive"><CircleAlert />Конфликт правок</Badge>
  if (editor.dirty) return <Badge variant="warning"><Pencil />Не сохранено</Badge>
  if (hasDraft) return <Badge variant="warning"><FileText />Черновик сохранён</Badge>
  return <Badge variant="neutral"><FileText />Без изменений</Badge>
}

function Note({ text }: { text: string }) {
  return <p className="flex items-start gap-2 text-[13px] text-muted-foreground"><Info className="mt-0.5 size-4 shrink-0" />{text}</p>
}

function Issue({ item, warning, onJump }: { item: Diagnostic; warning: boolean; onJump: () => void }) {
  return <Alert role="status" className={cn("flex flex-wrap items-start gap-2 sm:items-center", warning ? "border-warning/25 bg-warning/5 text-warning" : "border-destructive/25 bg-destructive/5 text-destructive")}>
    {warning ? <TriangleAlert /> : <CircleAlert />}
    <div className="min-w-0 flex-1 basis-[calc(100%-24px)] sm:basis-0">
      <AlertTitle>{warning ? "Предупреждение" : "Ошибка"}{item.line > 0 && " · Строка " + item.line}</AlertTitle>
      <AlertDescription className="break-words text-[13px] text-foreground">{item.message}</AlertDescription>
    </div>
    {item.line > 0 && <Button className="ml-6 min-h-11 text-[13px] text-foreground sm:ml-auto" variant="outline" onClick={onJump}>Перейти к строке</Button>}
  </Alert>
}

function CodeArea({ editor, file, fieldRef }: {
  editor: Editor; file?: string; fieldRef?: React.RefObject<HTMLTextAreaElement | null>
}) {
  const { text, data, preview, update, locked } = editor
  const editing = file === undefined
  const code = editing ? text : file
  const count = useMemo(() => code.split("\n").length - Number(!editing && code.endsWith("\n")), [code, editing])
  const [offset, setOffset] = useState(0)
  const gutter = useRef<HTMLDivElement>(null)
  const issues = editor.mode === "published" ? null : preview
  const marks = useMemo(() => {
    const lines = new Map<number, string>()
    issues?.warnings.forEach(item => lines.set(item.line, "border-warning bg-warning/10 text-warning"))
    issues?.errors.forEach(item => lines.set(item.line, "border-destructive bg-destructive/10 text-destructive"))
    return lines
  }, [issues])

  // Only render numbers near the viewport, even for a 500 kB file with many short lines.
  function syncScroll(e: UIEvent<HTMLElement>) {
    const scroll = e.currentTarget.scrollTop
    setOffset(Math.floor(scroll / 27))
    if (gutter.current) gutter.current.scrollTop = scroll % 27
  }

  return <div className={cn("flex min-w-0 bg-background font-mono text-sm leading-[27px] sm:text-[15px]", !editing && "overflow-hidden rounded-lg border")}>
    <div ref={gutter} aria-hidden="true" className={cn("relative w-10 shrink-0 overflow-hidden border-r bg-muted/50 text-right text-xs text-muted-foreground select-none sm:w-12",
      !editing && "hidden sm:block", count > 9999 && "w-16 sm:w-16")}>
      <div className="absolute inset-x-0 top-0 py-3 sm:py-4">
        {Array.from({ length: Math.max(0, Math.min(42, count - offset)) }, (_, i) => {
          const line = offset + i + 1
          return <div key={line} className={cn("h-[27px] border-l-2 border-transparent pr-2 leading-[27px] sm:pr-3", marks.get(line))}>{line}</div>
        })}
      </div>
    </div>
    {editing ? <textarea id="robots-text" ref={fieldRef} aria-describedby="robots-map robots-hint" aria-invalid={!!issues?.errors.length}
      spellCheck={false} autoCorrect="off" autoCapitalize="off" autoComplete="off" wrap="off" readOnly={locked}
      className="h-[clamp(177px,25.25svh,238px)] min-w-0 flex-1 resize-none overflow-auto bg-transparent px-2.5 py-3 font-mono text-base leading-[27px] outline-none sm:h-[clamp(210px,30vh,345px)] sm:p-4 sm:text-[15px]"
      value={text} onScroll={syncScroll} onChange={event => {
        const input = event.currentTarget
        const split = (event.nativeEvent as InputEvent).inputType === "insertFromPaste" && data
          ? splitRobotsPaste(input.value, data.origin) : null
        update(split ?? input.value, split !== null)
      }}
      onKeyDown={event => {
        if ((event.ctrlKey || event.metaKey) && event.code === "KeyS") {
          event.preventDefault()
          void editor.run("save")
        }
      }}
    /> : <pre tabIndex={0} aria-label="Содержимое файла" onScroll={syncScroll}
      className="max-h-[min(46vh,900px)] min-h-40 min-w-0 flex-1 overflow-auto p-3 break-all whitespace-pre-wrap focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:min-h-45 sm:p-4 sm:whitespace-pre">
      {count > 1000 ? code : code.split(/(^[\w-]+:)/gm).map((part, i) => i % 2 ? <span key={i} className="text-info">{part}</span> : part)}
    </pre>}
  </div>
}
