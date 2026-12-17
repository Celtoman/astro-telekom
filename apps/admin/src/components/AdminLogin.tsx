import { useEffect, useState, type SubmitEvent } from "react"
import { Button } from "./ui/button"
import { Field, FieldLabel } from "./ui/field"
import { Input } from "./ui/input"

type LoginState = "checking" | "ready" | "submitting"

export function AdminLogin({ apiUrl }: { apiUrl: string }) {
  const endpoint = apiUrl.replace(/\/$/, "")
  const [state, setState] = useState<LoginState>("checking")
  const [error, setError] = useState("")

  useEffect(() => {
    fetch(`${endpoint}/auth/me`, { credentials: "include" })
      .then((response) => {
        if (response.ok) window.location.replace("/")
        else setState("ready")
      })
      .catch(() => setState("ready"))
  }, [endpoint])

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (state !== "ready") return
    setError("")
    setState("submitting")
    const form = new FormData(event.currentTarget)
    try {
      const response = await fetch(`${endpoint}/auth/login`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: form.get("email"), password: form.get("password") }),
      })
      if (!response.ok) throw new Error()
      window.location.replace("/")
    } catch {
      setError("Не удалось войти. Проверьте логин и пароль.")
      setState("ready")
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-6 py-10">
      <form className="grid w-full max-w-xs gap-5" onSubmit={submit} aria-busy={state !== "ready"}>
        <Field>
          <FieldLabel htmlFor="email">Логин</FieldLabel>
          <Input id="email" name="email" type="email" autoComplete="username" autoCapitalize="none"
            spellCheck={false} required disabled={state !== "ready"} />
        </Field>
        <Field>
          <FieldLabel htmlFor="password">Пароль</FieldLabel>
          <Input id="password" name="password" type="password" autoComplete="current-password"
            required disabled={state !== "ready"} />
        </Field>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button type="submit" size="lg" className="w-full" disabled={state !== "ready"}>Войти</Button>
      </form>
    </main>
  )
}
