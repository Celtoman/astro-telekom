import { useEffect, useRef, useState } from "react"
import { AdminApiError, requestJson } from "../lib/admin-api.mjs"
import { editorialErrorMessage } from "../lib/editorial-errors.mjs"
import { robotsActions } from "../lib/robots-editor.mjs"
import { useUnsavedChanges } from "./useUnsavedChanges"

export type Diagnostic = { code: string; line: number; message: string; path?: string }
type Preview = {
  text: string; file: string; digest: string; bytes: number; sitemapRemoved: boolean
  errors: Diagnostic[]; warnings: Diagnostic[]
}
type Workspace = {
  origin: string; testMode: boolean; published: { file: string; digest: string } | null
  draft: { text: string; revision: number }; preview: Preview; pending: boolean; problem: string | null
}
type Operation = "save" | "publish" | "refresh"
export type Mode = "published" | "editor" | "preview"

export function useRobotsEditor(apiUrl: string, siteId: string) {
  const path = "/admin/sites/" + encodeURIComponent(siteId) + "/robots"
  const [data, setData] = useState<Workspace | null>(null)
  const [mode, setMode] = useState<Mode>("published")
  const [text, setText] = useState("")
  const [operation, setOperation] = useState<Operation | null>(null)
  const [conflict, setConflict] = useState(false)
  const [unknown, setUnknown] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [check, setCheck] = useState<{ input: string; result: Preview | null; error: string } | null>(null)
  const inFlight = useRef(false)
  const publishedTarget = useRef("")
  const attempts = useRef(0)
  const dirty = !!data && text !== data.draft.text
  useUnsavedChanges(dirty)

  const current = check?.input === text ? check : null
  const preview = (dirty ? current?.result : data?.preview) ?? null
  const pending = !!data?.pending || unknown
  const locked = !!operation || pending
  const actions = robotsActions({ dirty, busy: !!operation, pending, conflict, revision: data?.draft.revision ?? 0, published: data?.published ?? null, preview })

  useEffect(() => {
    const controller = new AbortController()
    requestJson<Workspace>(apiUrl, path, { signal: controller.signal, cache: "no-store" }).then(initial => {
      if (controller.signal.aborted) return
      setData(initial)
      setText(initial.draft.text)
    }).catch(e => { if (!controller.signal.aborted) setError(editorialErrorMessage(e)) })
    return () => controller.abort()
  }, [apiUrl, path])

  // Only the saved revision may be published. Diagnostics for new input are advisory.
  useEffect(() => {
    if (!dirty || current || locked) return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const result = await requestJson<Preview>(apiUrl, path + "/preview", {
          method: "POST", body: { text }, signal: controller.signal,
        })
        if (!controller.signal.aborted) setCheck({ input: text, result, error: "" })
      } catch (e) {
        if (!controller.signal.aborted) setCheck({ input: text, result: null, error: editorialErrorMessage(e) })
      }
    }, 350)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [apiUrl, path, dirty, text, current, locked])

  function update(value: string, removed: boolean) {
    setText(value)
    setCheck(null)
    setNotice(removed ? "Строка Sitemap перенесена под поле и будет добавлена автоматически." : "")
    setError("")
  }

  async function run(action: Operation) {
    if (inFlight.current || (action === "save" && !actions.canSave) || (action === "publish" && !actions.canPublish)) return
    inFlight.current = true
    setOperation(action)
    setError("")
    setNotice("")
    try {
      let next: Workspace
      if (action === "save" && data) {
        next = await requestJson<Workspace>(apiUrl, path + "/draft", {
          method: "PUT", body: { expectedDraftRevision: data.draft.revision, text },
        })
        setNotice(next.preview.sitemapRemoved ? "Черновик сохранён. Sitemap добавляется автоматически." : "Черновик сохранён.")
      } else if (action === "publish" && data?.published) {
        attempts.current = 0
        publishedTarget.current = data.preview.digest
        next = await requestJson<Workspace>(apiUrl, path + "/publish", {
          method: "POST",
          body: {
            expectedDraftRevision: data.draft.revision, expectedPublishedDigest: data.published.digest,
            previewDigest: data.preview.digest, operationId: crypto.randomUUID(),
          },
        })
      } else {
        next = await requestJson<Workspace>(apiUrl, path, { cache: "no-store" })
        if (dirty && !conflict && data?.draft.revision !== next.draft.revision) {
          setConflict(true)
          return
        }
      }
      const keepInput = dirty && action === "refresh" && !conflict
      setData(next)
      if (!keepInput) setText(next.draft.text)
      setCheck(null)
      setUnknown(false)
      setConflict(false)
      if (!next.pending && publishedTarget.current) {
        if (next.published?.digest === publishedTarget.current) {
          setNotice("Файл обновлён. Поисковые роботы могут обновить свои копии позже.")
          setMode("published")
        } else if (!next.problem) setError("Сайт не подтвердил обновление файла. Проверьте действующие правила.")
        publishedTarget.current = ""
      }
    } catch (e) {
      if (e instanceof AdminApiError && e.status === 409) {
        publishedTarget.current = ""
        setConflict(true)
      } else if (action === "publish" && (!(e instanceof AdminApiError) || e.status >= 500)) {
        // A missing response does not imply failure. Re-read state, never repeat the write here.
        setUnknown(true)
      } else {
        if (action === "publish") publishedTarget.current = ""
        setError(editorialErrorMessage(e))
      }
    } finally {
      inFlight.current = false
      setOperation(null)
    }
  }

  useEffect(() => {
    if (!pending || operation || error || attempts.current >= 4) return
    const timer = window.setTimeout(() => {
      attempts.current++
      void run("refresh")
    }, 4000)
    return () => window.clearTimeout(timer)
  }, [pending, operation, error, data])

  return { data, mode, setMode, operation, pending, locked, conflict, text, dirty, update, error, notice, preview,
    checkError: dirty ? current?.error : "", retryCheck: () => setCheck(null), run, ...actions }
}
